// Memória de checagens: decide se uma afirmação é nova ou repete uma checagem (ou uma afirmação de debate) e grava o resultado.
// A fila de posts só conhece `place`; o casamento (LLM) é dependência injetada daqui.
import type { Harm } from "@debate/shared";
import { createPgClaimLedger, type ClaimLedger } from "./claimLedger.ts";
import { decideMatch, type MatchDecision, type PoolItem } from "./match.ts";
import { Mutex } from "./mutex.ts";
import type { ExtractedClaim, PostRow } from "./types.ts";

export type PlaceResult = "created" | "matched" | "skip";

export interface ClaimMemory {
  /** Grava uma afirmação do post: cria a checagem em triagem, anexa a uma existente, ou `skip` (a citação já está no post). */
  place(post: PostRow, claim: ExtractedClaim): Promise<PlaceResult>;
}

export interface ClaimMemoryDeps {
  decide: (claim: string, pool: readonly PoolItem[]) => Promise<MatchDecision>;
  ledger: ClaimLedger;
}

export function createClaimMemory(o: Partial<ClaimMemoryDeps> = {}): ClaimMemory {
  const d: ClaimMemoryDeps = { decide: (claim, pool) => decideMatch(claim, pool), ledger: createPgClaimLedger(), ...o };
  // um de cada vez: dois posts com o mesmo fato no mesmo ciclo não podem criar duas checagens. O lock é de processo (o worker de
  // redes roda num processo só) e fica acima do ClaimLedger: pool, modelo e gravação nunca ficam dentro de uma transação.
  const lock = new Mutex();

  async function placeLocked(post: PostRow, c: ExtractedClaim): Promise<PlaceResult> {
    const pool = await d.ledger.loadPool(); // recarregado dentro do lock: enxerga o que outro post acabou de criar
    const occ = { post, quote: c.quote, matchScore: 1 };
    const meta = { checkworthiness: c.checkworthiness, harm: c.harm as Harm };
    const decision = await d.decide(c.claim, pool);
    if (decision.type === "fact_check") {
      const r = await d.ledger.attach(decision.id, { ...occ, matchScore: decision.score }, meta);
      if (r === "attached") return "matched";
      if (r === "exists") return "skip";
      // a checagem sumiu entre a candidatura e agora: trata como nova
    }
    const copy = decision.type === "debate_claim" ? await d.ledger.loadDebateCopy(decision.id) : null;
    const made = await d.ledger.create(
      { claim: c.claim, personId: post.person_id, topic: c.topic, ...meta, ...(copy && decision.type === "debate_claim" ? { fromDebate: { copy, matchScore: decision.score } } : {}) },
      occ,
    );
    if (!made.existing) return "created";
    // a afirmação de debate já estava ligada a outra checagem: o post entra nela
    const r = await d.ledger.attach(made.id, { ...occ, matchScore: decision.type === "debate_claim" ? decision.score : 1 }, meta);
    return r === "attached" ? "matched" : "skip";
  }

  return {
    async place(post, c) {
      if (await d.ledger.occurrenceExists(post.id, c.quote)) return "skip";
      return lock.run(() => placeLocked(post, c));
    },
  };
}
