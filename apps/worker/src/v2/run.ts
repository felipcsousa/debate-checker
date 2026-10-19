// Análise v2: o que o script (scripts/analyze-v2.ts) e o LiveV2 (live.ts) usam em comum: ler o debate, planejar,
// avaliar e gravar turnos, planejar e gravar revisões. Docs: docs/analise-v2.md, 1.5 e 4.4.
// Regra de ouro: NUNCA DELETE em turns nem em claim_reviews (o feed do site é por rev e não sabe apagar):
// turno que deixou de existir vira status 'obsolete'; revisão desatualizada é sobrescrita por upsert.

import type pg from "pg";
import { resolveSpeaker, type Candidate, type SpeakerMaps } from "@debate/shared";
import { personName } from "../analysis.ts";
import * as db from "../db.ts";
import { withRetry } from "../retry.ts";
import { evaluateTurn } from "./rubric.ts";
import type { TurnEvaluation } from "./schemas.ts";
import {
  copyForDuplicate,
  copyV1,
  isStaleReview,
  planReviews,
  reviewWithModel,
  ruleOnlyReview,
  siblingsFor,
  type ReviewClaim,
  type ReviewData,
  type ReviewPlan,
} from "./review.ts";
import type { DraftTurn, TurnSegment } from "./turns.ts";

/** Consulta ao banco com retentativa, pelo pool único de db.ts (o proxy de produção aceita poucas sessões: sem conexões extras). */
export const Q = <R extends pg.QueryResultRow = any>(text: string, params: unknown[] = []) => withRetry(() => db.getPool().query<R>(text, params), { label: "analyze-v2" });

// ---------- leitura ----------

/** Tudo o que a avaliação de turnos precisa de um debate, lido de uma vez. */
export interface RunCtx {
  debate: db.DebateRow;
  candidates: Candidate[];
  maps: SpeakerMaps;
  segments: TurnSegment[];
  /** debates.format_hint */
  formatHint: string | null;
  /** question_marks, em ordem de at_ms */
  marks: db.QuestionMarkRow[];
}

export async function loadSegments(debateId: number): Promise<TurnSegment[]> {
  return (await Q<TurnSegment>("SELECT id, speaker_label, speaker_override, speaker_ai, speaker_ai_reason, start_ms, end_ms, text FROM segments WHERE debate_id = $1 ORDER BY start_ms, id", [debateId])).rows;
}

/** `cfg` (debates.v2_live/format_hint) já lido por quem chama evita uma consulta. Consultas em sequência: o pool é pequeno. */
export async function loadRunCtx(debate: db.DebateRow, cfg?: db.V2Config | null): Promise<RunCtx> {
  const segments = await loadSegments(debate.id);
  const maps = await db.getSpeakerMaps(debate.id);
  const marks = await db.listQuestionMarks(debate.id);
  const config = cfg !== undefined ? cfg : await db.getV2Config(debate.id);
  return { debate, candidates: debate.candidates, maps, segments, formatHint: config?.format_hint ?? null, marks };
}

// ---------- turnos ----------

export interface TurnRow {
  id: number;
  person: string;
  start_ms: number;
  end_ms: number;
  segment_ids: number[];
  status: string;
}

export async function loadTurnRows(debateId: number): Promise<TurnRow[]> {
  return (await Q<TurnRow>("SELECT id, person, start_ms, end_ms, segment_ids, status FROM turns WHERE debate_id = $1", [debateId])).rows;
}

export const sameIds = (a: readonly number[], b: readonly number[]) => a.length === b.length && a.every((x, i) => x === b[i]);

/** O turno gravado tem a mesma pessoa, o mesmo fim e as mesmas falas do agrupamento atual? (o início é a chave) */
export const sameShape = (e: TurnRow, d: DraftTurn): boolean => e.person === d.person && e.end_ms === d.end_ms && sameIds(e.segment_ids, d.segment_ids);

/** Turno gravado já avaliado e igual ao agrupamento atual. */
export const upToDate = (e: TurnRow | undefined, d: DraftTurn): boolean => !!e && e.status === "done" && sameShape(e, d);

/**
 * Precisa (re)avaliar? Sem linha, ou linha de outro formato, ou 'obsolete'/'pending' (um turno novo reaproveita a linha do mesmo start_ms).
 * Linha 'error' com o mesmo formato: o script tenta de novo (`retryErrors`); o LiveV2 não (ele mesmo grava 'error' depois de 3 tentativas).
 */
export function turnNeedsEval(e: TurnRow | undefined, d: DraftTurn, retryErrors = true): boolean {
  if (!e || !sameShape(e, d)) return true;
  if (e.status === "done") return false;
  if (e.status === "error") return retryErrors;
  return true;
}

export interface TurnPlan {
  /** agrupamentos a avaliar */
  needs: DraftTurn[];
  /** turnos gravados (ainda não 'obsolete') cujo start_ms não existe mais no agrupamento */
  stale: TurnRow[];
}

export function planTurns(drafts: readonly DraftTurn[], existing: readonly TurnRow[], opts: { force?: boolean; retryErrors?: boolean } = {}): TurnPlan {
  const byStart = new Map(existing.map((e) => [e.start_ms, e]));
  const starts = new Set(drafts.map((d) => d.start_ms));
  return {
    needs: drafts.filter((d) => opts.force || turnNeedsEval(byStart.get(d.start_ms), d, opts.retryErrors ?? true)),
    stale: existing.filter((e) => e.status !== "obsolete" && !starts.has(e.start_ms)),
  };
}

/**
 * Turnos órfãos do LiveV2: o start_ms sumiu do agrupamento. Só viram 'obsolete' os que começam antes do fim do último turno fechado
 * (depois dele o agrupamento ainda está em movimento); sem turno fechado, nenhum. No encerramento (`final`), todos.
 */
export function orphanTurns(stale: readonly TurnRow[], lastClosed: DraftTurn | null, final = false): TurnRow[] {
  if (final) return [...stale];
  if (!lastClosed) return [];
  return stale.filter((e) => e.start_ms <= lastClosed.end_ms);
}

/** Nunca DELETE: o turno que deixou de existir fica 'obsolete' (o rev sobe e o feed avisa o site). */
export async function markTurnsObsolete(debateId: number, ids: readonly number[]): Promise<void> {
  if (!ids.length) return;
  await Q("UPDATE turns SET status = 'obsolete' WHERE debate_id = $1 AND id = ANY($2::int[]) AND status <> 'obsolete'", [debateId, [...ids]]);
}

/** Upsert por (debate_id, start_ms): o turno novo com o mesmo início reaproveita a linha (inclusive de um 'obsolete'). */
export async function saveTurn(
  debateId: number,
  d: DraftTurn,
  ev: Pick<TurnEvaluation, "question" | "quality" | "proposals"> | null,
  status: "done" | "error",
): Promise<void> {
  await Q(
    `INSERT INTO turns (debate_id, person, segment_ids, start_ms, end_ms, question, quality, proposals, status)
     VALUES ($1, $2, $3::int[], $4, $5, $6, $7::jsonb, $8::jsonb, $9)
     ON CONFLICT (debate_id, start_ms) DO UPDATE SET person = EXCLUDED.person, segment_ids = EXCLUDED.segment_ids, end_ms = EXCLUDED.end_ms,
       question = EXCLUDED.question, quality = EXCLUDED.quality, proposals = EXCLUDED.proposals, status = EXCLUDED.status`,
    [debateId, d.person, d.segment_ids, d.start_ms, d.end_ms, ev?.question ?? null, ev ? JSON.stringify(ev.quality) : null, JSON.stringify(ev?.proposals ?? []), status],
  );
}

/** Avalia um turno com o modelo (usando formato e marcas do editor) e grava como 'done'. Lança se o modelo falhar; null se `beforeSave` descartou. */
export async function evaluateAndSaveTurn(
  ctx: RunCtx,
  d: DraftTurn,
  opts: { allTurns?: readonly DraftTurn[]; label?: string; signal?: AbortSignal; timeoutMs?: number; retries?: number; beforeSave?: () => Promise<boolean> } = {},
): Promise<TurnEvaluation | null> {
  const ev = await evaluateTurn(d, ctx.segments, ctx.maps, ctx.candidates, {
    debateTitle: ctx.debate.title,
    formatHint: ctx.formatHint,
    marks: ctx.marks,
    allTurns: opts.allTurns,
    label: opts.label,
    signal: opts.signal,
    timeoutMs: opts.timeoutMs,
    retries: opts.retries,
  });
  // o agrupamento pode ter mudado durante a chamada ao modelo: quem chama decide se o resultado ainda vale (false = descarta)
  if (opts.beforeSave && !(await opts.beforeSave())) return null;
  await saveTurn(ctx.debate.id, d, ev, "done");
  return ev;
}

// ---------- revisões ----------

export interface StoredReview extends ReviewData {
  claim_id: number;
}

export interface ReviewState {
  claims: ReviewClaim[];
  plan: ReviewPlan[];
  /** revisões gravadas, por claim_id */
  done: Map<number, ReviewData>;
  rows: StoredReview[];
}

export async function loadReviewState(debateId: number): Promise<ReviewState> {
  const claims = (
    await Q<ReviewClaim>(
      `SELECT id, segment_id, start_ms, claim, quote, duplicate_of, status, verdict, explanation, sources, confidence, edited_by_editor
         FROM claims WHERE debate_id = $1 ORDER BY start_ms, id`,
      [debateId],
    )
  ).rows;
  const rows = (await Q<StoredReview>("SELECT claim_id, verdict, explanation, sources, confidence, parts, changed, reason FROM claim_reviews WHERE debate_id = $1", [debateId])).rows;
  return { claims, plan: planReviews(claims), done: new Map(rows.map(({ claim_id, ...r }) => [claim_id, r])), rows };
}

/** Revisões que não são duplicatas e faltam ou estão velhas (ou todas, com `force`). Duplicatas vão por `duplicateReview`. */
export function reviewsToDo(plan: readonly ReviewPlan[], done: ReadonlyMap<number, ReviewData>, force = false): ReviewPlan[] {
  return plan.filter((p) => p.kind !== "duplicate" && (force || !done.has(p.claim.id) || isStaleReview(p, done.get(p.claim.id)!)));
}

/** Revisão de uma duplicata copiada da revisão da raiz; null se a raiz ainda não tem revisão. */
export function duplicateReview(p: ReviewPlan, done: ReadonlyMap<number, ReviewData>): ReviewData | null {
  const rootReview = p.root === undefined ? undefined : done.get(p.root);
  return rootReview ? copyForDuplicate(rootReview, p.claim) : null;
}

/** Já gravada e igual ao que sairia agora? (evita um UPDATE sem efeito, que subiria o rev à toa) */
export const sameReview = (a: ReviewData | undefined, b: ReviewData): boolean => !!a && a.verdict === b.verdict && a.explanation === b.explanation && a.changed === b.changed && a.reason === b.reason;

/** Upsert por claim_id: a revisão desatualizada é sobrescrita, nunca apagada. */
export async function saveReview(debateId: number, claimId: number, r: ReviewData): Promise<void> {
  await Q(
    `INSERT INTO claim_reviews (claim_id, debate_id, verdict, explanation, sources, confidence, parts, changed, reason)
     VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7::jsonb, $8, $9)
     ON CONFLICT (claim_id) DO UPDATE SET verdict = EXCLUDED.verdict, explanation = EXCLUDED.explanation, sources = EXCLUDED.sources,
       confidence = EXCLUDED.confidence, parts = EXCLUDED.parts, changed = EXCLUDED.changed, reason = EXCLUDED.reason`,
    [claimId, debateId, r.verdict, r.explanation, JSON.stringify(r.sources), r.confidence, JSON.stringify(r.parts), r.changed, r.reason],
  );
}

/**
 * Função que produz a revisão de uma checagem (editor copia a v1; regra sem fonte; modelo com as afirmações irmãs).
 * Duplicatas NÃO passam por aqui. `who` resolve o falante da afirmação a partir de segmentos e mapas atuais.
 */
export function makeReviewer(
  ctx: Pick<RunCtx, "candidates" | "maps" | "segments">,
  claims: readonly ReviewClaim[],
  limits: { timeoutMs?: number; retries?: number } = {},
): (p: ReviewPlan, signal?: AbortSignal) => Promise<ReviewData> {
  const segById = new Map(ctx.segments.map((s) => [s.id, s]));
  const who = (c: ReviewClaim) => {
    const s = segById.get(c.segment_id);
    return personName(s ? resolveSpeaker(s, ctx.maps) : null, s?.speaker_label ?? null, [...ctx.candidates]);
  };
  return async (p, signal) => {
    const c = p.claim;
    if (p.kind === "editor") return copyV1(c);
    if (p.kind === "rule") return ruleOnlyReview(c)!;
    return reviewWithModel(c, who(c), siblingsFor(c, claims).map((claim) => ({ claim, who: who(claim) })), signal, limits);
  };
}
