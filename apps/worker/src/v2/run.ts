// Análise v2: os planejadores puros que o script (scripts/analyze-v2.ts) e o LiveV2 (live.ts) usam em comum, via sync.ts:
// quais turnos avaliar, quais viraram órfãos, quais revisões fazer. Docs: docs/analise-v2.md, 1.5 e 4.4.
// Regra de ouro: NUNCA DELETE em turns nem em claim_reviews (o feed do site é por rev e não sabe apagar):
// turno que deixou de existir vira status 'obsolete'; revisão desatualizada é sobrescrita por upsert.
// A regra é interface: toda escrita nessas duas tabelas passa pelo TurnSyncStore (syncStore.ts), que não tem como apagar.

import type pg from "pg";
import { resolveSpeaker, type Candidate, type SpeakerMaps } from "@debate/shared";
import { personName } from "../analysis.ts";
import * as db from "../db.ts";
import { withRetry } from "../retry.ts";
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

/**
 * Consulta ao banco com retentativa, pelo pool único de db.ts (o proxy de produção aceita poucas sessões: sem conexões extras).
 * Para leituras, o resumo e o v2_published do script. Escritas em turns e claim_reviews passam pelo TurnSyncStore (syncStore.ts).
 */
export const Q = <R extends pg.QueryResultRow = any>(text: string, params: unknown[] = []) => withRetry(() => db.getPool().query<R>(text, params), { label: "analyze-v2" });

// ---------- leitura ----------

/** Tudo o que a avaliação de turnos precisa de um debate, lido de uma vez (sync.ts, loadRunCtx). */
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

// ---------- turnos ----------

export interface TurnRow {
  id: number;
  person: string;
  start_ms: number;
  end_ms: number;
  segment_ids: number[];
  status: string;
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

export function reviewState(claims: ReviewClaim[], rows: StoredReview[]): ReviewState {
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

/**
 * Função que produz a revisão de uma checagem (editor copia a v1; regra sem fonte; modelo com as afirmações irmãs).
 * Duplicatas NÃO passam por aqui. `who` resolve o falante da afirmação a partir de segmentos e mapas atuais.
 * `model` é a chamada ao modelo (padrão: a real; os testes injetam uma roteirizada).
 */
export function makeReviewer(
  ctx: Pick<RunCtx, "candidates" | "maps" | "segments">,
  claims: readonly ReviewClaim[],
  limits: { timeoutMs?: number; retries?: number } = {},
  model: typeof reviewWithModel = reviewWithModel,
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
    return model(c, who(c), siblingsFor(c, claims).map((claim) => ({ claim, who: who(claim) })), signal, limits);
  };
}
