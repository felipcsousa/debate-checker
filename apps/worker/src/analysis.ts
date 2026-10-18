// Análise dos segmentos: atribuição de falante, qualidade, extração de afirmações e checagem.

import pLimit from "p-limit";
import { z } from "zod";
import { MEDIATOR, OTHER, resolveSpeaker, type Candidate, type Quality, type Source, type Verdict } from "@debate/shared";
import * as db from "./db.ts";
import { chatJson, type UrlCitation } from "./llm.ts";
import { errMsg, log, sleep } from "./log.ts";
import { extractionPrompt, factcheckPrompt, qualityPrompt, speakerPrompt, type ContextLine } from "./prompts.ts";

// ---------- schemas ----------

const num = (min: number, max: number) =>
  z.preprocess(
    (v) => (typeof v === "string" && v.trim() !== "" ? Number(v) : v),
    z.number().finite().transform((n) => Math.min(max, Math.max(min, n))),
  );
const bool = z.preprocess((v) => (v === "true" ? true : v === "false" ? false : v), z.boolean());
const intOrNull = z.preprocess(
  (v) => (v === "" || v === undefined ? null : typeof v === "string" ? (Number.isFinite(Number(v.replace("#", ""))) ? Number(v.replace("#", "")) : null) : v),
  z.number().int().nullable(),
);

export const speakerSchema = z.object({ person: z.string(), reason: z.string().optional() });
export const qualitySchema = z.object({
  score: num(0, 10),
  answered_question: bool,
  clarity: num(0, 10),
  evasion: num(0, 10),
  personal_attack: bool,
  summary: z.string().min(1),
  question: z.string().nullish().transform((v) => (v && v.trim() && v.trim().toLowerCase() !== "null" ? v.trim() : null)),
});
export const extractionSchema = z.object({
  claims: z.array(
    z.object({
      sentence_index: z.preprocess((v) => (typeof v === "string" ? Number(v) : v), z.number().int()),
      quote: z.string(),
      claim: z.string().min(5),
      duplicate_of: intOrNull.optional().default(null),
    }),
  ),
});
export const VERDICTS = ["verdadeiro", "falso", "impreciso", "enganoso", "sem_dados"] as const;
export const factSchema = z.object({
  verdict: z.preprocess((v) => (typeof v === "string" ? v.trim().toLowerCase().replace(/\s+/g, "_") : v), z.enum(VERDICTS)),
  explanation: z.string().min(1),
  sources: z.array(z.object({ title: z.string().default(""), url: z.string() })).default([]),
  confidence: num(0, 1).nullish(),
});

// ---------- utilidades ----------

export function personName(person: string | null, label: string | null, candidates: Candidate[]): string {
  if (person === MEDIATOR) return "Mediador";
  if (person === OTHER) return "Outro participante";
  if (person) {
    const c = candidates.find((x) => x.id === person);
    return c ? `Candidato ${c.name}` : person;
  }
  return label ? `Falante ${label} (não identificado)` : "Falante não identificado";
}

export function normalizeUrl(u: string): string {
  try {
    const url = new URL(u.trim());
    url.hash = "";
    for (const k of [...url.searchParams.keys()]) if (/^utm_|^fbclid$|^gclid$/i.test(k)) url.searchParams.delete(k);
    let s = `${url.protocol}//${url.host.toLowerCase().replace(/^www\./, "")}${url.pathname.replace(/\/+$/, "")}${url.search}`;
    s = s.replace(/^https?/, "https");
    return s;
  } catch {
    return u.trim();
  }
}

/**
 * Reconcilia as fontes do modelo com as citações reais da busca (annotations do OpenRouter).
 * Nunca inventa URL: só ficam URLs que a busca retornou.
 */
export function reconcileSources(modelSources: Source[], citations: UrlCitation[]): Source[] {
  const real = new Map<string, UrlCitation>();
  for (const c of citations) if (/^https?:\/\//i.test(c.url) && !real.has(normalizeUrl(c.url))) real.set(normalizeUrl(c.url), c);
  const out: Source[] = [];
  const seen = new Set<string>();
  const add = (title: string, c: UrlCitation) => {
    const key = normalizeUrl(c.url);
    if (seen.has(key)) return;
    seen.add(key);
    let host = c.url;
    try {
      host = new URL(c.url).hostname.replace(/^www\./, "");
    } catch {
      /* ignore */
    }
    out.push({ title: (title || c.title || host).trim(), url: c.url });
  };
  for (const s of modelSources) {
    const c = real.get(normalizeUrl(s.url));
    if (c) add(s.title, c);
  }
  if (!out.length) for (const c of [...real.values()].slice(0, 4)) add("", c);
  return out.slice(0, 6);
}

function squash(s: string): string {
  return s.toLowerCase().replace(/\s+/g, " ").trim();
}

// ---------- analisador ----------

/** Análise rápida (qualidade + extração) e checagem (web) têm limitadores separados. */
export const FAST_CONCURRENCY = 4;
export const CHECK_CONCURRENCY = 4;
/** Prazo total por afirmação (da fila até o veredito); estourou → status 'error'. */
export const CLAIM_DEADLINE_MS = 120_000;
export const FAST_TIMEOUT_MS = 45_000;
export const CHECK_TIMEOUT_MS = 90_000;
export const SPEAKER_TIMEOUT_MS = 30_000;
export const SWEEP_EVERY_MS = 15_000;
/** A análise espera no máximo isto pela atribuição de falante em andamento do mesmo rótulo (só ajuda o 1º segmento de cada rótulo). */
export const SPEAKER_WAIT_MS = 5_000;
/** Segmento 'skipped' com este nº de palavras ou mais foi pulado por falante (mediador/outro), não por ser curto. */
export const MIN_ANALYZED_WORDS = 12;

// Ids em voo neste processo (compartilhado entre execuções: um DebateRun novo não duplica o que o anterior ainda faz).
const inflightSegments = new Set<number>();
const inflightClaims = new Set<number>();

export class Analyzer {
  private fastLimit = pLimit(FAST_CONCURRENCY);
  private checkLimit = pLimit(CHECK_CONCURRENCY);
  private pending = new Set<Promise<unknown>>();
  /** rótulos com uma atribuição de falante aguardando a vez (evita pedir duas vezes o mesmo) */
  private speakerWaiting = new Set<string>();
  private speakerChains = new Map<string, Promise<void>>();
  private sweeping = false;
  private closed = false;

  constructor(private debateId: number) {}

  private track<T>(p: Promise<T>): Promise<T> {
    this.pending.add(p);
    void p.finally(() => this.pending.delete(p)).catch(() => undefined);
    return p;
  }

  /** Chamado quando um segmento é gravado. Não bloqueia: a atribuição de falante roda em paralelo. */
  submit(segmentId: number, label: string | null, skipped: boolean, wordCount: number): void {
    if (label && wordCount >= 6) this.requestSpeaker(label, segmentId);
    if (!skipped) this.enqueueSegment(segmentId);
  }

  /** Impede novas filas/varreduras (o que já está em voo termina sozinho, cada item com seu prazo). */
  close(): void {
    this.closed = true;
  }

  async drain(timeoutMs: number): Promise<boolean> {
    const t0 = Date.now();
    while (this.pending.size && Date.now() - t0 < timeoutMs) {
      await Promise.race([Promise.allSettled([...this.pending]), sleep(500)]);
    }
    return this.pending.size === 0;
  }

  // --- filas ---

  private enqueueSegment(id: number): void {
    if (this.closed || inflightSegments.has(id)) return;
    inflightSegments.add(id);
    const p = this.fastLimit(() => this.analyze(id))
      .catch((e) => log("analysis", `seg ${id}: erro inesperado: ${errMsg(e)}`))
      .finally(() => inflightSegments.delete(id));
    void this.track(p);
  }

  private enqueueClaim(id: number): void {
    if (this.closed || inflightClaims.has(id)) return;
    inflightClaims.add(id);
    const p = this.runClaim(id)
      .catch((e) => log("claims", `afirmação ${id}: erro inesperado: ${errMsg(e)} (a varredura reenfileira se continuar aberta)`))
      .finally(() => inflightClaims.delete(id));
    void this.track(p);
  }

  /**
   * Varredura de órfãos (início da execução e a cada 15 s):
   * claims 'checking' sem execução aqui → 'pending'; claims/segments 'pending' fora da fila → reenfileira;
   * segments 'skipped' longos cujo falante resolvido agora é candidato → 'pending'.
   */
  async sweep(): Promise<void> {
    if (this.closed || this.sweeping) return;
    this.sweeping = true;
    try {
      let n = 0;
      for (const c of await db.openClaims(this.debateId)) {
        if (inflightClaims.has(c.id)) continue;
        if (c.status === "checking" && !(await db.resetClaimPending(c.id))) continue;
        if (inflightClaims.has(c.id)) continue;
        log("sweep", `afirmação ${c.id} (${c.status}) sem execução; reenfileirada`);
        this.enqueueClaim(c.id);
        n++;
      }
      for (const id of await db.pendingSegmentIds(this.debateId)) {
        if (inflightSegments.has(id)) continue;
        log("sweep", `segmento ${id} pendente fora da fila; reenfileirado`);
        this.enqueueSegment(id);
        n++;
      }
      const skipped = await db.skippedLongSegments(this.debateId, MIN_ANALYZED_WORDS);
      if (skipped.length) {
        const debate = await db.getDebate(this.debateId);
        if (debate) {
          const map = await db.getSpeakerMap(this.debateId);
          for (const sg of skipped) {
            if (inflightSegments.has(sg.id) || !shouldReanalyzeSkipped(resolveSpeaker(sg, map), debate.candidates)) continue;
            if (!(await db.resetSegmentPending(sg.id))) continue;
            log("sweep", `segmento ${sg.id} pulado, mas o falante agora é candidato; reanalisando`);
            this.enqueueSegment(sg.id);
            n++;
          }
        }
      }
      if (n) log("sweep", `${n} item(ns) reenfileirado(s)`);
    } catch (e) {
      log("sweep", `varredura falhou (repete em ${SWEEP_EVERY_MS / 1000}s): ${errMsg(e)}`);
    } finally {
      this.sweeping = false;
    }
  }

  private async contextLines(debateId: number, beforeMs: number, limit: number, candidates: Candidate[], map: Map<string, string>) {
    const prev = await db.previousSegments(debateId, beforeMs, limit);
    return prev.map((p) => {
      const person = resolveSpeaker(p, map);
      return { seg: p, person, line: { who: personName(person, p.speaker_label, candidates), text: p.text } satisfies ContextLine };
    });
  }

  // --- 4. atribuição de falante (fora do caminho crítico; serializada por rótulo) ---
  private requestSpeaker(label: string, segmentId: number): void {
    if (this.closed || this.speakerWaiting.has(label)) return;
    this.speakerWaiting.add(label);
    const prev = this.speakerChains.get(label) ?? Promise.resolve();
    const next = prev.then(async () => {
      this.speakerWaiting.delete(label);
      await this.assignSpeaker(segmentId, label).catch((e) => log("speaker", `seg ${segmentId}: ${errMsg(e)}`));
    });
    this.speakerChains.set(label, next);
    void next.finally(() => {
      if (this.speakerChains.get(label) === next) this.speakerChains.delete(label);
    });
    void this.track(next);
  }

  private async assignSpeaker(segmentId: number, label: string): Promise<void> {
    const seg = await db.getSegment(segmentId);
    if (!seg) return;
    const map = await db.getSpeakerMap(this.debateId);
    if (map.has(label)) return;
    const debate = await db.getDebate(this.debateId);
    if (!debate) return;
    const ctx = await this.contextLines(this.debateId, seg.start_ms, 6, debate.candidates, map);
    const lines = ctx.map((c) => ({ who: `[${c.seg.speaker_label ?? "?"}] ${c.line.who}`, text: c.line.text }));
    const model = process.env.MODEL_FAST!;
    const { data } = await chatJson(speakerSchema, {
      model,
      messages: speakerPrompt(debate.candidates, label, lines, seg.text),
      jsonMode: true,
      temperature: 0,
      timeoutMs: SPEAKER_TIMEOUT_MS,
      retries: 0,
      label: `speaker ${label}`,
    });
    const person = data.person.trim().toLowerCase();
    const cand = debate.candidates.find((c) => c.id.toLowerCase() === person);
    const resolved = cand ? cand.id : person === MEDIATOR || person === OTHER ? person : null;
    if (!resolved) {
      log("speaker", `rótulo ${label}: incerto (${data.reason ?? "sem motivo"})`);
      return;
    }
    const inserted = await db.insertAiSpeaker(this.debateId, label, resolved);
    log("speaker", `rótulo ${label} → ${resolved}${inserted ? "" : " (já existia, mantido)"} (${data.reason ?? ""})`);
  }

  // --- 5. análise do segmento ---
  private async analyze(segmentId: number): Promise<void> {
    const seg = await db.getSegment(segmentId);
    if (!seg || seg.analysis_status !== "pending") return;
    // atribuição de falante em andamento para este rótulo: espera pouco (nunca trava a análise)
    const chain = seg.speaker_label && !seg.speaker_override ? this.speakerChains.get(seg.speaker_label) : undefined;
    if (chain) await Promise.race([chain, sleep(SPEAKER_WAIT_MS)]);
    const debate = await db.getDebate(this.debateId);
    if (!debate) return;
    const map = await db.getSpeakerMap(this.debateId);
    const person = resolveSpeaker(seg, map);
    if (person === MEDIATOR || person === OTHER) {
      await db.setSegmentResult(segmentId, "skipped", null);
      log("analysis", `seg ${segmentId}: ${person} — pulado`);
      return;
    }
    const who = personName(person, seg.speaker_label, debate.candidates);
    const ctx = await this.contextLines(this.debateId, seg.start_ms, 8, debate.candidates, map);
    // pergunta: última fala do mediador; senão a última fala de outro falante
    const q =
      [...ctx].reverse().find((c) => c.person === MEDIATOR) ??
      [...ctx].reverse().find((c) => c.seg.speaker_label !== seg.speaker_label);
    const lastQuestion = q?.seg.text ?? null;
    const lines = ctx.slice(-4).map((c) => c.line);

    const [qr, er] = await Promise.allSettled([
      this.quality(who, lines, lastQuestion, seg.text),
      this.extract(seg, who),
    ]);
    if (qr.status === "fulfilled") {
      await db.setSegmentResult(segmentId, "done", qr.value);
      log("analysis", `seg ${segmentId} (${who}): nota ${qr.value.score.toFixed(1)}`);
    } else {
      await db.setSegmentResult(segmentId, "error", null);
      log("analysis", `seg ${segmentId}: qualidade falhou: ${errMsg(qr.reason)}`);
    }
    if (er.status === "rejected") log("analysis", `seg ${segmentId}: extração falhou: ${errMsg(er.reason)}`);
  }

  private async quality(who: string, ctx: ContextLine[], lastQuestion: string | null, text: string): Promise<Quality> {
    const { data } = await chatJson(qualitySchema, {
      model: process.env.MODEL_FAST!,
      messages: qualityPrompt(who, ctx, lastQuestion, text),
      jsonMode: true,
      temperature: 0.2,
      timeoutMs: FAST_TIMEOUT_MS,
      label: "qualidade",
    });
    return data;
  }

  private async extract(seg: db.SegmentRow, who: string): Promise<void> {
    if ((await db.countClaimsOfSegment(seg.id)) > 0) {
      log("analysis", `seg ${seg.id}: já tem afirmações registradas; extração não repetida`);
      return;
    }
    const sentences = seg.sentences.length ? seg.sentences : [{ i: 0, start_ms: seg.start_ms, end_ms: seg.end_ms, text: seg.text }];
    const known = await db.recentClaims(this.debateId, 80);
    const numbered = sentences.map((s) => `[${s.i}] ${s.text}`).join("\n");
    const { data } = await chatJson(extractionSchema, {
      model: process.env.MODEL_FAST!,
      messages: extractionPrompt(who, numbered, known),
      jsonMode: true,
      temperature: 0,
      timeoutMs: FAST_TIMEOUT_MS,
      label: "extração",
    });
    const knownIds = new Set(known.map((k) => k.id));
    const seenClaims = new Set<string>();
    let created = 0;
    for (const c of data.claims.slice(0, 4)) {
      let sentence = sentences.find((s) => s.i === c.sentence_index);
      if (!sentence) sentence = sentences.find((s) => squash(s.text).includes(squash(c.quote)));
      if (!sentence) {
        log("analysis", `seg ${seg.id}: afirmação ignorada (frase ${c.sentence_index} inexistente)`);
        continue;
      }
      const key = squash(c.claim);
      if (seenClaims.has(key)) continue;
      seenClaims.add(key);
      const quote = squash(sentence.text).includes(squash(c.quote)) && c.quote.trim() ? c.quote.trim() : sentence.text;
      const dup = c.duplicate_of !== null && knownIds.has(c.duplicate_of) ? c.duplicate_of : null;
      const id = await db.insertClaim(this.debateId, seg.id, { startMs: sentence.start_ms, quote, claim: c.claim.trim(), duplicateOf: dup });
      created++;
      this.enqueueClaim(id);
    }
    log("analysis", `seg ${seg.id}: ${created} afirmação(ões) registrada(s)`);
  }

  // --- checagem ---

  /** Quem falou, calculado na hora da checagem (a atribuição de falante pode ter chegado depois). */
  private async whoFor(segmentId: number): Promise<string> {
    const seg = await db.getSegment(segmentId);
    if (!seg) return personName(null, null, []);
    const [debate, map] = await Promise.all([db.getDebate(this.debateId), db.getSpeakerMap(this.debateId)]);
    return personName(resolveSpeaker(seg, map), seg.speaker_label, debate?.candidates ?? []);
  }

  private async runClaim(claimId: number): Promise<void> {
    const claim = await db.getClaim(claimId);
    if (!claim || claim.status !== "pending") return;
    if (claim.duplicate_of !== null) await this.followDuplicate(claimId, claim.duplicate_of);
    else await this.checkWithDeadline(claimId);
  }

  private async followDuplicate(dupId: number, originalId: number): Promise<void> {
    const deadline = Date.now() + 5 * 60_000;
    while (Date.now() < deadline) {
      const orig = await db.getClaim(originalId);
      if (!orig || orig.status === "error") break;
      if (orig.status === "hidden") {
        await db.hideClaim(dupId);
        log("claims", `afirmação ${dupId}: original ${originalId} oculta pelo editor; duplicata ocultada`);
        return;
      }
      if (orig.status === "done" && orig.verdict) {
        const ok = await db.finishClaim(dupId, { verdict: orig.verdict, explanation: orig.explanation ?? "", sources: orig.sources ?? [], confidence: orig.confidence });
        log("claims", `afirmação ${dupId}: duplicata de ${originalId}, veredito copiado (${orig.verdict})${ok ? "" : " [ignorado: editada/oculta]"}`);
        return;
      }
      await sleep(2000);
    }
    log("claims", `afirmação ${dupId}: original ${originalId} sem resultado; checando por conta própria`);
    await db.clearDuplicate(dupId);
    await this.checkWithDeadline(dupId);
  }

  /** Checa com limitador próprio e prazo total (fila + chamadas) de 120 s; estourou → 'error'. */
  private async checkWithDeadline(claimId: number): Promise<void> {
    const ctl = new AbortController();
    const timer = setTimeout(() => {
      ctl.abort();
      log("claims", `afirmação ${claimId}: prazo de ${CLAIM_DEADLINE_MS / 1000}s estourou → error`);
      void db.failClaim(claimId).catch((e) => log("claims", `afirmação ${claimId}: não consegui marcar error: ${errMsg(e)}`));
    }, CLAIM_DEADLINE_MS);
    try {
      await this.checkLimit(() => this.checkClaim(claimId, ctl.signal));
    } finally {
      clearTimeout(timer);
    }
  }

  private async checkClaim(claimId: number, signal: AbortSignal): Promise<void> {
    if (signal.aborted) return; // estourou o prazo na fila
    if (!(await db.markClaimChecking(claimId))) return;
    const claim = await db.getClaim(claimId);
    if (!claim) return;
    try {
      const who = await this.whoFor(claim.segment_id);
      const { data, citations } = await chatJson(factSchema, {
        model: process.env.MODEL_FACTCHECK!,
        messages: factcheckPrompt(who, claim.claim, claim.quote),
        webSearch: { maxResults: 5, engine: process.env.WEB_SEARCH_ENGINE || undefined },
        temperature: 0.1,
        timeoutMs: CHECK_TIMEOUT_MS,
        retries: 1,
        signal,
        label: `checagem #${claimId}`,
      });
      if (signal.aborted) throw new Error("prazo estourou");
      const sources = reconcileSources(data.sources, citations);
      let verdict: Verdict = data.verdict;
      let explanation = data.explanation.trim();
      let confidence = data.confidence ?? null;
      if (!sources.length && verdict !== "sem_dados") {
        log("claims", `afirmação ${claimId}: veredito "${verdict}" sem fonte verificável na busca → sem_dados`);
        verdict = "sem_dados";
        explanation = `Não foi possível confirmar fontes confiáveis para esta afirmação. ${explanation}`;
        confidence = Math.min(confidence ?? 0.3, 0.3);
      }
      const ok = await db.finishClaim(claimId, { verdict, explanation, sources, confidence });
      log("claims", `afirmação ${claimId}: ${verdict} (${sources.length} fonte(s))${ok ? "" : " [ignorado: editada/oculta]"}`);
    } catch (e) {
      log("claims", `afirmação ${claimId}: erro na checagem: ${errMsg(e)}`);
      await db.failClaim(claimId).catch(() => undefined);
    }
  }
}

/** O falante resolvido de um segmento 'skipped' longo agora é um candidato? (editor corrigiu o mapa) */
export function shouldReanalyzeSkipped(person: string | null, candidates: Candidate[]): boolean {
  return person !== null && candidates.some((c) => c.id === person);
}
