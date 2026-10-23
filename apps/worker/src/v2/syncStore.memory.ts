// Adapter em memória do TurnSyncStore, só para testes. Segue o mesmo contrato do Postgres (syncStore.test.ts), inclusive o rev:
// um contador que sobe em todo insert e todo update, mesmo um update que não muda nada (como o gatilho bump_rev).
import type { ReviewData } from "./review.ts";
import type { StoredReview, TurnRow } from "./run.ts";
import type { TurnEvalData, TurnSyncStore } from "./syncStore.ts";

/** A linha de `turns` por inteiro, como o feed a vê. */
export interface MemoryTurn extends TurnRow {
  debate_id: number;
  question: string | null;
  quality: TurnEvalData["quality"] | null;
  proposals: TurnEvalData["proposals"];
  rev: number;
}

/** A linha de `claim_reviews` por inteiro. */
export interface MemoryReview extends StoredReview {
  debate_id: number;
  rev: number;
}

export interface MemoryTurnSyncStore extends TurnSyncStore {
  /** O último rev dado (0 = nenhuma escrita ainda). */
  rev(): number;
  /** A linha do turno como está agora (cópia), ou undefined. */
  turn(debateId: number, startMs: number): MemoryTurn | undefined;
  /** A linha da revisão como está agora (cópia), ou undefined. */
  review(claimId: number): MemoryReview | undefined;
}

// o que vai para jsonb volta como JSON: sem undefined, sem referências compartilhadas
const json = <T>(v: T): T => JSON.parse(JSON.stringify(v));

export function createMemoryTurnSyncStore(): MemoryTurnSyncStore {
  const turns = new Map<string, MemoryTurn>(); // chave (debate_id, start_ms)
  const reviews = new Map<number, MemoryReview>(); // chave claim_id
  let rev = 0;
  let nextId = 1;
  const keyOf = (debateId: number, startMs: number) => `${debateId}:${startMs}`;

  return {
    rev: () => rev,
    turn: (debateId, startMs) => {
      const t = turns.get(keyOf(debateId, startMs));
      return t && json(t);
    },
    review: (claimId) => {
      const r = reviews.get(claimId);
      return r && json(r);
    },

    async listTurns(debateId) {
      return [...turns.values()].filter((t) => t.debate_id === debateId).map((t) => ({ id: t.id, person: t.person, start_ms: t.start_ms, end_ms: t.end_ms, segment_ids: [...t.segment_ids], status: t.status }));
    },

    async upsertTurn(debateId, d, ev, status) {
      const key = keyOf(debateId, d.start_ms);
      const prev = turns.get(key);
      turns.set(key, {
        id: prev?.id ?? nextId++, // o conflito reaproveita a linha
        debate_id: debateId,
        person: d.person,
        start_ms: d.start_ms,
        end_ms: d.end_ms,
        segment_ids: [...d.segment_ids],
        question: ev?.question ?? null,
        quality: ev ? json(ev.quality) : null,
        proposals: json(ev?.proposals ?? []),
        status,
        rev: ++rev,
      });
    },

    async markObsolete(debateId, ids) {
      for (const t of turns.values()) {
        if (t.debate_id !== debateId || !ids.includes(t.id) || t.status === "obsolete") continue; // como no WHERE: só os que mudam
        t.status = "obsolete";
        t.rev = ++rev;
      }
    },

    async listReviews(debateId) {
      return [...reviews.values()]
        .filter((r) => r.debate_id === debateId)
        .map(({ debate_id, rev: _rev, ...r }) => json(r));
    },

    async upsertReview(debateId, claimId, r: ReviewData) {
      reviews.set(claimId, {
        claim_id: claimId,
        debate_id: debateId,
        verdict: r.verdict,
        explanation: r.explanation,
        sources: json(r.sources),
        confidence: r.confidence,
        parts: json(r.parts),
        changed: r.changed,
        reason: r.reason,
        rev: ++rev,
      });
    },
  };
}
