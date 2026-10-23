// TurnSyncStore: o seam de escrita da sincronização v2 (sync.ts) para turnos (`turns`) e revisões (`claim_reviews`).
// Dois adapters, presos ao mesmo teste de contrato (syncStore.test.ts): o Postgres daqui (produção) e o em memória de
// syncStore.memory.ts (testes), que também sobe o rev a cada escrita.
// Regra de ouro (docs/analise-v2.md, 4.4): NUNCA DELETE. O feed do site é incremental por rev e não sabe apagar, e o gatilho
// bump_rev sobe o rev em todo INSERT e UPDATE, mesmo um que não muda nada. Por isso a interface não tem operação de apagar:
// o turno que deixou de existir vira 'obsolete'; a revisão desatualizada é sobrescrita por upsert.
import { Q, type StoredReview, type TurnRow } from "./run.ts";
import type { ReviewData } from "./review.ts";
import type { TurnEvaluation } from "./schemas.ts";
import type { DraftTurn } from "./turns.ts";

/** O que a rubrica devolve e vai para `turns` (a pergunta, a nota e as propostas). */
export type TurnEvalData = Pick<TurnEvaluation, "question" | "quality" | "proposals">;

export interface TurnSyncStore {
  /** Os turnos gravados do debate (inclusive 'obsolete'), sem ordem garantida. */
  listTurns(debateId: number): Promise<TurnRow[]>;
  /**
   * Upsert por (debate_id, start_ms): o turno novo com o mesmo início reaproveita a linha, inclusive a de um 'obsolete'.
   * `ev` nulo grava só a forma do turno (status 'error'): sem pergunta, sem nota, sem propostas.
   */
  upsertTurn(debateId: number, d: DraftTurn, ev: TurnEvalData | null, status: "done" | "error"): Promise<void>;
  /** O turno que deixou de existir vira 'obsolete' (o rev sobe e o feed avisa o site). Só mexe nos que ainda não são. */
  markObsolete(debateId: number, ids: readonly number[]): Promise<void>;
  /** As revisões gravadas do debate. */
  listReviews(debateId: number): Promise<StoredReview[]>;
  /** Upsert por claim_id: a revisão desatualizada é sobrescrita. */
  upsertReview(debateId: number, claimId: number, r: ReviewData): Promise<void>;
}

/** Adapter Postgres (o banco de DATABASE_URL, pelo pool de ../db.ts). */
export function createPgTurnSyncStore(): TurnSyncStore {
  return {
    async listTurns(debateId) {
      return (await Q<TurnRow>("SELECT id, person, start_ms, end_ms, segment_ids, status FROM turns WHERE debate_id = $1", [debateId])).rows;
    },

    async upsertTurn(debateId, d, ev, status) {
      await Q(
        `INSERT INTO turns (debate_id, person, segment_ids, start_ms, end_ms, question, quality, proposals, status)
         VALUES ($1, $2, $3::int[], $4, $5, $6, $7::jsonb, $8::jsonb, $9)
         ON CONFLICT (debate_id, start_ms) DO UPDATE SET person = EXCLUDED.person, segment_ids = EXCLUDED.segment_ids, end_ms = EXCLUDED.end_ms,
           question = EXCLUDED.question, quality = EXCLUDED.quality, proposals = EXCLUDED.proposals, status = EXCLUDED.status`,
        [debateId, d.person, d.segment_ids, d.start_ms, d.end_ms, ev?.question ?? null, ev ? JSON.stringify(ev.quality) : null, JSON.stringify(ev?.proposals ?? []), status],
      );
    },

    async markObsolete(debateId, ids) {
      if (!ids.length) return;
      await Q("UPDATE turns SET status = 'obsolete' WHERE debate_id = $1 AND id = ANY($2::int[]) AND status <> 'obsolete'", [debateId, [...ids]]);
    },

    async listReviews(debateId) {
      return (await Q<StoredReview>("SELECT claim_id, verdict, explanation, sources, confidence, parts, changed, reason FROM claim_reviews WHERE debate_id = $1", [debateId])).rows;
    },

    async upsertReview(debateId, claimId, r) {
      await Q(
        `INSERT INTO claim_reviews (claim_id, debate_id, verdict, explanation, sources, confidence, parts, changed, reason)
         VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7::jsonb, $8, $9)
         ON CONFLICT (claim_id) DO UPDATE SET verdict = EXCLUDED.verdict, explanation = EXCLUDED.explanation, sources = EXCLUDED.sources,
           confidence = EXCLUDED.confidence, parts = EXCLUDED.parts, changed = EXCLUDED.changed, reason = EXCLUDED.reason`,
        [claimId, debateId, r.verdict, r.explanation, JSON.stringify(r.sources), r.confidence, JSON.stringify(r.parts), r.changed, r.reason],
      );
    },
  };
}
