// Análise v2 ao vivo (docs/analise-v2.md, 4.4): enquanto o debate transmite e debates.v2_live está ligado, a cada volta
// fecha os turnos terminados, avalia os que faltam (rubrica) e revisa as checagens prontas. Mesmo código do script (run.ts).
// Roda dentro do Pipeline, no estilo do Analyzer: laço sem sobreposição, para no close e entra no drain do encerramento.

import pLimit from "p-limit";
import { BREAK, resolveSpeaker, type SpeakerMaps } from "@debate/shared";
import * as db from "../db.ts";
import { errMsg, log, sleep } from "../log.ts";
import {
  duplicateReview,
  evaluateAndSaveTurn,
  loadReviewState,
  loadRunCtx,
  loadSegments,
  loadTurnRows,
  makeReviewer,
  markTurnsObsolete,
  orphanTurns,
  planTurns,
  reviewsToDo,
  sameReview,
  saveReview,
  saveTurn,
  type RunCtx,
  type TurnRow,
} from "./run.ts";
import { buildTurns, isRealSpeech, sortedSegments, TURN_GAP_MS, wordCount, type DraftTurn, type TurnSegment } from "./turns.ts";
import type { ReviewPlan } from "./review.ts";

export const LIVE_V2_EVERY_MS = 10_000;
/** Chamadas simultâneas ao modelo: rubrica de turnos e revisão de checagens (cada fila com o seu limite). */
export const LIVE_TURN_CONCURRENCY = 4;
/**
 * Prazo por tentativa da rubrica ao vivo. A chamada típica leva 5–20 s, mas às vezes passa de 70 s (latência do provedor):
 * cortar cedo e tentar de novo sai mais rápido que esperar, e não segura a fila.
 */
export const LIVE_RUBRIC_TIMEOUT_MS = 45_000;
export const LIVE_RUBRIC_RETRIES = 2;
/** Revisão ao vivo: a busca web às vezes trava por minutos; corta em 2 min (com 1 retentativa) para não segurar a fila. */
export const LIVE_REVIEW_TIMEOUT_MS = 120_000;
export const LIVE_REVIEW_RETRIES = 1;
export const LIVE_REVIEW_CONCURRENCY = 2;
/** Falhas por item (em memória) antes de esgotar o ciclo: o turno vira 'error' (se não tinha nota); a revisão fica sem. */
export const LIVE_MAX_ATTEMPTS = 3;
/** Espera depois da 1ª e da 2ª falha de um turno (backoff). */
export const TURN_BACKOFF_MS = [15_000, 45_000] as const;
/** Depois de esgotar um ciclo, o turno 'error' volta a ser tentado a cada tanto, por até este número de ciclos extras. */
export const ERROR_RETRY_MS = 180_000;
export const ERROR_RETRY_CYCLES = 3;
/** A guarda de atribuição olha para trás do início do turno até tanto (ou até o fim do turno anterior, se for menos). */
export const ATTRIBUTION_LOOKBACK_MS = 60_000;
/** Prazo total do encerramento (volta final + avaliações). */
export const FINALIZE_MS = 180_000;
/** Fala com tantas palavras ou mais espera atribuição de falante por fala (como o Analyzer: abaixo disso não pede). */
export const ATTRIBUTION_MIN_WORDS = 6;
/** Espera por atribuição de falante vale só para falas recentes (a mídia avançou mais que isto: a IA já desistiu). */
export const ATTRIBUTION_MAX_WAIT_MS = 120_000;

// ---------- funções puras ----------

/**
 * Fala esperando a atribuição de falante: sem speaker_ai, sem override e sem mapa do editor, com 6 palavras ou mais.
 * speaker_ai_reason não nulo = a IA já tentou (incerta ou falhou): não bloqueia.
 */
export function awaitingAttribution(seg: TurnSegment, maps: SpeakerMaps): boolean {
  return (
    !seg.speaker_ai &&
    !seg.speaker_ai_reason &&
    !seg.speaker_override &&
    !(seg.speaker_label && maps.editorLabels.has(seg.speaker_label)) &&
    wordCount(seg.text) >= ATTRIBUTION_MIN_WORDS
  );
}

/** Falas ainda esperando a atribuição: recentes (a IA não desistiu) e sem nenhuma fala posterior já atribuída (a fila é FIFO). */
function waitingSegments(sorted: readonly TurnSegment[], maps: SpeakerMaps, mediaEnd: number): TurnSegment[] {
  let lastTried = -Infinity;
  for (const s of sorted) if (s.speaker_ai || s.speaker_ai_reason) lastTried = Math.max(lastTried, s.start_ms);
  return sorted.filter((s) => awaitingAttribution(s, maps) && mediaEnd - s.end_ms <= ATTRIBUTION_MAX_WAIT_MS && s.start_ms >= lastTried);
}

/**
 * Turnos FECHADOS (a vez já passou): existe, depois da última fala do turno (mesma ordem de buildTurns: start_ms, id), uma fala
 * real (≥ 12 palavras ou ≥ 6 s) de outra pessoa resolvida (candidato, mediador, jornalista, eleitor...), mesmo que sobreposta
 * ao fim dela, ou a mídia (maior end_ms) passou de end_ms + 30 s.
 * Não fecha enquanto alguma fala ainda espera atribuição de falante e está entre (início do turno − até 60 s, limitado ao fim do
 * turno anterior) e quem o fechou (ou o fim da mídia, se fechou pelo silêncio): ela pode ser de outra pessoa e quebrar o turno,
 * ou do próprio candidato e puxar o início dele para trás. Com `final` (debate encerrado) fecha tudo.
 */
export function closedTurns(drafts: readonly DraftTurn[], segments: readonly TurnSegment[], maps: SpeakerMaps, final = false): DraftTurn[] {
  if (final) return [...drafts];
  const sorted = sortedSegments(segments);
  const byId = new Map(sorted.map((s) => [s.id, s]));
  const mediaEnd = sorted.reduce((m, s) => Math.max(m, s.end_ms), 0);
  const waiting = waitingSegments(sorted, maps, mediaEnd);
  const byStart = [...drafts].sort((a, b) => a.start_ms - b.start_ms);
  return drafts.filter((d) => {
    const own = new Set(d.segment_ids);
    const ownSegs = d.segment_ids.map((id) => byId.get(id)).filter((x): x is TurnSegment => !!x);
    const lastOwn = ownSegs.reduce<TurnSegment | null>((m, s) => (!m || s.start_ms > m.start_ms || (s.start_ms === m.start_ms && s.id > m.id) ? s : m), null);
    const closer = sorted.find((s) => {
      if (own.has(s.id) || !isRealSpeech(s)) return false;
      if (lastOwn && (s.start_ms < lastOwn.start_ms || (s.start_ms === lastOwn.start_ms && s.id < lastOwn.id))) return false;
      if (!lastOwn && s.start_ms < d.end_ms) return false;
      const p = resolveSpeaker(s, maps);
      return p !== null && p !== BREAK && p !== d.person;
    });
    if (!closer && mediaEnd <= d.end_ms + TURN_GAP_MS) return false;
    const prevEnd = byStart.filter((t) => t.start_ms < d.start_ms).reduce((m, t) => Math.max(m, t.end_ms), -Infinity);
    const from = d.start_ms - Math.min(ATTRIBUTION_LOOKBACK_MS, Math.max(0, d.start_ms - prevEnd));
    const upTo = closer ? closer.start_ms : Infinity;
    return !waiting.some((s) => s.start_ms >= from && s.start_ms <= upTo);
  });
}

// ---------- LiveV2 ----------

// Em voo neste processo (compartilhado entre execuções: um DebateRun novo não duplica o que o anterior ainda faz).
const inflight = new Set<string>();
/** Falhas por item neste processo; reinício zera. A chave inclui o formato do turno: turno que mudou ganha novas tentativas. */
const attempts = new Map<string, number>();

/** Estado de falhas da rubrica de um turno (em memória). */
export interface RetryState {
  /** falhas seguidas no ciclo atual */
  fails: number;
  /** ciclos já esgotados (cada um terminou em 'error') */
  cycles: number;
  /** não tentar antes disto (ms epoch); Infinity = desistiu */
  nextAt: number;
}

/** Registra uma falha: backoff entre as tentativas; ao esgotar o ciclo pede para gravar 'error' e volta a tentar a cada 3 min, por até 3 ciclos. */
export function onTurnFailure(prev: RetryState | undefined, now: number): { state: RetryState; exhausted: boolean } {
  const fails = (prev?.fails ?? 0) + 1;
  const cycles = prev?.cycles ?? 0;
  if (fails < LIVE_MAX_ATTEMPTS) return { state: { fails, cycles, nextAt: now + TURN_BACKOFF_MS[Math.min(fails, TURN_BACKOFF_MS.length) - 1]! }, exhausted: false };
  const done = cycles + 1;
  return { state: { fails: 0, cycles: done, nextAt: done > ERROR_RETRY_CYCLES ? Infinity : now + ERROR_RETRY_MS }, exhausted: true };
}

export const canRetry = (st: RetryState | undefined, now: number): boolean => !st || now >= st.nextAt;

const turnFails = new Map<string, RetryState>();

export class LiveV2 {
  private turnLimit = pLimit(LIVE_TURN_CONCURRENCY);
  private reviewLimit = pLimit(LIVE_REVIEW_CONCURRENCY);
  private pending = new Set<Promise<unknown>>();
  private looping = false;
  private closed = false;
  private warned = new Set<string>();

  constructor(private debateId: number) {}

  private track<T>(p: Promise<T>): Promise<T> {
    this.pending.add(p);
    void p.finally(() => this.pending.delete(p)).catch(() => undefined);
    return p;
  }

  /** Impede novas voltas e novos itens (o que já está em voo termina sozinho). */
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

  /**
   * Encerramento, com prazo TOTAL de `timeoutMs` (volta + avaliações). Com `final` (o debate de fato terminou: nenhuma fala nova
   * virá) a volta fecha todos os turnos; sem ele (parada por deploy/SIGTERM, "não está mais live") é uma volta normal.
   * Devolve true se não sobrou nada em voo dentro do prazo.
   */
  async finalize(timeoutMs: number, final = true): Promise<boolean> {
    const t0 = Date.now();
    const lap = (async () => {
      while (this.looping && Date.now() - t0 < timeoutMs) await sleep(200); // a volta em curso termina antes
      await this.tick(final);
    })();
    await Promise.race([lap, sleep(timeoutMs)]);
    const left = Math.max(0, timeoutMs - (Date.now() - t0));
    return (await this.drain(left)) && !this.looping;
  }

  /** Uma volta (a cada LIVE_V2_EVERY_MS). Sem sobreposição; só age com debates.v2_live ligado, lido a cada volta. */
  async tick(final = false): Promise<void> {
    if ((this.closed && !final) || this.looping) return;
    this.looping = true;
    try {
      const cfg = await db.getV2Config(this.debateId);
      if (!cfg?.v2_live) return;
      if (!process.env.OPENROUTER_API_KEY) {
        this.warnOnce("v2 ao vivo ligada, mas falta OPENROUTER_API_KEY; nada será avaliado");
        return;
      }
      const debate = await db.getDebate(this.debateId);
      if (!debate) return;
      const ctx = await loadRunCtx(debate, cfg);
      await this.turns(ctx, final);
      await this.reviews(ctx);
    } catch (e) {
      log("v2", `volta falhou (repete em ${LIVE_V2_EVERY_MS / 1000}s): ${errMsg(e)}`);
    } finally {
      this.looping = false;
    }
  }

  private warnOnce(msg: string): void {
    if (this.warned.has(msg)) return;
    this.warned.add(msg);
    log("v2", msg);
  }

  // --- turnos ---

  private async turns(ctx: RunCtx, final: boolean): Promise<void> {
    const drafts = buildTurns(ctx.segments, ctx.maps, ctx.candidates);
    const closed = closedTurns(drafts, ctx.segments, ctx.maps, final);
    const closedStarts = new Set(closed.map((d) => d.start_ms));
    const existing = await loadTurnRows(this.debateId);
    const prior = new Map(existing.map((e) => [e.start_ms, e]));
    // turnos 'error' voltam à fila; quem controla o ritmo (backoff, ciclos de 3 min) é turnFails
    const plan = planTurns(drafts, existing, { retryErrors: true });

    const orphans = orphanTurns(plan.stale, closed.at(-1) ?? null, final);
    if (orphans.length) {
      await markTurnsObsolete(this.debateId, orphans.map((o) => o.id));
      log("v2", `${orphans.length} turno(s) obsoleto(s): o agrupamento mudou (início ${orphans.map((o) => o.start_ms).join(", ")})`);
    }
    for (const d of plan.needs) if (closedStarts.has(d.start_ms)) this.enqueueTurn(ctx, d, drafts, prior.get(d.start_ms));
  }

  /** O turno ainda existe no agrupamento de agora (mesmo início e mesma pessoa)? Se não, o resultado do modelo é descartado. */
  private async stillExists(ctx: RunCtx, d: DraftTurn): Promise<boolean> {
    const segs = await loadSegments(this.debateId);
    const maps = await db.getSpeakerMaps(this.debateId);
    return buildTurns(segs, maps, ctx.candidates).some((t) => t.start_ms === d.start_ms && t.person === d.person);
  }

  private enqueueTurn(ctx: RunCtx, d: DraftTurn, drafts: readonly DraftTurn[], prior: TurnRow | undefined): void {
    const key = `${this.debateId}:t:${d.start_ms}`;
    const akey = `${key}:${d.end_ms}:${d.person}:${d.segment_ids.length}`;
    if (this.closed || inflight.has(key) || !canRetry(turnFails.get(akey), Date.now())) return;
    inflight.add(key);
    const label = `turno ${Math.round(d.start_ms / 1000)}s ${d.person}`;
    const p = this.turnLimit(async () => {
      const t0 = Date.now();
      try {
        const ev = await evaluateAndSaveTurn(ctx, d, { allTurns: drafts, label, timeoutMs: LIVE_RUBRIC_TIMEOUT_MS, retries: LIVE_RUBRIC_RETRIES, beforeSave: () => this.stillExists(ctx, d) });
        turnFails.delete(akey);
        if (!ev) log("v2", `${label}: o agrupamento mudou durante a avaliação; resultado descartado`);
        else log("v2", `${label}: evasão ${ev.quality.evasion}, ${ev.quality.parts_answered}/${ev.quality.question_parts.length} partes, ${ev.proposals.length} proposta(s) (${Math.round((Date.now() - t0) / 1000)}s${"provider" in ev && ev.provider ? `, ${ev.provider}` : ""})`);
      } catch (e) {
        const f = onTurnFailure(turnFails.get(akey), Date.now());
        turnFails.set(akey, f.state);
        log("v2", `${label}: falhou (${f.state.fails || LIVE_MAX_ATTEMPTS}/${LIVE_MAX_ATTEMPTS}): ${errMsg(e)}`);
        if (f.exhausted) {
          // nunca troca uma nota 'done' de um formato anterior por 'error'
          if (prior?.status === "done") log("v2", `${label}: mantida a nota anterior (formato antigo) apesar da falha`);
          else await saveTurn(this.debateId, d, null, "error").catch(() => undefined);
        }
      }
    }).finally(() => inflight.delete(key));
    void this.track(p);
  }

  // --- revisões ---

  private async reviews(ctx: RunCtx): Promise<void> {
    const st = await loadReviewState(this.debateId);
    const review = makeReviewer(ctx, st.claims, { timeoutMs: LIVE_REVIEW_TIMEOUT_MS, retries: LIVE_REVIEW_RETRIES });
    for (const p of reviewsToDo(st.plan, st.done)) {
      if (p.kind === "model") {
        if (process.env.MODEL_FACTCHECK) this.enqueueReview(p, review);
        else this.warnOnce("v2 ao vivo: MODEL_FACTCHECK não definida; as revisões por modelo ficam de fora");
      } else await this.saveQuick(p, review); // editor e regra sem fonte não chamam o modelo
    }
    // duplicata espera a revisão da raiz (se a raiz ainda não tem, fica para a próxima volta)
    for (const p of st.plan) {
      if (p.kind !== "duplicate") continue;
      const r = duplicateReview(p, st.done);
      if (!r || sameReview(st.done.get(p.claim.id), r)) continue;
      await saveReview(this.debateId, p.claim.id, r).catch((e) => log("v2", `revisão #${p.claim.id}: ERRO ${errMsg(e)}`));
    }
  }

  private async saveQuick(p: ReviewPlan, review: ReturnType<typeof makeReviewer>): Promise<void> {
    try {
      await saveReview(this.debateId, p.claim.id, await review(p));
    } catch (e) {
      log("v2", `revisão #${p.claim.id} (${p.kind}): ERRO ${errMsg(e)}`);
    }
  }

  private enqueueReview(p: ReviewPlan, review: ReturnType<typeof makeReviewer>): void {
    const key = `${this.debateId}:c:${p.claim.id}`;
    if (this.closed || inflight.has(key) || (attempts.get(key) ?? 0) >= LIVE_MAX_ATTEMPTS) return;
    inflight.add(key);
    const p2 = this.reviewLimit(async () => {
      const t0 = Date.now();
      try {
        const r = await review(p);
        await saveReview(this.debateId, p.claim.id, r);
        attempts.delete(key);
        log("v2", `revisão #${p.claim.id}: ${p.claim.verdict}${r.changed ? ` → ${r.verdict}` : " (igual)"} (${Math.round((Date.now() - t0) / 1000)}s)`);
      } catch (e) {
        const n = (attempts.get(key) ?? 0) + 1;
        attempts.set(key, n);
        log("v2", `revisão #${p.claim.id}: falhou (${n}/${LIVE_MAX_ATTEMPTS}): ${errMsg(e)}`);
      }
    }).finally(() => inflight.delete(key));
    void this.track(p2);
  }
}
