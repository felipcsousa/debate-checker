// SyncInputs: o que a sincronização v2 (sync.ts) lê de um debate além de turns e claim_reviews (essas são do TurnSyncStore):
// as falas, os mapas de falante, as marcas de pergunta do editor, a configuração da v2 e as checagens da v1. Só leitura.
// O adapter Postgres é um embrulho das consultas que já existiam (db.ts não muda); os testes montam o seu em memória.
import type { SpeakerMaps } from "@debate/shared";
import * as db from "../db.ts";
import type { ReviewClaim } from "./review.ts";
import { Q } from "./run.ts";
import type { TurnSegment } from "./turns.ts";

export interface SyncInputs {
  /** O debate (candidatos, título); null se não existe. */
  debate(debateId: number): Promise<db.DebateRow | null>;
  /** debates.v2_live e format_hint; null se o debate não existe. */
  v2Config(debateId: number): Promise<db.V2Config | null>;
  /** Todas as falas do debate, em ordem de start_ms e id. */
  segments(debateId: number): Promise<TurnSegment[]>;
  speakerMaps(debateId: number): Promise<SpeakerMaps>;
  /** Marcas "pergunta atual" do editor, em ordem de at_ms. */
  questionMarks(debateId: number): Promise<db.QuestionMarkRow[]>;
  /** As checagens da v1, em ordem de start_ms e id. */
  claims(debateId: number): Promise<ReviewClaim[]>;
}

/** Adapter Postgres. Consultas em sequência, uma por vez: o pool é pequeno. */
export function createPgSyncInputs(): SyncInputs {
  return {
    debate: (debateId) => db.getDebate(debateId),
    v2Config: (debateId) => db.getV2Config(debateId),
    async segments(debateId) {
      return (await Q<TurnSegment>("SELECT id, speaker_label, speaker_override, speaker_ai, speaker_ai_reason, start_ms, end_ms, text FROM segments WHERE debate_id = $1 ORDER BY start_ms, id", [debateId])).rows;
    },
    speakerMaps: (debateId) => db.getSpeakerMaps(debateId),
    questionMarks: (debateId) => db.listQuestionMarks(debateId),
    async claims(debateId) {
      return (
        await Q<ReviewClaim>(
          `SELECT id, segment_id, start_ms, claim, quote, duplicate_of, status, verdict, explanation, sources, confidence, edited_by_editor
             FROM claims WHERE debate_id = $1 ORDER BY start_ms, id`,
          [debateId],
        )
      ).rows;
    },
  };
}
