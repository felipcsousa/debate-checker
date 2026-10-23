// Sincronização v2: UMA passada da v2 sobre um debate (docs/analise-v2.md, 4.4). Lê o debate, agrupa os turnos, avalia e grava
// os que faltam, marca os órfãos como 'obsolete' e revisa as afirmações. O laço de 10 s do ao vivo (live.ts) e o script
// (scripts/analyze-v2.ts) rodam esta mesma passada; o que os distingue chega como DADO, na política (SyncPolicy).
// Escritas em turns e claim_reviews só pelo TurnSyncStore (sem DELETE); leituras pelo SyncInputs; o modelo por SyncDeps.
// Os adapters reais são o padrão (como CheckDeps em social/check.ts); os testes injetam memória e um modelo roteirizado.

import pLimit from "p-limit";
import type { Candidate, SpeakerMaps } from "@debate/shared";
import type { DebateRow, V2Config } from "../db.ts";
import { reviewWithModel, REVIEW_CONCURRENCY, type ReviewClaim, type ReviewData, type ReviewPlan } from "./review.ts";
import { evaluateTurn, RUBRIC_CONCURRENCY, type EvaluateOpts } from "./rubric.ts";
import {
  duplicateReview,
  makeReviewer,
  planTurns,
  reviewsToDo,
  reviewState,
  sameReview,
  upToDate,
  type RunCtx,
  type StoredReview,
  type TurnRow,
} from "./run.ts";
import type { TurnEvaluation } from "./schemas.ts";
import { createPgSyncInputs, type SyncInputs } from "./syncInputs.ts";
import { createPgTurnSyncStore, type TurnSyncStore } from "./syncStore.ts";
import { buildTurns, type DraftTurn, type TurnSegment } from "./turns.ts";

// ---------- portas ----------

/** As chamadas ao modelo. Os padrões são as reais; os testes injetam as suas. */
export interface SyncDeps {
  evaluateTurn(turn: DraftTurn, segments: readonly TurnSegment[], maps: SpeakerMaps, candidates: readonly Candidate[], opts: EvaluateOpts): Promise<TurnEvaluation & { provider?: string | null }>;
  /** Revisão de uma checagem pelo modelo (a de `kind: "model"`; editor e regra sem fonte não chamam o modelo). */
  review: typeof reviewWithModel;
}

export const realDeps: SyncDeps = { evaluateTurn, review: reviewWithModel };

/** Tudo o que a passada toca fora dela: escrita, leitura e modelo. */
export interface SyncPorts {
  store: TurnSyncStore;
  inputs: SyncInputs;
  deps: SyncDeps;
}

export const realPorts = (): SyncPorts => ({ store: createPgTurnSyncStore(), inputs: createPgSyncInputs(), deps: realDeps });

/** Tudo o que a avaliação de turnos precisa de um debate, lido de uma vez. `cfg` já lido por quem chama evita uma consulta. */
export async function loadRunCtx(inputs: SyncInputs, debate: DebateRow, cfg?: V2Config | null): Promise<RunCtx> {
  const segments = await inputs.segments(debate.id);
  const maps = await inputs.speakerMaps(debate.id);
  const marks = await inputs.questionMarks(debate.id);
  const config = cfg !== undefined ? cfg : await inputs.v2Config(debate.id);
  return { debate, candidates: debate.candidates, maps, segments, formatHint: config?.format_hint ?? null, marks };
}

// ---------- política ----------

/** Controle das tentativas de um item (turno ou checagem). Ao vivo guarda o estado entre as voltas; no lote não há segunda chance. */
export interface RetryTracker {
  /** Vale tentar o item agora? (backoff, tentativas esgotadas) */
  shouldAttempt(key: string, now: number): boolean;
  /** Registra uma falha. `exhausted`: acabaram as tentativas deste ciclo (o turno deve gravar 'error'). */
  onFail(key: string, now: number): { exhausted: boolean; fails: number; max: number };
  onSuccess(key: string): void;
}

/** Sem memória entre as tentativas: tenta sempre e a primeira falha já esgota (o lote grava 'error' na hora). */
export const immediateRetry: RetryTracker = {
  shouldAttempt: () => true,
  onFail: () => ({ exhausted: true, fails: 1, max: 1 }),
  onSuccess: () => undefined,
};

/** Onde as chamadas ao modelo rodam: a concorrência, o que está em voo e quem espera por elas. */
export interface WorkQueue {
  /** Agenda `task` sob `key`. false = não agendou (a chave já está em voo, ou a fila parou). */
  submit(lane: "turn" | "review", key: string, task: () => Promise<void>): boolean;
  /** Espera o que a passada agendou. No lote a passada só segue depois; ao vivo nada espera (o drain do LiveV2 cuida). */
  settle(): Promise<void>;
}

/** Fila do lote: um pLimit por tipo, e `settle` espera tudo. */
export function createBatchQueue(conc: { turn: number; review: number } = { turn: RUBRIC_CONCURRENCY, review: REVIEW_CONCURRENCY }): WorkQueue {
  const limit = { turn: pLimit(conc.turn), review: pLimit(conc.review) };
  let tasks: Promise<void>[] = [];
  return {
    submit(lane, _key, task) {
      tasks.push(limit[lane](task));
      return true;
    },
    async settle() {
      const t = tasks;
      tasks = [];
      await Promise.all(t);
    },
  };
}

/**
 * Como duplicatas (`kind: "duplicate"`) copiam a revisão da raiz:
 * - "changed" (ao vivo): copia a revisão da raiz como estava no início da passada e só grava se mudou (sameReview);
 * - "after-roots" (lote): sempre grava, e só depois das raízes: espera a raiz que esta passada ainda vai refazer.
 */
export type DuplicateMode = "changed" | "after-roots";

export interface SyncPolicy {
  /** quais partes rodam (o script tem --turns e --reviews) */
  turns: boolean;
  reviews: boolean;
  /** só planeja e avisa pelos hooks; não chama o modelo nem grava */
  dry: boolean;
  /** reavalia turnos 'done' e refaz revisões existentes */
  force: boolean;
  /** linha 'error' de mesmo formato volta à fila (o ao vivo controla o ritmo pelo RetryTracker) */
  retryErrors: boolean;
  /** no máximo tantos turnos e tantas revisões por passada (Infinity = sem limite) */
  limit: number;
  /** o debate terminou: o ao vivo fecha o turno aberto e marca todos os órfãos */
  final: boolean;
  /** Quais agrupamentos podem ser avaliados agora. Ao vivo, só os fechados (a vez já passou); no lote, todos. */
  eligible(drafts: readonly DraftTurn[], ctx: RunCtx, final: boolean): DraftTurn[];
  /** Dos turnos gravados que sumiram do agrupamento, quais viram 'obsolete' agora. */
  orphans(stale: readonly TurnRow[], eligible: readonly DraftTurn[], final: boolean): TurnRow[];
  /** O resultado do modelo ainda vale? false = descarta sem gravar. Ao vivo confere se o agrupamento mudou durante a chamada. */
  beforeSave?(d: DraftTurn, ctx: RunCtx, inputs: SyncInputs): Promise<boolean>;
  /** Prazo por tentativa e retentativas da rubrica e da revisão (ausente = o padrão do módulo). */
  turnTimeoutMs?: number;
  turnRetries?: number;
  reviewTimeoutMs?: number;
  reviewRetries?: number;
  /** nome do turno nos logs do modelo */
  label(d: DraftTurn): string;
  /** Esgotadas as tentativas, a linha gravada fica como está em vez de virar 'error'? (nunca se troca uma nota por erro) */
  keepOnError(prior: TurnRow | undefined, d: DraftTurn): boolean;
  retry: { turn: RetryTracker; review: RetryTracker };
  queue: WorkQueue;
  /** Editor e regra sem fonte não chamam o modelo: "inline" grava na hora, em sequência; "queue" passam pela fila como as demais. */
  quickReviews: "inline" | "queue";
  duplicates: DuplicateMode;
  /** Pode chamar o modelo nas revisões? false = as de `kind: "model"` ficam de fora (hook modelReviewsSkipped). */
  allowModelReviews(): boolean;
}

/** Política do lote (scripts/analyze-v2.ts): tudo de uma vez, sem filtro de turno fechado, 'error' na primeira falha. */
export function batchPolicy(o: { turns?: boolean; reviews?: boolean; dry?: boolean; force?: boolean; limit?: number } = {}): SyncPolicy {
  return {
    turns: o.turns ?? true,
    reviews: o.reviews ?? true,
    dry: o.dry ?? false,
    force: o.force ?? false,
    retryErrors: true,
    limit: o.limit ?? Infinity,
    final: false,
    eligible: (drafts) => [...drafts],
    orphans: (stale) => [...stale],
    label: (d) => `turno ${clock(d.start_ms)} ${d.person}`,
    // um turno já avaliado (com --force) e igual ao agrupamento não perde a nota por falha de rede
    keepOnError: upToDate,
    retry: { turn: immediateRetry, review: immediateRetry },
    queue: createBatchQueue(),
    quickReviews: "queue",
    duplicates: "after-roots",
    allowModelReviews: () => true,
  };
}

/** Minuto:segundo de uma posição da mídia, para os logs. */
export const clock = (ms: number): string => {
  const s = Math.round(ms / 1000);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
};

// ---------- hooks ----------

/** Quantos itens da fase já terminaram (com sucesso ou não) e quantos eram. */
export interface Progress {
  done: number;
  total: number;
}

/** Uma falha de item, como o RetryTracker a contou. */
export interface Failure {
  fails: number;
  max: number;
  exhausted: boolean;
}

/**
 * Por onde a passada conta o que faz (logs, impressão do --dry). Todos opcionais; os que dizem "ready" rodam depois do plano
 * e antes de chamar o modelo, e podem lançar para abortar a passada.
 */
export interface SyncHooks {
  loaded?(ctx: RunCtx): void;
  turnsPlanned?(p: { drafts: DraftTurn[]; existing: TurnRow[]; needs: DraftTurn[]; todo: DraftTurn[]; stale: TurnRow[] }): void;
  orphansMarked?(orphans: TurnRow[]): void;
  turnsReady?(todo: DraftTurn[]): void;
  turnSaved?(d: DraftTurn, ev: TurnEvaluation & { provider?: string | null }, ms: number, n: Progress): void;
  /** `beforeSave` disse que o resultado não vale mais */
  turnDiscarded?(d: DraftTurn, n: Progress): void;
  /** `kept`: esgotou as tentativas mas a nota anterior foi mantida (keepOnError) */
  turnFailed?(d: DraftTurn, err: unknown, f: Failure & { kept: boolean }, n: Progress): void;
  turnsDone?(r: { ok: number; failed: number }): void;
  reviewsPlanned?(p: { claims: ReviewClaim[]; plan: ReviewPlan[]; rows: StoredReview[]; needs: ReviewPlan[]; todo: ReviewPlan[]; dups: ReviewPlan[] }): void;
  reviewsReady?(todo: ReviewPlan[]): void;
  /** Revisão gravada (de qualquer tipo; as editor/regra gravadas "inline" também passam por aqui). */
  reviewSaved?(p: ReviewPlan, r: ReviewData, ms: number, n: Progress): void;
  /** `f` nulo: a revisão gravada "inline" falhou (não há controle de tentativas) */
  reviewFailed?(p: ReviewPlan, err: unknown, f: Failure | null, n: Progress): void;
  duplicateSaved?(p: ReviewPlan, r: ReviewData): void;
  duplicateFailed?(p: ReviewPlan, err: unknown): void;
  /** Duplicata que ficou sem gravar porque a raiz não tem revisão (`limited`: foi o limite que deixou a raiz de fora). */
  duplicatePending?(p: ReviewPlan, root: number, limited: boolean): void;
  modelReviewsSkipped?(): void;
  reviewsDone?(r: { ok: number; failed: number }): void;
}

// ---------- a passada ----------

export interface SyncResult {
  /** o que foi lido do debate (o script usa no resumo) */
  ctx: RunCtx;
  turns: { ok: number; failed: number; discarded: number };
  reviews: { ok: number; failed: number };
}

/**
 * Uma passada: carga → turnos (planeja, marca órfãos, avalia e grava) → revisões (editor/regra, modelo, depois duplicatas).
 * Erro de leitura ou de escrita fora do modelo sobe para quem chama; falha do modelo vira estado do item (RetryTracker e 'error').
 */
export async function syncPass(
  debate: DebateRow,
  policy: SyncPolicy,
  o: { cfg?: V2Config | null; hooks?: SyncHooks } & Partial<SyncPorts> = {},
): Promise<SyncResult> {
  const real = realPorts();
  const { store, inputs, deps } = { store: o.store ?? real.store, inputs: o.inputs ?? real.inputs, deps: o.deps ?? real.deps };
  const hooks = o.hooks ?? {};
  const ctx = await loadRunCtx(inputs, debate, o.cfg);
  hooks.loaded?.(ctx);
  const res: SyncResult = { ctx, turns: { ok: 0, failed: 0, discarded: 0 }, reviews: { ok: 0, failed: 0 } };
  if (policy.turns) await syncTurns(debate, ctx, policy, { store, inputs, deps }, hooks, res);
  if (policy.reviews) await syncReviews(debate, ctx, policy, { store, inputs, deps }, hooks, res);
  return res;
}

async function syncTurns(debate: DebateRow, ctx: RunCtx, policy: SyncPolicy, ports: SyncPorts, hooks: SyncHooks, res: SyncResult): Promise<void> {
  const { store, inputs, deps } = ports;
  const drafts = buildTurns(ctx.segments, ctx.maps, ctx.candidates);
  const eligible = policy.eligible(drafts, ctx, policy.final);
  const eligibleStarts = new Set(eligible.map((d) => d.start_ms));
  const existing = await store.listTurns(debate.id);
  const prior = new Map(existing.map((e) => [e.start_ms, e]));
  const plan = planTurns(drafts, existing, { force: policy.force, retryErrors: policy.retryErrors });
  const todo = plan.needs.filter((d) => eligibleStarts.has(d.start_ms)).slice(0, policy.limit);
  hooks.turnsPlanned?.({ drafts, existing, needs: plan.needs, todo, stale: plan.stale });
  if (policy.dry) return;

  const orphans = policy.orphans(plan.stale, eligible, policy.final);
  if (orphans.length) {
    await store.markObsolete(debate.id, orphans.map((x) => x.id));
    hooks.orphansMarked?.(orphans);
  }
  if (!todo.length) return;
  hooks.turnsReady?.(todo);

  const n = (): Progress => ({ done: res.turns.ok + res.turns.failed + res.turns.discarded, total: todo.length });
  for (const d of todo) {
    const key = `${debate.id}:t:${d.start_ms}`;
    // a chave de tentativas inclui o formato do turno: turno que mudou ganha novas tentativas
    const akey = `${key}:${d.end_ms}:${d.person}:${d.segment_ids.length}`;
    if (!policy.retry.turn.shouldAttempt(akey, Date.now())) continue;
    policy.queue.submit("turn", key, async () => {
      const t0 = Date.now();
      try {
        const ev = await deps.evaluateTurn(d, ctx.segments, ctx.maps, ctx.candidates, {
          debateTitle: ctx.debate.title,
          formatHint: ctx.formatHint,
          marks: ctx.marks,
          allTurns: drafts,
          label: policy.label(d),
          timeoutMs: policy.turnTimeoutMs,
          retries: policy.turnRetries,
        });
        // o agrupamento pode ter mudado durante a chamada ao modelo: a política decide se o resultado ainda vale (false = descarta)
        const keep = !policy.beforeSave || (await policy.beforeSave(d, ctx, inputs));
        if (keep) await store.upsertTurn(debate.id, d, ev, "done");
        policy.retry.turn.onSuccess(akey);
        if (keep) {
          res.turns.ok++;
          hooks.turnSaved?.(d, ev, Date.now() - t0, n());
        } else {
          res.turns.discarded++;
          hooks.turnDiscarded?.(d, n());
        }
      } catch (e) {
        const f = policy.retry.turn.onFail(akey, Date.now());
        res.turns.failed++;
        const kept = f.exhausted && policy.keepOnError(prior.get(d.start_ms), d);
        hooks.turnFailed?.(d, e, { ...f, kept }, n());
        if (f.exhausted && !kept) await store.upsertTurn(debate.id, d, null, "error").catch(() => undefined);
      }
    });
  }
  await policy.queue.settle();
  hooks.turnsDone?.({ ok: res.turns.ok, failed: res.turns.failed });
}

async function syncReviews(debate: DebateRow, ctx: RunCtx, policy: SyncPolicy, ports: SyncPorts, hooks: SyncHooks, res: SyncResult): Promise<void> {
  const { store, deps } = ports;
  const claims = await ports.inputs.claims(debate.id);
  const rows = await store.listReviews(debate.id);
  const { plan, done } = reviewState(claims, rows);
  const dups = plan.filter((p) => p.kind === "duplicate");
  const needs = reviewsToDo(plan, done, policy.force);
  const todo = needs.slice(0, policy.limit);
  hooks.reviewsPlanned?.({ claims, plan, rows, needs, todo, dups });
  if (policy.dry) return;

  const fresh = policy.duplicates === "after-roots"; // no lote, `done` acompanha o que esta passada grava
  const save = async (id: number, r: ReviewData) => {
    await store.upsertReview(debate.id, id, r);
    if (fresh) done.set(id, r);
  };
  const review = makeReviewer(ctx, claims, { timeoutMs: policy.reviewTimeoutMs, retries: policy.reviewRetries }, deps.review);
  hooks.reviewsReady?.(todo);

  const produced = new Set<number>(); // revisões gravadas nesta passada
  const n = (): Progress => ({ done: res.reviews.ok + res.reviews.failed, total: todo.length });
  for (const p of todo) {
    const id = p.claim.id;
    if (p.kind === "model" && !policy.allowModelReviews()) {
      hooks.modelReviewsSkipped?.();
      continue;
    }
    if (p.kind !== "model" && policy.quickReviews === "inline") {
      const t0 = Date.now();
      try {
        const r = await review(p);
        await save(id, r);
        produced.add(id);
        res.reviews.ok++;
        hooks.reviewSaved?.(p, r, Date.now() - t0, n());
      } catch (e) {
        res.reviews.failed++;
        hooks.reviewFailed?.(p, e, null, n());
      }
      continue;
    }
    const key = `${debate.id}:c:${id}`;
    if (!policy.retry.review.shouldAttempt(key, Date.now())) continue;
    policy.queue.submit("review", key, async () => {
      const t0 = Date.now();
      try {
        const r = await review(p);
        await save(id, r);
        produced.add(id);
        policy.retry.review.onSuccess(key);
        res.reviews.ok++;
        hooks.reviewSaved?.(p, r, Date.now() - t0, n());
      } catch (e) {
        const f = policy.retry.review.onFail(key, Date.now());
        res.reviews.failed++;
        hooks.reviewFailed?.(p, e, f, n());
      }
    });
  }
  await policy.queue.settle();

  // duplicata espera a revisão da raiz
  const todoIds = new Set(todo.map((p) => p.claim.id));
  for (const p of dups) {
    const r = duplicateReview(p, done);
    if (policy.duplicates === "changed") {
      // se a raiz ainda não tem revisão, fica para a próxima volta
      if (!r || sameReview(done.get(p.claim.id), r)) continue;
    } else {
      // só depois das originais, e sempre a partir da raiz: serve se acabou de ser revisada ou se não era para refazê-la agora
      const root = p.root!;
      if (!r || (todoIds.has(root) && !produced.has(root))) {
        const limited = Number.isFinite(policy.limit);
        if (!limited) res.reviews.failed++;
        hooks.duplicatePending?.(p, root, limited);
        continue;
      }
    }
    try {
      await save(p.claim.id, r);
      res.reviews.ok++;
      hooks.duplicateSaved?.(p, r);
    } catch (e) {
      res.reviews.failed++;
      hooks.duplicateFailed?.(p, e);
    }
  }
  hooks.reviewsDone?.({ ok: res.reviews.ok, failed: res.reviews.failed });
}
