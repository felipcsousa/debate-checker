// Memória de checagens: `place` contra o ClaimLedger em memória, com o casamento (o modelo) roteirizado. O contrato do ledger
// em si (e do SQL do Postgres) está em claimLedger.test.ts.
import { test } from "node:test";
import assert from "node:assert/strict";
import { setImmediate as tick } from "node:timers/promises";
import type { ClaimLedger } from "./claimLedger.ts";
import { createMemoryClaimLedger, type EventRow, type SeedFactCheck } from "./claimLedger.memory.ts";
import { createClaimMemory, type PlaceResult } from "./memory.ts";
import type { MatchDecision, PoolItem } from "./match.ts";
import { computePriority } from "./priority.ts";
import type { ExtractedClaim, PostRow } from "./types.ts";

const post = (o: Partial<PostRow> = {}): PostRow => ({
  id: 1,
  account_id: null,
  person_id: "fulano",
  platform: "bluesky",
  external_id: "ext-1",
  url: "https://exemplo.org/p/1",
  posted_at: new Date("2026-10-01T12:00:00.000Z"),
  text: "",
  transcript: null,
  media: [],
  metrics: {},
  archive_url: null,
  content_hash: null,
  edited_at: null,
  deleted_at: null,
  source: "collector",
  status: "extracting",
  error: null,
  attempts: 0,
  followers: null,
  ...o,
});

const claim = (o: Partial<ExtractedClaim> = {}): ExtractedClaim => ({ quote: "citação", claim: "a inflação passou de 10 por cento", topic: "economia", checkworthiness: 7, harm: "alto", ...o });
const kinds = (events: EventRow[]) => events.map((e) => e.kind);
const near = (actual: number, expected: number) => assert.ok(Math.abs(actual - expected) < 0.01, `esperava ${expected}, veio ${actual}`);

type Decide = (claim: string, pool: readonly PoolItem[]) => MatchDecision | Promise<MatchDecision>;

function setup(decide: Decide = () => ({ type: "new" })) {
  const ledger = createMemoryClaimLedger();
  const calls = { pool: 0, decide: 0 };
  const counting: ClaimLedger = {
    ...ledger,
    async loadPool() {
      calls.pool++;
      return ledger.loadPool();
    },
  };
  const memory = createClaimMemory({
    ledger: counting,
    decide: async (c, pool) => {
      calls.decide++;
      return decide(c, pool);
    },
  });
  return { ledger, memory, calls };
}

const fcSeed = (o: Partial<SeedFactCheck> = {}): SeedFactCheck => ({ claim: "a inflação passou de 10 por cento", ...o });

test("place: citação já gravada no post é skip, sem ler o conjunto nem chamar o modelo", async () => {
  const { ledger, memory, calls } = setup();
  const p = post();
  ledger.seedFactCheck(fcSeed({ occurrences: [{ post: p, quote: "citação" }] }));
  assert.equal(await memory.place(p, claim()), "skip");
  assert.deepEqual(calls, { pool: 0, decide: 0 });
  assert.equal(ledger.factChecks().length, 1);
});

test("place: sem casamento cria a checagem em triagem, com a prioridade pelo alcance do post", async () => {
  const { ledger, memory, calls } = setup();
  const big = post({ id: 1, metrics: { views: 3_000_000 } });
  const small = post({ id: 2, external_id: "ext-2", url: "https://exemplo.org/p/2", metrics: {}, followers: 200 });
  assert.equal(await memory.place(big, claim({ claim: "primeiro fato", quote: "q1" })), "created");
  assert.equal(await memory.place(small, claim({ claim: "segundo fato", quote: "q2" })), "created");
  assert.equal(calls.pool, 2);
  const [a, b] = ledger.factChecks();
  assert.equal(a!.status, "triage");
  assert.equal(a!.ai_status, "pending");
  assert.equal(a!.person_id, "fulano");
  assert.equal(a!.topic, "economia");
  near(a!.priority, computePriority(7, "alto", 3_000_000));
  near(b!.priority, computePriority(7, "alto", 200)); // sem visualizações, os seguidores da conta
  assert.ok(a!.priority > b!.priority);
  assert.deepEqual(kinds(ledger.events(a!.id)), ["created"]);
  assert.deepEqual(ledger.occurrences(a!.id).map((o) => [o.post_id, o.quote, o.match_score]), [[1, "q1", 1]]);
});

test("place: casou com checagem em triagem, sobe checabilidade e dano ao máximo e recalcula a prioridade", async () => {
  const { ledger, memory } = setup((_c, pool) => ({ type: "fact_check", id: pool[0]!.id, score: 0.8 }));
  const id = ledger.seedFactCheck(fcSeed({ checkworthiness: 5, harm: "baixo", priority: computePriority(5, "baixo", 0) }));
  assert.equal(await memory.place(post({ metrics: { views: 1_000_000 } }), claim({ checkworthiness: 8, harm: "alto" })), "matched");
  const fc = ledger.factCheck(id)!;
  assert.equal(fc.checkworthiness, 8);
  assert.equal(fc.harm, "alto");
  near(fc.priority, computePriority(8, "alto", 1_000_000));
  assert.deepEqual(kinds(ledger.events(id)), ["matched"]);
  const [occ] = ledger.occurrences(id);
  assert.equal(occ!.post_id, 1);
  assert.equal(occ!.match_score, 0.8); // o score do casamento, não 1
});

test("place: casou com checagem em triagem sem nada a subir, a checagem fica como está", async () => {
  const { ledger, memory } = setup((_c, pool) => ({ type: "fact_check", id: pool[0]!.id, score: 0.8 }));
  const p0 = post({ id: 9, metrics: { views: 1_000_000 } });
  const id = ledger.seedFactCheck(fcSeed({ checkworthiness: 8, harm: "alto", priority: computePriority(8, "alto", 1_000_000), occurrences: [{ post: p0, quote: "antiga" }] }));
  const before = ledger.factCheck(id);
  assert.equal(await memory.place(post({ metrics: { views: 10 } }), claim({ checkworthiness: 2, harm: "baixo" })), "matched");
  assert.deepEqual(ledger.factCheck(id), before);
  assert.equal(ledger.occurrences(id).length, 2);
});

test("place: casou com checagem em checking, review ou published, fact_checks não é tocado", async () => {
  for (const status of ["checking", "review", "published"]) {
    const { ledger, memory } = setup((_c, pool) => ({ type: "fact_check", id: pool[0]!.id, score: 0.7 }));
    const id = ledger.seedFactCheck(fcSeed({ status, checkworthiness: 3, harm: "baixo", priority: 12, assignee: "ana", reviewer: "bia" }));
    const before = ledger.factCheck(id);
    assert.equal(await memory.place(post({ metrics: { views: 9_000_000 } }), claim({ checkworthiness: 10, harm: "alto" })), "matched", status);
    assert.deepEqual(ledger.factCheck(id), before, status);
    assert.deepEqual(kinds(ledger.events(id)), ["matched"], status);
    assert.equal(ledger.occurrences(id).length, 1, status);
  }
});

test("place: casou com checagem descartada, reabre na triagem (reopened e matched)", async () => {
  const { ledger, memory } = setup((_c, pool) => ({ type: "fact_check", id: pool[0]!.id, score: 0.9 }));
  const id = ledger.seedFactCheck(fcSeed({ status: "discarded", checkworthiness: 4, harm: "medio", assignee: "ana", reviewer: "bia", discardReason: "piada" }));
  assert.equal(await memory.place(post(), claim({ checkworthiness: 6, harm: "medio" })), "matched");
  const fc = ledger.factCheck(id)!;
  assert.equal(fc.status, "triage");
  assert.deepEqual([fc.assignee, fc.reviewer, fc.discard_reason], [null, null, null]);
  assert.equal(fc.checkworthiness, 6);
  assert.deepEqual(kinds(ledger.events(id)), ["reopened", "matched"]);
});

test("place: a checagem sumiu entre a candidatura e a gravação, trata como nova", async () => {
  const { ledger, memory } = setup(() => ({ type: "fact_check", id: 999, score: 0.9 }));
  assert.equal(await memory.place(post(), claim()), "created");
  const [fc] = ledger.factChecks();
  assert.equal(fc!.claim, "a inflação passou de 10 por cento");
  assert.equal(ledger.occurrences(fc!.id)[0]!.match_score, 1);
});

test("place: a citação entrou no post por outro caminho durante a decisão, é skip e nada é gravado", async () => {
  const { ledger, memory } = setup(async (_c, pool) => {
    // outro processo gravou a mesma citação depois da checagem de entrada
    await ledger.attach(pool[0]!.id, { post: post(), quote: "citação", matchScore: 0.5 }, { checkworthiness: 1, harm: "baixo" });
    return { type: "fact_check", id: pool[0]!.id, score: 0.8 };
  });
  const id = ledger.seedFactCheck(fcSeed());
  assert.equal(await memory.place(post(), claim()), "skip");
  assert.equal(ledger.occurrences(id).length, 1);
  assert.equal(ledger.factChecks().length, 1);
});

test("place: casou só com afirmação de debate, cria a checagem com os campos ai_* copiados", async () => {
  const { ledger, memory } = setup((_c, pool) => ({ type: "debate_claim", id: pool.find((p) => p.kind === "debate_claim")!.id, score: 0.85 }));
  const claimId = ledger.seedDebateClaim({
    claim: "o desemprego caiu para 6 por cento",
    copy: { quote: "o desemprego caiu para seis por cento", personId: "fulano", verdict: "falso", explanation: "Dado desatualizado.", sources: [{ title: "IBGE", url: "https://ibge.gov.br" }], confidence: 0.8, parts: [{ fact: "6%", verdict: "falso" }] },
  });
  assert.equal(await memory.place(post(), claim({ claim: "o desemprego caiu para 6 por cento" })), "created");
  const [fc] = ledger.factChecks();
  assert.equal(fc!.ai_status, "done");
  assert.equal(fc!.ai_verdict, "falso");
  assert.equal(fc!.ai_explanation, "Dado desatualizado.");
  assert.deepEqual(fc!.ai_sources, [{ title: "IBGE", url: "https://ibge.gov.br" }]);
  assert.equal(fc!.ai_confidence, 0.8);
  assert.deepEqual(fc!.ai_parts, [{ fact: "6%", verdict: "falso" }]);
  assert.deepEqual(kinds(ledger.events(fc!.id)), ["created", "ai_checked"]);
  assert.deepEqual(ledger.occurrences(fc!.id).map((o) => [o.post_id, o.debate_claim_id, o.match_score]), [[null, claimId, 1], [1, null, 0.85]]);
});

test("place: a afirmação de debate já virou checagem em outro processo, o post entra nessa e devolve matched", async () => {
  let owner = 0;
  const { ledger, memory } = setup(async (_c, pool) => {
    const item = pool.find((p) => p.kind === "debate_claim")!;
    // outro processo foi mais rápido: cria a checagem da afirmação de debate com outro post
    const copy = (await ledger.loadDebateCopy(item.id))!;
    owner = (await ledger.create({ claim: item.text, personId: "fulano", topic: null, checkworthiness: 5, harm: "medio", fromDebate: { copy, matchScore: 1 } }, { post: post({ id: 7 }), quote: "do outro", matchScore: 1 })).id;
    return { type: "debate_claim", id: item.id, score: 0.9 };
  });
  ledger.seedDebateClaim({ claim: "o desemprego caiu", copy: { quote: "q", personId: "fulano", verdict: "falso", explanation: "e", sources: [], confidence: null, parts: [] } });
  assert.equal(await memory.place(post(), claim({ claim: "o desemprego caiu" })), "matched");
  assert.equal(ledger.factChecks().length, 1); // nenhuma checagem a mais
  const occ = ledger.occurrences(owner);
  assert.deepEqual(occ.map((o) => o.post_id), [null, 7, 1]);
  assert.equal(occ.at(-1)!.match_score, 0.9);
  assert.deepEqual(kinds(ledger.events(owner)), ["created", "ai_checked", "matched"]);
});

test("place: dois posts com o mesmo fato ao mesmo tempo criam uma checagem só", async () => {
  // o casamento acha no conjunto uma checagem de mesmo texto, depois de ceder a vez (como a chamada ao modelo cede)
  const { ledger, memory, calls } = setup(async (c, pool) => {
    await tick();
    const hit = pool.find((p) => p.text === c);
    return hit ? { type: hit.kind, id: hit.id, score: 0.9 } : { type: "new" };
  });
  const results = await Promise.all([
    memory.place(post({ id: 1 }), claim({ quote: "q1" })),
    memory.place(post({ id: 2, external_id: "ext-2" }), claim({ quote: "q2" })),
    memory.place(post({ id: 3, external_id: "ext-3" }), claim({ quote: "q3" })),
  ]);
  assert.deepEqual([...results].sort(), ["created", "matched", "matched"] satisfies PlaceResult[]);
  assert.equal(ledger.factChecks().length, 1);
  assert.equal(ledger.occurrences(1).length, 3);
  assert.equal(calls.pool, 3); // o conjunto é recarregado dentro do lock
});

test("place: se o casamento falha, o lock é liberado e o próximo post segue", async () => {
  let boom = true;
  const { ledger, memory } = setup(() => {
    if (boom) {
      boom = false;
      throw new Error("modelo fora do ar");
    }
    return { type: "new" };
  });
  const [first, second] = await Promise.allSettled([memory.place(post({ id: 1 }), claim({ quote: "q1" })), memory.place(post({ id: 2, external_id: "ext-2" }), claim({ quote: "q2", claim: "outro fato" }))]);
  assert.equal(first.status, "rejected");
  assert.equal(second.status, "fulfilled");
  assert.equal(ledger.factChecks().length, 1);
  assert.equal(await memory.place(post({ id: 3, external_id: "ext-3" }), claim({ quote: "q3", claim: "terceiro fato" })), "created");
});
