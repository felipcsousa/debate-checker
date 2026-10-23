// Análise v2 ao vivo (docs/analise-v2.md, 4.4): enquanto o debate transmite e debates.v2_live está ligado, a cada volta
// fecha os turnos terminados, avalia os que faltam (rubrica) e revisa as checagens prontas. A passada em si é a de sync.ts,
// a mesma do script; aqui ficam o laço de 10 s, a decisão de fechamento e a política ao vivo (livePolicy).
// Roda dentro do Pipeline, no estilo do Analyzer: laço sem sobreposição, para no close e entra no drain do encerramento.

import pLimit from "p-limit";
import { BREAK, resolveSpeaker, type SpeakerMaps } from "@debate/shared";
import { errMsg, log, sleep } from "../log.ts";
import { orphanTurns } from "./run.ts";
import { realPorts, syncPass, type RetryTracker, type SyncHooks, type SyncPolicy, type SyncPorts, type WorkQueue } from "./sync.ts";
import { buildTurns, isRealSpeech, sortedSegments, TURN_GAP_MS, wordCount, type DraftTurn, type TurnSegment } from "./turns.ts";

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

// ---------- política ao vivo ----------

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

/** Tentativas da rubrica por turno: backoff de 15 s e 45 s, 3 falhas esgotam o ciclo, até 3 ciclos de 3 min. A chave inclui o formato do turno. */
export function createTurnRetry(fails = new Map<string, RetryState>()): RetryTracker {
  return {
    shouldAttempt: (key, now) => canRetry(fails.get(key), now),
    onFail(key, now) {
      const f = onTurnFailure(fails.get(key), now);
      fails.set(key, f.state);
      return { exhausted: f.exhausted, fails: f.state.fails || LIVE_MAX_ATTEMPTS, max: LIVE_MAX_ATTEMPTS };
    },
    onSuccess: (key) => void fails.delete(key),
  };
}

/** Tentativas da revisão por checagem: até 3 falhas, sem espera entre elas (a volta de 10 s já é o ritmo); depois a revisão fica sem. */
export function createReviewRetry(max = LIVE_MAX_ATTEMPTS, attempts = new Map<string, number>()): RetryTracker {
  return {
    shouldAttempt: (key) => (attempts.get(key) ?? 0) < max,
    onFail(key) {
      const n = (attempts.get(key) ?? 0) + 1;
      attempts.set(key, n);
      return { exhausted: n >= max, fails: n, max };
    },
    onSuccess: (key) => void attempts.delete(key),
  };
}

// Em voo e falhas por item neste processo, compartilhados entre execuções (um DebateRun novo não duplica o que o anterior ainda
// faz); o reinício zera.
const inflight = new Set<string>();
const turnRetry = createTurnRetry();
const reviewRetry = createReviewRetry();

const liveLabel = (d: DraftTurn) => `turno ${Math.round(d.start_ms / 1000)}s ${d.person}`;

/** O turno ainda existe no agrupamento de agora (mesmo início e mesma pessoa)? Se não, o resultado do modelo é descartado. */
const stillExists: NonNullable<SyncPolicy["beforeSave"]> = async (d, ctx, inputs) => {
  const segs = await inputs.segments(ctx.debate.id);
  const maps = await inputs.speakerMaps(ctx.debate.id);
  return buildTurns(segs, maps, ctx.candidates).some((t) => t.start_ms === d.start_ms && t.person === d.person);
};

/**
 * A política da passada ao vivo: só turnos fechados, órfãos só até o fim do último fechado, rubrica de 45 s com 2 retentativas,
 * revisão de 120 s com 1, 'error' só depois de esgotar as tentativas (e nunca sobre uma nota 'done'), editor e regra sem fonte
 * gravados na hora, duplicata copiada da raiz sem esperar a que ainda está em voo. `final`: o debate terminou, fecha tudo.
 */
export function livePolicy(queue: WorkQueue, final = false, over: Partial<SyncPolicy> = {}): SyncPolicy {
  return {
    turns: true,
    reviews: true,
    dry: false,
    force: false,
    // turnos 'error' voltam à fila; quem controla o ritmo (backoff, ciclos de 3 min) é o RetryTracker
    retryErrors: true,
    limit: Infinity,
    final,
    eligible: (drafts, ctx, fin) => closedTurns(drafts, ctx.segments, ctx.maps, fin),
    orphans: (stale, eligible, fin) => orphanTurns(stale, eligible.at(-1) ?? null, fin),
    beforeSave: stillExists,
    turnTimeoutMs: LIVE_RUBRIC_TIMEOUT_MS,
    turnRetries: LIVE_RUBRIC_RETRIES,
    reviewTimeoutMs: LIVE_REVIEW_TIMEOUT_MS,
    reviewRetries: LIVE_REVIEW_RETRIES,
    label: liveLabel,
    // nunca troca uma nota 'done' de um formato anterior por 'error'
    keepOnError: (prior) => prior?.status === "done",
    retry: { turn: turnRetry, review: reviewRetry },
    queue,
    quickReviews: "inline",
    duplicates: "changed",
    allowModelReviews: () => !!process.env.MODEL_FACTCHECK,
    ...over,
  };
}

/** Os logs da passada ao vivo. `warnOnce`: aviso que não deve se repetir a cada volta. */
export function liveHooks(warnOnce: (msg: string) => void): SyncHooks {
  return {
    orphansMarked: (orphans) => log("v2", `${orphans.length} turno(s) obsoleto(s): o agrupamento mudou (início ${orphans.map((o) => o.start_ms).join(", ")})`),
    turnSaved: (d, ev, ms) =>
      log("v2", `${liveLabel(d)}: evasão ${ev.quality.evasion}, ${ev.quality.parts_answered}/${ev.quality.question_parts.length} partes, ${ev.proposals.length} proposta(s) (${Math.round(ms / 1000)}s${ev.provider ? `, ${ev.provider}` : ""})`),
    turnDiscarded: (d) => log("v2", `${liveLabel(d)}: o agrupamento mudou durante a avaliação; resultado descartado`),
    turnFailed: (d, e, f) => {
      log("v2", `${liveLabel(d)}: falhou (${f.fails}/${f.max}): ${errMsg(e)}`);
      if (f.kept) log("v2", `${liveLabel(d)}: mantida a nota anterior (formato antigo) apesar da falha`);
    },
    // editor e regra sem fonte gravam em silêncio
    reviewSaved: (p, r, ms) => {
      if (p.kind === "model") log("v2", `revisão #${p.claim.id}: ${p.claim.verdict}${r.changed ? ` → ${r.verdict}` : " (igual)"} (${Math.round(ms / 1000)}s)`);
    },
    reviewFailed: (p, e, f) => log("v2", f ? `revisão #${p.claim.id}: falhou (${f.fails}/${f.max}): ${errMsg(e)}` : `revisão #${p.claim.id} (${p.kind}): ERRO ${errMsg(e)}`),
    duplicateFailed: (p, e) => log("v2", `revisão #${p.claim.id}: ERRO ${errMsg(e)}`),
    modelReviewsSkipped: () => warnOnce("v2 ao vivo: MODEL_FACTCHECK não definida; as revisões por modelo ficam de fora"),
  };
}

// ---------- LiveV2 ----------

export class LiveV2 {
  private turnLimit = pLimit(LIVE_TURN_CONCURRENCY);
  private reviewLimit = pLimit(LIVE_REVIEW_CONCURRENCY);
  private pending = new Set<Promise<unknown>>();
  private looping = false;
  private closed = false;
  private warned = new Set<string>();
  private ports: SyncPorts;
  private hooks = liveHooks((msg) => this.warnOnce(msg));
  /** Onde a passada agenda as chamadas ao modelo: nos limites desta instância, cada chave uma vez por vez, e o drain as espera. */
  private queue: WorkQueue = {
    submit: (lane, key, task) => {
      if (this.closed || inflight.has(key)) return false;
      inflight.add(key);
      const p = (lane === "turn" ? this.turnLimit : this.reviewLimit)(task).finally(() => inflight.delete(key));
      void this.track(p);
      return true;
    },
    settle: async () => undefined,
  };

  constructor(
    private debateId: number,
    ports: Partial<SyncPorts> = {},
  ) {
    this.ports = { ...realPorts(), ...ports };
  }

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
      const cfg = await this.ports.inputs.v2Config(this.debateId);
      if (!cfg?.v2_live) return;
      if (!process.env.OPENROUTER_API_KEY) {
        this.warnOnce("v2 ao vivo ligada, mas falta OPENROUTER_API_KEY; nada será avaliado");
        return;
      }
      const debate = await this.ports.inputs.debate(this.debateId);
      if (!debate) return;
      await syncPass(debate, livePolicy(this.queue, final), { ...this.ports, cfg, hooks: this.hooks });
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
}
