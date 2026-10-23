// Análise dos segmentos: atribuição de falante, qualidade, extração de afirmações e checagem.

import pLimit from "p-limit";
import { z } from "zod";
import { ASKER_ROLES, BREAK, JOURNALIST, MEDIATOR, OTHER, VERDICTS, VOTER, resolveSpeaker, type Candidate, type SpeakerMaps, type Quality, type Source, type Verdict } from "@debate/shared";
import * as db from "./db.ts";
import { chatJson, type ProviderPrefs, type UrlCitation } from "./llm.ts";
import { errMsg, log, sleep } from "./log.ts";
import { decide, type DecisionAnswer } from "./decision.ts";
import { DEFAULT_SEGMENTER_OPTIONS } from "./segmenter.ts";
import { extractionPrompt, factcheckPrompt, qualityPrompt, speakerDecision, speakerPrompt, type ContextLine, type SpeakerContextLine } from "./prompts.ts";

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

// aceita 0-1, "0.8" ou porcentagem (80)
const confidence01 = z.preprocess((v) => {
  const n = typeof v === "string" && v.trim() !== "" ? Number(v) : v;
  return typeof n === "number" && n > 1 && n <= 100 ? n / 100 : n;
}, num(0, 1));
export const speakerSchema = z.object({
  person: z.string(),
  confidence: confidence01.default(0),
  reason: z.string().nullish().transform((v) => (v ?? "").trim()),
});
export const qualitySchema = z.object({
  score: num(0, 10),
  answered_question: bool,
  clarity: num(0, 10),
  evasion: num(0, 10),
  // opcional: análises gravadas antes deste campo existir não o têm
  substance: z.preprocess((v) => v ?? undefined, num(0, 10).optional()),
  personal_attack: bool,
  summary: z.string().min(1),
  question: z.string().nullish().transform((v) => (v && v.trim() && v.trim().toLowerCase() !== "null" ? v.trim() : null)),
});
/** Limite de afirmações por segmento: cresce com a duração da fala (≤60 s → 4, ≤120 s → 6, acima → 8). */
export function maxClaimsFor(durationMs: number): number {
  if (durationMs <= 60_000) return 4;
  if (durationMs <= 120_000) return 6;
  return 8;
}

const KNOWN_CLAIMS_WINDOW = 200;
const KNOWN_CLAIMS_MAX = 80;

/** Duplicata só vale dentro do mesmo falante: mantém as afirmações cujo segmento resolve para `person` (últimas `max`). */
export function sameSpeakerClaims<T extends { speaker_label: string | null; speaker_override: string | null; speaker_ai: string | null }>(
  claims: T[],
  person: string | null,
  maps: SpeakerMaps,
  max: number,
): T[] {
  if (person === null) return [];
  return claims.filter((c) => resolveSpeaker(c, maps) === person).slice(-max);
}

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
export type ExtractedClaim = z.infer<typeof extractionSchema>["claims"][number];

/**
 * Das afirmações devolvidas pelo modelo às linhas a gravar: acha a frase de cada uma (pelo índice ou, se ele não existe,
 * pela citação), descarta as repetidas no próprio trecho e resolve a duplicata entre as já registradas do falante (pelo
 * id que o modelo marcou ou, se ele não marcou, pelo mesmo texto). `missing`: índices de frase inexistentes (ignoradas).
 */
export function planClaimRows(
  found: ExtractedClaim[],
  sentences: { i: number; start_ms: number; text: string }[],
  known: { id: number; claim: string }[],
  maxClaims: number,
): { rows: db.NewClaim[]; missing: number[] } {
  const knownIds = new Set(known.map((k) => k.id));
  const knownByText = new Map<string, number>();
  for (const k of known) if (!knownByText.has(squash(k.claim))) knownByText.set(squash(k.claim), k.id);
  const seen = new Set<string>();
  const rows: db.NewClaim[] = [];
  const missing: number[] = [];
  for (const c of found.slice(0, maxClaims)) {
    const sentence = sentences.find((s) => s.i === c.sentence_index) ?? sentences.find((s) => squash(s.text).includes(squash(c.quote)));
    if (!sentence) {
      missing.push(c.sentence_index);
      continue;
    }
    const key = squash(c.claim);
    if (seen.has(key)) continue;
    seen.add(key);
    const quote = squash(sentence.text).includes(squash(c.quote)) && c.quote.trim() ? c.quote.trim() : sentence.text;
    const duplicateOf = c.duplicate_of !== null && knownIds.has(c.duplicate_of) ? c.duplicate_of : (knownByText.get(key) ?? null);
    rows.push({ startMs: sentence.start_ms, quote, claim: c.claim.trim(), duplicateOf });
  }
  return { rows, missing };
}
export const factSchema = z.object({
  verdict: z.preprocess((v) => (typeof v === "string" ? v.trim().toLowerCase().replace(/\s+/g, "_") : v), z.enum(VERDICTS)),
  explanation: z.string().min(1),
  sources: z.array(z.object({ title: z.string().default(""), url: z.string() })).default([]),
  confidence: num(0, 1).nullish(),
});

// ---------- utilidades ----------

export function personName(person: string | null, label: string | null, candidates: Candidate[]): string {
  if (person === MEDIATOR) return "Mediador";
  if (person === JOURNALIST) return "Jornalista";
  if (person === VOTER) return "Eleitor";
  if (person === OTHER) return "Outro participante";
  if (person === BREAK) return "Intervalo comercial";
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

export interface SourcedVerdict {
  verdict: Verdict;
  explanation: string;
  sources: Source[];
  confidence: number | null;
  /** o veredito virou sem_dados por falta de fonte verificável */
  noSource: boolean;
}

/** Só valem fontes devolvidas pela busca; sem nenhuma, o veredito vira sem_dados (com confiança de no máximo 0,3). */
export function applySourceRule(data: { verdict: Verdict; explanation: string; sources: Source[]; confidence?: number | null }, citations: UrlCitation[]): SourcedVerdict {
  const sources = reconcileSources(data.sources, citations);
  const explanation = data.explanation.trim();
  const confidence = data.confidence ?? null;
  if (sources.length || data.verdict === "sem_dados") return { verdict: data.verdict, explanation, sources, confidence, noSource: false };
  return {
    verdict: "sem_dados",
    explanation: `Não foi possível confirmar fontes confiáveis para esta afirmação. ${explanation}`,
    sources,
    confidence: Math.min(confidence ?? 0.3, 0.3),
    noSource: true,
  };
}

function squash(s: string): string {
  return s.toLowerCase().replace(/\s+/g, " ").trim();
}

// ---------- atribuição de falante por segmento ----------

export interface SpeakerDecision {
  /** id do candidato | "mediador" | "jornalista" | "eleitor" | "outro" | "intervalo"; null = incerto ou confiança baixa */
  person: string | null;
  confidence: number;
  reason: string;
  /** caminho usado: modelo de decisão (Jev) ou chat MODEL_FAST */
  via: "jev" | "chat";
}

/** minúsculas, sem acentos, espaços colapsados */
export function normName(s: string): string {
  return s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/\s+/g, " ").trim();
}

const NEGATION = /\b(nao|nem|nunca|jamais)\b/;

/** Casa o texto (já normalizado) com um candidato: exato (id, nome completo ou palavra do nome), depois palavra inteira; negação explícita antes do nome ou ambiguidade → null. */
export function matchCandidate(raw: string, candidates: Candidate[]): string | null {
  if (!raw) return null;
  const exact = candidates.find((c) => normName(c.id) === raw || normName(c.name) === raw) ?? candidates.find((c) => normName(c.name).split(" ").includes(raw));
  if (exact) return exact.id;
  const hits: { id: string; index: number }[] = [];
  for (const c of candidates) {
    for (const term of [normName(c.id), normName(c.name)]) {
      if (!term) continue;
      const m = new RegExp(`\\b${term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`).exec(raw);
      if (m) {
        hits.push({ id: c.id, index: m.index });
        break;
      }
    }
  }
  if (hits.length !== 1) return null;
  return NEGATION.test(raw.slice(0, hits[0]!.index)) ? null : hits[0]!.id;
}

/** Normaliza a resposta do modelo: id/nome de candidato, mediador, outro ou intervalo; "incerto"/desconhecido/baixa confiança → null. */
export function decideSpeaker(
  data: z.infer<typeof speakerSchema>,
  candidates: Candidate[],
  via: SpeakerDecision["via"] = "chat",
  minConfidence = SPEAKER_MIN_CONFIDENCE,
): SpeakerDecision {
  const raw = normName(data.person);
  const person = isRoleChoice(raw) ? raw : matchCandidate(raw, candidates);
  const reason = data.reason.slice(0, 300);
  if (!person || data.confidence < minConfidence) return { person: null, confidence: data.confidence, reason, via };
  return { person, confidence: data.confidence, reason, via };
}

/** Escolhas que não são candidato: papéis de quem pergunta, "outro" e "intervalo". */
const isRoleChoice = (x: string): boolean => (ASKER_ROLES as readonly string[]).includes(x) || x === OTHER || x === BREAK;

function shortName(person: string, candidates: Candidate[]): string {
  if (person === MEDIATOR) return "Mediador";
  if (person === JOURNALIST) return "Jornalista";
  if (person === VOTER) return "Eleitor";
  if (person === OTHER) return "Outro";
  if (person === BREAK) return "Intervalo";
  return candidates.find((c) => c.id === person)?.name ?? person;
}

/** "Lula (4 falas), Mediador (1 fala)" — a quem o rótulo foi atribuído até agora. */
export function formatLabelHistory(counts: { person: string; n: number }[], candidates: Candidate[]): string {
  return counts.map((c) => `${shortName(c.person, candidates)} (${c.n} ${c.n === 1 ? "fala" : "falas"})`).join(", ");
}

export interface AttributeInput {
  candidates: Candidate[];
  /** rótulo do diarizador deste segmento (null se não houver) */
  label: string | null;
  /** atribuições anteriores desse rótulo, da mais frequente para a menos */
  labelCounts: { person: string; n: number }[];
  /** últimos segmentos (cronológico), com o falante já resolvido */
  context: { label: string | null; person: string | null; text: string }[];
  text: string;
  debateTitle?: string;
  model?: string;
  /** força o chat MODEL_FAST (sem tentar o Jev) */
  skipJev?: boolean;
  /** fila atrasada: só o Jev, com timeout curto e sem retentativa (sem fallback de chat) */
  jevOnly?: boolean;
}

/** Jev (Decisions API). Lança em erro de HTTP/timeout/formato. */
async function attributeWithJev(inp: AttributeInput, promptInput: Parameters<typeof speakerDecision>[1]): Promise<SpeakerDecision> {
  const { state, questions } = speakerDecision(inp.candidates, promptInput);
  const r = await decide(state, questions, { timeoutMs: inp.jevOnly ? SPEAKER_JEV_FAST_TIMEOUT_MS : SPEAKER_JEV_TIMEOUT_MS, retries: inp.jevOnly ? 0 : SPEAKER_RETRIES, label: `speaker ${inp.label ?? "?"}` });
  return parseJevAnswer(r.answers.speaker, inp.candidates);
}

/** Resposta do Jev → decisão. Lança se faltar choice/confidence ou se a escolha estiver fora das opções (aciona o fallback de chat). */
export function parseJevAnswer(a: DecisionAnswer | undefined, candidates: Candidate[]): SpeakerDecision {
  if (!a || a.choice === undefined || a.confidence === undefined) throw new Error("Decisions: resposta sem choice/confidence para 'speaker'");
  if (!isRoleChoice(a.choice) && !candidates.some((c) => c.id === a.choice)) throw new Error(`Decisions: choice "${a.choice}" fora das opções`);
  return decideSpeaker({ person: a.choice, confidence: a.confidence, reason: `Jev p=${a.confidence.toFixed(2)}` }, candidates, "jev");
}

/** Após `threshold` falhas seguidas, recusa por `cooldownMs` (depois deixa passar uma tentativa; nova falha reabre). */
export class CircuitBreaker {
  private fails = 0;
  private openUntil = 0;
  constructor(private threshold = 3, private cooldownMs = 60_000, private now: () => number = Date.now) {}
  allow(): boolean {
    return this.now() >= this.openUntil;
  }
  success(): void {
    this.fails = 0;
  }
  /** true se esta falha abriu o circuito */
  failure(): boolean {
    if (++this.fails < this.threshold) return false;
    this.openUntil = this.now() + this.cooldownMs;
    return true;
  }
}
const jevBreaker = new CircuitBreaker();

/** Mapa por rótulo (ignora "intervalo"): ≥2 atribuições concordantes (≥ minConf) e nenhuma discordante ≥ minConf entre as últimas 5. */
export function mapGuess(history: { person: string | null; confidence: number }[], minConf = SPEAKER_MAP_MIN_CONFIDENCE): string | null {
  // "intervalo" (anúncio/vinheta) vem de vozes alheias ao debate: nunca entra no mapa rótulo → pessoa, nem como discordante
  const strong = history.filter((h) => h.person !== BREAK).slice(-5).filter((h) => h.person && h.confidence >= minConf);
  const people = new Set(strong.map((h) => h.person));
  return people.size === 1 && strong.length >= 2 ? strong[0]!.person : null;
}

/** Chat MODEL_FAST (caminho de reserva). Lança em caso de erro. */
async function attributeWithChat(inp: AttributeInput, promptInput: Parameters<typeof speakerPrompt>[1]): Promise<SpeakerDecision> {
  const { data } = await chatJson(speakerSchema, {
    model: inp.model ?? process.env.MODEL_FAST!,
    messages: speakerPrompt(inp.candidates, promptInput),
    jsonMode: true,
    temperature: 0,
    timeoutMs: SPEAKER_TIMEOUT_MS,
    retries: SPEAKER_RETRIES,
    label: `speaker ${inp.label ?? "?"}`,
  });
  return decideSpeaker(data, inp.candidates, "chat");
}

/**
 * Quem disse esta fala? Tenta o modelo de decisão (Jev); se falhar (HTTP/timeout/formato), cai no chat MODEL_FAST.
 * Lança só se os dois caminhos falharem (o chamador registra e segue sem speaker_ai).
 */
export async function attributeSegment(inp: AttributeInput): Promise<SpeakerDecision> {
  const context: SpeakerContextLine[] = inp.context.map((c) => ({
    label: c.label,
    who: personName(c.person, c.label, inp.candidates),
    text: c.text,
  }));
  const promptInput = {
    label: inp.label ?? "sem rótulo",
    labelHistory: formatLabelHistory(inp.labelCounts, inp.candidates),
    context,
    target: inp.text,
    debateTitle: inp.debateTitle,
  };
  if (!inp.skipJev) {
    if (jevBreaker.allow()) {
      try {
        const d = await attributeWithJev(inp, promptInput);
        jevBreaker.success();
        return d;
      } catch (e) {
        if (jevBreaker.failure()) log("speaker", `Jev: 3 falhas seguidas; pulando o Jev por ${SPEAKER_JEV_COOLDOWN_MS / 1000}s`);
        if (inp.jevOnly) throw e;
        log("speaker", `Jev falhou (${errMsg(e)}); usando o chat ${process.env.MODEL_FAST ?? "MODEL_FAST"}`);
      }
    } else if (inp.jevOnly) {
      throw new Error("Jev em pausa (circuit breaker) e fila atrasada");
    }
  }
  return attributeWithChat(inp, promptInput);
}

// ---------- analisador ----------

/** Análise rápida (qualidade + extração) e checagem (web) têm limitadores separados. */
export const FAST_CONCURRENCY = 4;
export const CHECK_CONCURRENCY = 6;
/** Prazo total por afirmação (da fila até o veredito); estourou → status 'error'. */
export const CLAIM_DEADLINE_MS = 240_000;
export const FAST_TIMEOUT_MS = 45_000;
export const CHECK_TIMEOUT_MS = 110_000;
/**
 * Checagem: começa pelos provedores baratos; erro de provedor desce a ordem e, no fim, o OpenRouter escolhe.
 * Travou até o nosso timeout → a retentativa já começa no Fireworks (mais caro, mais estável).
 * "cloudflare" não serve o deepseek-v4.1-flash hoje; fica na ordem e é pulado.
 */
export const CHECK_PROVIDERS: ProviderPrefs = { order: ["inference-net", "relace", "cloudflare", "fireworks"], allow_fallbacks: true };
export const CHECK_RETRY_PROVIDERS: ProviderPrefs = { order: ["fireworks"], allow_fallbacks: true };
export const SPEAKER_TIMEOUT_MS = 20_000;
export const SPEAKER_JEV_TIMEOUT_MS = 15_000;
export const SPEAKER_JEV_FAST_TIMEOUT_MS = 5_000;
export const SPEAKER_JEV_COOLDOWN_MS = 60_000;
/** Fila de atribuição: atrasada (espera > 30 s ou > 3 na frente) só usa o Jev; acima de 10 descarta os mais antigos. */
export const SPEAKER_LATE_MS = 30_000;
export const SPEAKER_LATE_AHEAD = 3;
export const SPEAKER_QUEUE_MAX = 10;
export const SPEAKER_RETRIES = 1;
/** Abaixo disto a atribuição por fala fica null (incerto) e vale o mapa do rótulo. */
export const SPEAKER_MIN_CONFIDENCE = 0.6;
/** Só uma atribuição bem segura vira palpite do mapa por rótulo (fallback para as demais falas do rótulo). */
export const SPEAKER_MAP_MIN_CONFIDENCE = 0.75;
export const SWEEP_EVERY_MS = 15_000;
/** A análise espera no máximo isto pela atribuição de falante do próprio segmento (nunca trava a análise). */
export const SPEAKER_WAIT_MS = 8_000;
/** Tentativas por segmento (nota + extração) antes de 'error'; entre elas o segmento fica 'pending' e a varredura repete. */
export const SEGMENT_MAX_ATTEMPTS = 3;

// Ids em voo neste processo (compartilhado entre execuções: um DebateRun novo não duplica o que o anterior ainda faz).
const inflightSegments = new Set<number>();
const inflightClaims = new Set<number>();
/** Tentativas já falhadas por segmento neste processo (reinício zera: o segmento 'pending' ganha novas tentativas). */
const segmentAttempts = new Map<number, number>();

export class Analyzer {
  private fastLimit = pLimit(FAST_CONCURRENCY);
  private checkLimit = pLimit(CHECK_CONCURRENCY);
  private pending = new Set<Promise<unknown>>();
  /** Atribuições de falante rodam em fila única (cada uma usa as anteriores como contexto). */
  private speakerQueue: { segmentId: number; label: string | null; at: number; ahead: number; done: () => void }[] = [];
  private speakerRunning = false;
  /** últimas atribuições por rótulo (para o mapa por rótulo) */
  private labelHistory = new Map<string, { person: string | null; confidence: number }[]>();
  /** atribuição em andamento/na fila por segmento (a análise espera por ela, com limite) */
  private speakerPending = new Map<number, Promise<void>>();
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
    if (wordCount >= 6) this.requestSpeaker(segmentId, label);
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
      const pendingIds = (await db.pendingSegmentIds(this.debateId)).filter((id) => !inflightSegments.has(id));
      const sweepMaps = pendingIds.length ? await db.getSpeakerMaps(this.debateId) : null;
      for (const id of pendingIds) {
        if (inflightSegments.has(id)) continue;
        // retomada/reinício: sem atribuição de falante ainda → pede antes da análise (que espera por ela)
        const sg = await db.getSegment(id);
        if (sg && !sg.speaker_ai && !sg.speaker_override && !(sg.speaker_label && sweepMaps?.editorLabels.has(sg.speaker_label)) && !this.speakerPending.has(id) && sg.text.split(/\s+/).filter(Boolean).length >= 6) {
          this.requestSpeaker(id, sg.speaker_label);
        }
        log("sweep", `segmento ${id} pendente fora da fila; reenfileirado`);
        this.enqueueSegment(id);
        n++;
      }
      // 'skipped' com pelo menos minWords palavras não foi pulado por ser curto (o segmentador usa o mesmo limite): foi pelo falante
      const skipped = await db.skippedLongSegments(this.debateId, DEFAULT_SEGMENTER_OPTIONS.minWords);
      if (skipped.length) {
        const debate = await db.getDebate(this.debateId);
        if (debate) {
          const maps = await db.getSpeakerMaps(this.debateId);
          for (const sg of skipped) {
            if (inflightSegments.has(sg.id) || !shouldReanalyzeSkipped(resolveSpeaker(sg, maps), debate.candidates)) continue;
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

  private async contextLines(debateId: number, beforeMs: number, limit: number, candidates: Candidate[], maps: SpeakerMaps) {
    const prev = await db.previousSegments(debateId, beforeMs, limit);
    return prev.map((p) => {
      const person = resolveSpeaker(p, maps);
      return { seg: p, person, line: { who: personName(person, p.speaker_label, candidates), text: p.text } satisfies ContextLine };
    });
  }

  // --- 4. atribuição de falante por segmento (fora do caminho crítico; fila única, na ordem dos segmentos) ---
  private requestSpeaker(segmentId: number, label: string | null): void {
    if (this.closed) return;
    let done!: () => void;
    const p = new Promise<void>((r) => (done = r));
    this.speakerQueue.push({ segmentId, label, at: Date.now(), ahead: this.speakerQueue.length + (this.speakerRunning ? 1 : 0), done });
    // fila grande demais (Jev lento): descarta os mais antigos; as falas ficam sem speaker_ai
    while (this.speakerQueue.length > SPEAKER_QUEUE_MAX) {
      const old = this.speakerQueue.shift()!;
      log("speaker", `seg ${old.segmentId}: fila de atribuição acima de ${SPEAKER_QUEUE_MAX}; descartado (fica sem speaker_ai)`);
      old.done();
    }
    this.speakerPending.set(segmentId, p);
    void p.finally(() => {
      if (this.speakerPending.get(segmentId) === p) this.speakerPending.delete(segmentId);
    });
    void this.track(p);
    void this.pumpSpeaker();
  }

  private async pumpSpeaker(): Promise<void> {
    if (this.speakerRunning) return;
    this.speakerRunning = true;
    try {
      for (let it = this.speakerQueue.shift(); it; it = this.speakerQueue.shift()) {
        const late = Date.now() - it.at > SPEAKER_LATE_MS || it.ahead > SPEAKER_LATE_AHEAD;
        if (late) log("speaker", `seg ${it.segmentId}: fila atrasada; só Jev, timeout curto`);
        await this.assignSpeaker(it.segmentId, it.label, late).catch((e) => log("speaker", `seg ${it.segmentId}: atribuição falhou (fica sem speaker_ai): ${errMsg(e)}`));
        it.done();
      }
    } finally {
      this.speakerRunning = false;
    }
  }

  private async assignSpeaker(segmentId: number, label: string | null, jevOnly = false): Promise<void> {
    if (this.closed) return;
    const seg = await db.getSegment(segmentId);
    if (!seg || seg.speaker_override) return; // o editor já decidiu esta fala
    const debate = await db.getDebate(this.debateId);
    if (!debate) return;
    const maps = await db.getSpeakerMaps(this.debateId);
    // rótulo mapeado pelo editor vence a IA, exceto para detectar intervalo (anúncios reaproveitam rótulos):
    // nesse caso só o Jev (barato) roda e só um "intervalo" é gravado
    const editorMapped = !!label && maps.editorLabels.has(label);
    if (editorMapped) jevOnly = true;
    // intervalos (anúncios/vinhetas) não entram como contexto do prompt; busca mais trechos para compensar os descartados
    const ctx = (await this.contextLines(this.debateId, seg.start_ms, 16, debate.candidates, maps)).filter((c) => c.person !== BREAK).slice(-8);
    const labelCounts = label ? await db.labelAttributionCounts(this.debateId, label) : [];
    const d = await attributeSegment({
      candidates: debate.candidates,
      label,
      labelCounts,
      context: ctx.map((c) => ({ label: c.seg.speaker_label, person: c.person, text: c.seg.text })),
      text: seg.text,
      debateTitle: debate.title,
      jevOnly,
    });
    if (editorMapped) {
      if (d.person === BREAK) {
        await db.setSegmentSpeakerAi(segmentId, d.person, d.reason || null);
        log("speaker", `seg ${segmentId} [${label}] → intervalo (rótulo do editor ignorado) ${d.reason}`);
      }
      return;
    }
    await db.setSegmentSpeakerAi(segmentId, d.person, d.reason || null);
    let mapNote = "";
    // o mapa por rótulo continua como fallback; exige ≥2 atribuições seguras concordantes (sem discordante entre as 5 últimas)
    // e nunca sobrescreve linha existente (inclusive source='editor')
    if (label && d.person !== BREAK) {
      const h = [...(this.labelHistory.get(label) ?? []), { person: d.person, confidence: d.confidence }].slice(-5);
      this.labelHistory.set(label, h);
      const guess = mapGuess(h);
      if (guess && !maps.map.has(label) && (await db.insertAiSpeaker(this.debateId, label, guess))) mapNote = ` [mapa ${label} → ${guess}]`;
    }
    log("speaker", `seg ${segmentId} [${label ?? "?"}] → ${d.person ?? "incerto"} (${d.confidence.toFixed(2)}, ${d.via})${mapNote} ${d.reason}`);
  }

  // --- 5. análise do segmento ---
  private async analyze(segmentId: number): Promise<void> {
    let seg = await db.getSegment(segmentId);
    if (!seg || seg.analysis_status !== "pending") return;
    // atribuição de falante deste segmento em andamento: espera um pouco (nunca trava a análise)
    const pendingSpeaker = seg.speaker_override ? undefined : this.speakerPending.get(segmentId);
    if (pendingSpeaker) {
      await Promise.race([pendingSpeaker, sleep(SPEAKER_WAIT_MS)]);
      seg = (await db.getSegment(segmentId)) ?? seg;
      if (seg.analysis_status !== "pending") return;
    }
    const debate = await db.getDebate(this.debateId);
    if (!debate) return;
    const maps = await db.getSpeakerMaps(this.debateId);
    const person = resolveSpeaker(seg, maps);
    if (isSkippedSpeaker(person)) {
      await db.setSegmentResult(segmentId, "skipped", null);
      segmentAttempts.delete(segmentId);
      log("analysis", `seg ${segmentId}: ${person} — pulado`);
      return;
    }
    const who = personName(person, seg.speaker_label, debate.candidates);
    // intervalos nunca servem de contexto nem de "pergunta" para a resposta do candidato
    const ctx = (await this.contextLines(this.debateId, seg.start_ms, 16, debate.candidates, maps)).filter((c) => c.person !== BREAK).slice(-8);
    // pergunta: última fala de quem pergunta (mediador, jornalista, eleitor); senão a última fala de outro falante
    const q =
      [...ctx].reverse().find((c) => c.person !== null && (ASKER_ROLES as readonly string[]).includes(c.person)) ??
      [...ctx].reverse().find((c) => c.person !== person);
    const lastQuestion = q?.seg.text ?? null;
    const lines = ctx.slice(-4).map((c) => c.line);

    // nota de uma tentativa anterior já gravada não é refeita; afirmações já gravadas também não (guarda em extract)
    const [qr, er] = await Promise.allSettled([
      seg.quality ? Promise.resolve(seg.quality) : this.quality(who, lines, lastQuestion, seg.text),
      this.extract(seg, who, person, maps, lastQuestion, lines),
    ]);
    if (qr.status === "rejected") log("analysis", `seg ${segmentId}: qualidade falhou: ${errMsg(qr.reason)}`);
    if (er.status === "rejected") log("analysis", `seg ${segmentId}: extração falhou: ${errMsg(er.reason)}`);
    const attempt = (segmentAttempts.get(segmentId) ?? 0) + 1;
    const status = segmentOutcome(qr.status === "fulfilled", er.status === "fulfilled", attempt);
    await db.setSegmentResult(segmentId, status, qr.status === "fulfilled" ? qr.value : null);
    if (status === "pending") segmentAttempts.set(segmentId, attempt);
    else segmentAttempts.delete(segmentId);
    if (status === "done" && qr.status === "fulfilled") log("analysis", `seg ${segmentId} (${who}): nota ${qr.value.score.toFixed(1)}`);
    else if (status === "pending") log("analysis", `seg ${segmentId}: tentativa ${attempt}/${SEGMENT_MAX_ATTEMPTS} falhou; fica 'pending' e a varredura repete`);
    else if (status === "error") log("analysis", `seg ${segmentId}: ${attempt} tentativa(s) falharam → error`);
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

  private async extract(seg: db.SegmentRow, who: string, person: string | null, maps: SpeakerMaps, lastQuestion: string | null, lines: ContextLine[]): Promise<void> {
    if ((await db.countClaimsOfSegment(seg.id)) > 0) {
      log("analysis", `seg ${seg.id}: já tem afirmações registradas; extração não repetida`);
      return;
    }
    const sentences = seg.sentences.length ? seg.sentences : [{ i: 0, start_ms: seg.start_ms, end_ms: seg.end_ms, text: seg.text }];
    const known = sameSpeakerClaims(await db.recentClaims(this.debateId, KNOWN_CLAIMS_WINDOW), person, maps, KNOWN_CLAIMS_MAX);
    const maxClaims = maxClaimsFor(seg.end_ms - seg.start_ms);
    const numbered = sentences.map((s) => `[${s.i}] ${s.text}`).join("\n");
    const { data } = await chatJson(extractionSchema, {
      model: process.env.MODEL_FAST!,
      messages: extractionPrompt(who, numbered, known, maxClaims, lastQuestion, lines),
      jsonMode: true,
      temperature: 0,
      timeoutMs: FAST_TIMEOUT_MS,
      label: "extração",
    });
    const { rows, missing } = planClaimRows(data.claims, sentences, known, maxClaims);
    for (const i of missing) log("analysis", `seg ${seg.id}: afirmação ignorada (frase ${i} inexistente)`);
    // uma transação só (todas ou nenhuma); as checagens só entram na fila depois do commit
    const ids = await db.insertClaims(seg.id, rows);
    for (const id of ids) this.enqueueClaim(id);
    log("analysis", `seg ${seg.id}: ${ids.length} afirmação(ões) registrada(s)`);
  }

  // --- checagem ---

  /** Quem falou, calculado na hora da checagem (a atribuição de falante pode ter chegado depois). */
  private async whoFor(segmentId: number): Promise<string> {
    const seg = await db.getSegment(segmentId);
    if (!seg) return personName(null, null, []);
    const [debate, maps] = await Promise.all([db.getDebate(this.debateId), db.getSpeakerMaps(this.debateId)]);
    return personName(resolveSpeaker(seg, maps), seg.speaker_label, debate?.candidates ?? []);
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

  /** Checa com limitador próprio e prazo total (fila + chamadas) de CLAIM_DEADLINE_MS; estourou → 'error'. */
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
      const t0 = Date.now();
      const { data, citations, provider } = await chatJson(factSchema, {
        model: process.env.MODEL_FACTCHECK!,
        provider: CHECK_PROVIDERS,
        retryWith: { provider: CHECK_RETRY_PROVIDERS },
        messages: factcheckPrompt(who, claim.claim, claim.quote),
        webSearch: { maxResults: 5, engine: process.env.WEB_SEARCH_ENGINE || undefined },
        temperature: 0.1,
        timeoutMs: CHECK_TIMEOUT_MS,
        retries: 1,
        signal,
        label: `checagem #${claimId}`,
      });
      if (signal.aborted) throw new Error("prazo estourou");
      const { verdict, explanation, sources, confidence, noSource } = applySourceRule(data, citations);
      if (noSource) log("claims", `afirmação ${claimId}: veredito "${data.verdict}" sem fonte verificável na busca → sem_dados`);
      const ok = await db.finishClaim(claimId, { verdict, explanation, sources, confidence });
      const took = Math.round((Date.now() - t0) / 1000);
      log("claims", `afirmação ${claimId}: ${verdict} (${sources.length} fonte(s); ${provider ?? "provedor ?"}, ${took}s)${ok ? "" : " [ignorado: editada/oculta]"}`);
    } catch (e) {
      log("claims", `afirmação ${claimId}: erro na checagem: ${errMsg(e)}`);
      await db.failClaim(claimId).catch(() => undefined);
    }
  }
}

/**
 * Status do segmento depois de uma tentativa de análise: 'done' só com nota E extração concluídas.
 * Qualquer falha deixa 'pending' (a varredura repete; nota/afirmações já gravadas não são refeitas)
 * até SEGMENT_MAX_ATTEMPTS, e então 'error'.
 */
export function segmentOutcome(qualityOk: boolean, extractOk: boolean, attempt: number): "done" | "pending" | "error" {
  if (qualityOk && extractOk) return "done";
  return attempt < SEGMENT_MAX_ATTEMPTS ? "pending" : "error";
}

/** Falas que nunca vão para extração de afirmações nem para a nota de qualidade (analysis_status 'skipped'). */
export function isSkippedSpeaker(person: string | null): boolean {
  return person === MEDIATOR || person === JOURNALIST || person === VOTER || person === OTHER || person === BREAK;
}

/** O falante resolvido de um segmento 'skipped' longo agora é um candidato? (editor corrigiu o mapa) */
export function shouldReanalyzeSkipped(person: string | null, candidates: Candidate[]): boolean {
  return person !== null && candidates.some((c) => c.id === person);
}
