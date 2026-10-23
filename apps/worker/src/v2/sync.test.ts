// Cenários da passada da v2 (sync.ts) com o store em memória, as leituras em memória e o modelo roteirizado: sem banco e sem rede.
import { test } from "node:test";
import assert from "node:assert/strict";
import type { SpeakerMaps } from "@debate/shared";
import type { DebateRow } from "../db.ts";
import { CANDS, MAPS, seg, words } from "./fixtures.ts";
import { createReviewRetry, createTurnRetry, livePolicy } from "./live.ts";
import type { ReviewClaim, ReviewData } from "./review.ts";
import { finalizeEvaluation } from "./rubric.ts";
import { turnSchema } from "./schemas.ts";
import { batchPolicy, createBatchQueue, immediateRetry, syncPass, type SyncDeps, type SyncHooks, type SyncPolicy } from "./sync.ts";
import type { SyncInputs } from "./syncInputs.ts";
import { createMemoryTurnSyncStore } from "./syncStore.memory.ts";
import type { DraftTurn, TurnSegment } from "./turns.ts";

const DEBATE = { id: 1, slug: "d", title: "Debate", candidates: CANDS } as unknown as DebateRow;

/** Leituras em memória: o teste muda `segs` e `claims` entre as passadas. */
function memoryInputs(o: { segs?: TurnSegment[]; claims?: ReviewClaim[]; maps?: SpeakerMaps } = {}) {
  const state = { segs: o.segs ?? [], claims: o.claims ?? [], maps: o.maps ?? MAPS };
  const inputs: SyncInputs = {
    debate: async () => DEBATE,
    v2Config: async () => ({ v2_live: true, format_hint: null }),
    segments: async () => state.segs.map((s) => ({ ...s })),
    speakerMaps: async () => state.maps,
    questionMarks: async () => [],
    claims: async () => state.claims.map((c) => ({ ...c })),
  };
  return { state, inputs };
}

const quality = (evasion: number) =>
  finalizeEvaluation(turnSchema.parse({ question: "Por quê?", question_source: "adversario", question_from: "Flávio", question_parts: ["x"], parts_answered: 1, answer_quote: "não", evasion, clarity: 5, substance: 5, summary: "ok" }), "lula", CANDS, null);

/** O modelo roteirizado: `fail(start_ms)` decide se a chamada lança; guarda cada chamada. */
function scriptedDeps(o: { failTurn?: (d: DraftTurn) => boolean; failReview?: (c: ReviewClaim) => boolean; reviewOf?: (c: ReviewClaim) => ReviewData } = {}) {
  const turnCalls: DraftTurn[] = [];
  const reviewCalls: number[] = [];
  const deps: SyncDeps = {
    evaluateTurn: async (turn) => {
      turnCalls.push(turn);
      if (o.failTurn?.(turn)) throw new Error("o modelo falhou");
      return quality(4);
    },
    review: async (c) => {
      reviewCalls.push(c.id);
      if (o.failReview?.(c)) throw new Error("a revisão falhou");
      return o.reviewOf?.(c) ?? { verdict: "falso", explanation: "revisado", sources: [{ title: "Fonte", url: "https://exemplo.org" }], confidence: 0.8, parts: [], changed: c.verdict !== "falso", reason: c.verdict !== "falso" ? "mudou" : null };
    },
  };
  return { deps, turnCalls, reviewCalls };
}

/** A política ao vivo com tentativas novas (as do módulo são compartilhadas) e fila que espera, para o teste poder conferir. */
const live = (final = false, over: Partial<SyncPolicy> = {}) =>
  livePolicy(createBatchQueue(), final, { retry: { turn: createTurnRetry(), review: createReviewRetry() }, allowModelReviews: () => true, ...over });

const claim = (id: number, o: Partial<ReviewClaim> = {}): ReviewClaim => ({
  id,
  segment_id: 1,
  start_ms: id * 1000,
  claim: `afirmação ${id}`,
  quote: `trecho ${id}`,
  duplicate_of: null,
  status: "done",
  verdict: "impreciso",
  explanation: "explicação da v1",
  sources: [],
  confidence: 0.6,
  edited_by_editor: false,
  ...o,
});

const statuses = async (store: ReturnType<typeof createMemoryTurnSyncStore>) => Object.fromEntries((await store.listTurns(1)).map((t) => [t.start_ms, t.status]));

// Lula 0–30, Flávio 31–60, Lula 61–90: os dois primeiros turnos estão fechados (o de Lula às 61 s está aberto)
const threeSegs = () => [seg("lula", 0, 30, words(30), 1), seg("flavio", 31, 60, words(30), 2), seg("lula", 61, 90, words(30), 3)];

test("syncPass ao vivo: só os turnos fechados são avaliados; com final, o turno aberto fecha", async () => {
  const { inputs } = memoryInputs({ segs: threeSegs() });
  const store = createMemoryTurnSyncStore();
  const { deps, turnCalls } = scriptedDeps();
  await syncPass(DEBATE, live(), { store, inputs, deps });
  assert.deepEqual(turnCalls.map((d) => d.start_ms), [0, 31_000]);
  assert.deepEqual(await statuses(store), { 0: "done", 31_000: "done" });

  await syncPass(DEBATE, live(), { store, inputs, deps }); // nada novo: tudo 'done'
  assert.equal(turnCalls.length, 2);

  await syncPass(DEBATE, live(true), { store, inputs, deps });
  assert.deepEqual(turnCalls.map((d) => d.start_ms), [0, 31_000, 61_000]);
  assert.deepEqual(await statuses(store), { 0: "done", 31_000: "done", 61_000: "done" });
});

test("syncPass: o agrupamento mudou — o turno que sumiu vira obsolete e o novo com o mesmo start_ms reaproveita a linha", async () => {
  const m = memoryInputs({ segs: threeSegs() });
  const store = createMemoryTurnSyncStore();
  const { deps, turnCalls } = scriptedDeps();
  await syncPass(DEBATE, live(), { store, inputs: m.inputs, deps });
  const first = store.turn(1, 0)!;
  assert.equal(first.person, "lula");
  const revBefore = store.rev();

  // o editor corrige a fala 1 para Flávio: ela e a 2 viram um turno só, que começa em 0 (como o de Lula)
  m.state.segs = m.state.segs.map((s) => (s.id === 1 ? { ...s, speaker_override: "flavio" } : s));
  turnCalls.length = 0;
  await syncPass(DEBATE, live(), { store, inputs: m.inputs, deps });

  const reused = store.turn(1, 0)!;
  assert.equal(reused.id, first.id);
  assert.deepEqual([reused.person, reused.segment_ids, reused.status], ["flavio", [1, 2], "done"]);
  assert.equal(store.turn(1, 31_000)!.status, "obsolete");
  assert.deepEqual(turnCalls.map((d) => d.start_ms), [0]); // o obsolete não é reavaliado
  assert.equal((await store.listTurns(1)).length, 2); // nada foi apagado
  assert.ok(store.rev() > revBefore);
});

test("syncPass ao vivo: o órfão depois do último turno fechado espera; no final, todos viram obsolete", async () => {
  const m = memoryInputs({ segs: threeSegs() });
  const store = createMemoryTurnSyncStore();
  const { deps } = scriptedDeps();
  await syncPass(DEBATE, live(true), { store, inputs: m.inputs, deps });
  // a fala 3 some do agrupamento (ex.: apagada): o turno de 61 s fica órfão, depois do último fechado (Flávio, 31–60)
  m.state.segs = m.state.segs.filter((s) => s.id !== 3);
  await syncPass(DEBATE, live(), { store, inputs: m.inputs, deps });
  assert.equal(store.turn(1, 61_000)!.status, "done");
  await syncPass(DEBATE, live(true), { store, inputs: m.inputs, deps });
  assert.equal(store.turn(1, 61_000)!.status, "obsolete");
});

test("syncPass ao vivo: falha esgotada nunca troca uma nota 'done' por 'error'", async () => {
  const m = memoryInputs({ segs: threeSegs() });
  const store = createMemoryTurnSyncStore();
  await store.upsertTurn(1, { person: "lula", segment_ids: [1], start_ms: 0, end_ms: 20_000 }, { question: null, quality: quality(2).quality, proposals: [] }, "done"); // formato antigo
  const { deps } = scriptedDeps({ failTurn: () => true });
  const failures: { kept: boolean; exhausted: boolean }[] = [];
  const hooks: SyncHooks = { turnFailed: (_d, _e, f) => failures.push({ kept: f.kept, exhausted: f.exhausted }) };
  const exhaust = { shouldAttempt: () => true, onFail: () => ({ exhausted: true, fails: 3, max: 3 }), onSuccess: () => undefined };
  await syncPass(DEBATE, live(false, { retry: { turn: exhaust, review: createReviewRetry() } }), { store, inputs: m.inputs, deps, hooks });
  assert.equal(store.turn(1, 0)!.status, "done");
  assert.equal(store.turn(1, 0)!.end_ms, 20_000); // a nota antiga ficou como estava
  assert.equal((store.turn(1, 0)!.quality as { evasion: number }).evasion, 2);
  assert.equal(store.turn(1, 31_000)!.status, "error"); // sem nota anterior, o turno esgotado vira 'error'
  assert.deepEqual(failures, [{ kept: true, exhausted: true }, { kept: false, exhausted: true }]);
});

test("syncPass ao vivo: a 1ª falha não grava nada e o backoff segura a nova tentativa; o lote grava 'error' na hora", async () => {
  const segs = [seg("lula", 0, 30, words(30), 1), seg("flavio", 31, 60, words(30), 2)];
  const { deps, turnCalls } = scriptedDeps({ failTurn: () => true });

  const liveStore = createMemoryTurnSyncStore();
  const policy = live();
  const fails: number[] = [];
  const hooks: SyncHooks = { turnFailed: (_d, _e, f) => fails.push(f.fails) };
  await syncPass(DEBATE, policy, { store: liveStore, inputs: memoryInputs({ segs }).inputs, deps, hooks });
  assert.deepEqual(await liveStore.listTurns(1), []);
  assert.equal(liveStore.rev(), 0);
  await syncPass(DEBATE, policy, { store: liveStore, inputs: memoryInputs({ segs }).inputs, deps, hooks }); // as mesmas tentativas: ainda no backoff
  assert.equal(turnCalls.length, 1);
  assert.deepEqual(fails, [1]);

  turnCalls.length = 0;
  const batchStore = createMemoryTurnSyncStore();
  const res = await syncPass(DEBATE, batchPolicy(), { store: batchStore, inputs: memoryInputs({ segs }).inputs, deps });
  assert.deepEqual(await statuses(batchStore), { 0: "error", 31_000: "error" });
  assert.deepEqual([res.turns.ok, res.turns.failed], [0, 2]);
  // o lote tenta de novo o 'error' na execução seguinte (retryErrors)
  await syncPass(DEBATE, batchPolicy(), { store: batchStore, inputs: memoryInputs({ segs }).inputs, deps });
  assert.equal(turnCalls.length, 4);
});

test("syncPass lote: um turno já 'done' e igual ao agrupamento não perde a nota (--force com falha)", async () => {
  const segs = [seg("lula", 0, 30, words(30), 1), seg("flavio", 31, 60, words(30), 2)];
  const store = createMemoryTurnSyncStore();
  const ok = scriptedDeps();
  await syncPass(DEBATE, batchPolicy(), { store, inputs: memoryInputs({ segs }).inputs, deps: ok.deps });
  const rev = store.rev();
  const bad = scriptedDeps({ failTurn: () => true });
  await syncPass(DEBATE, batchPolicy({ force: true }), { store, inputs: memoryInputs({ segs }).inputs, deps: bad.deps });
  assert.deepEqual(await statuses(store), { 0: "done", 31_000: "done" });
  assert.equal(store.rev(), rev);
});

test("syncPass: beforeSave falso descarta o resultado e não grava nada", async () => {
  const m = memoryInputs({ segs: threeSegs() });
  const store = createMemoryTurnSyncStore();
  const { deps, turnCalls } = scriptedDeps();
  const discarded: number[] = [];
  const retry = createTurnRetry();
  const res = await syncPass(DEBATE, live(false, { beforeSave: async () => false, retry: { turn: retry, review: createReviewRetry() } }), { store, inputs: m.inputs, deps, hooks: { turnDiscarded: (d) => discarded.push(d.start_ms) } });
  assert.equal(turnCalls.length, 2); // o modelo foi chamado
  assert.deepEqual(await store.listTurns(1), []);
  assert.equal(store.rev(), 0);
  assert.deepEqual(discarded, [0, 31_000]);
  assert.deepEqual([res.turns.ok, res.turns.discarded], [0, 2]);
});

test("syncPass ao vivo: beforeSave padrão descarta o resultado se o turno deixou de existir durante a chamada", async () => {
  const m = memoryInputs({ segs: threeSegs() });
  const store = createMemoryTurnSyncStore();
  const { deps } = scriptedDeps();
  // enquanto o modelo trabalha no turno das 31 s, a fala 2 passa a ser de Lula: o turno do Flávio some
  const racing: SyncDeps = {
    ...deps,
    evaluateTurn: async (turn, ...rest) => {
      const ev = await deps.evaluateTurn(turn, ...rest);
      if (turn.start_ms === 31_000) m.state.segs = m.state.segs.map((s) => (s.id === 2 ? { ...s, speaker_override: "lula" } : s));
      return ev;
    },
  };
  await syncPass(DEBATE, live(), { store, inputs: m.inputs, deps: racing });
  assert.equal(store.turn(1, 0)!.status, "done");
  assert.equal(store.turn(1, 31_000), undefined);
});

test("syncPass: duplicata espera a revisão da raiz (ao vivo: a volta seguinte; lote: na mesma passada, depois da raiz)", async () => {
  const claims = [claim(1), claim(2, { duplicate_of: 1 })];
  const { deps, reviewCalls } = scriptedDeps();

  // ao vivo: a raiz é revisada nesta volta, mas a duplicata copia a revisão da raiz que já estava gravada no início dela
  const liveStore = createMemoryTurnSyncStore();
  const m = memoryInputs({ claims });
  const savedDups: number[] = [];
  const hooks: SyncHooks = { duplicateSaved: (p) => savedDups.push(p.claim.id) };
  const policy = live();
  await syncPass(DEBATE, policy, { store: liveStore, inputs: m.inputs, deps, hooks });
  assert.deepEqual((await liveStore.listReviews(1)).map((r) => r.claim_id), [1]);
  await syncPass(DEBATE, policy, { store: liveStore, inputs: m.inputs, deps, hooks });
  assert.deepEqual((await liveStore.listReviews(1)).map((r) => r.claim_id).sort(), [1, 2]);
  assert.deepEqual(savedDups, [2]);
  assert.deepEqual(reviewCalls, [1]); // o modelo só foi chamado para a raiz
  assert.equal(liveStore.review(2)!.verdict, "falso");

  // lote: na mesma passada
  const batchStore = createMemoryTurnSyncStore();
  const res = await syncPass(DEBATE, batchPolicy(), { store: batchStore, inputs: m.inputs, deps });
  assert.deepEqual((await batchStore.listReviews(1)).map((r) => r.claim_id).sort(), [1, 2]);
  assert.deepEqual([res.reviews.ok, res.reviews.failed], [2, 0]);
});

test("syncPass lote: duplicata de uma raiz que falhou fica sem revisão e conta como erro; fora do --limit só fica pendente", async () => {
  const claims = [claim(1), claim(2, { duplicate_of: 1 }), claim(3)];
  const pending: { id: number; limited: boolean }[] = [];
  const hooks: SyncHooks = { duplicatePending: (p, _root, limited) => pending.push({ id: p.claim.id, limited }) };

  const failing = scriptedDeps({ failReview: (c) => c.id === 1 });
  const store = createMemoryTurnSyncStore();
  const res = await syncPass(DEBATE, batchPolicy(), { store, inputs: memoryInputs({ claims }).inputs, deps: failing.deps, hooks });
  assert.deepEqual((await store.listReviews(1)).map((r) => r.claim_id), [3]);
  assert.deepEqual(res.reviews, { ok: 1, failed: 2 }); // a revisão da raiz e a duplicata pendente
  assert.deepEqual(pending, [{ id: 2, limited: false }]);

  pending.length = 0;
  const ok = scriptedDeps();
  const limitedStore = createMemoryTurnSyncStore();
  const r2 = await syncPass(DEBATE, batchPolicy({ limit: 1 }), { store: limitedStore, inputs: memoryInputs({ claims }).inputs, deps: ok.deps, hooks });
  assert.deepEqual((await limitedStore.listReviews(1)).map((r) => r.claim_id), [1, 2]); // a raiz (1º do limite) e a duplicata dela
  assert.equal(r2.reviews.failed, 0);
  assert.deepEqual(pending, []);
});

test("syncPass ao vivo: revisão igual à gravada não é regravada (sameReview): o rev não sobe à toa", async () => {
  const claims = [claim(1), claim(2, { duplicate_of: 1 })];
  const store = createMemoryTurnSyncStore();
  const m = memoryInputs({ claims });
  const { deps } = scriptedDeps();
  const policy = live();
  await syncPass(DEBATE, policy, { store, inputs: m.inputs, deps });
  await syncPass(DEBATE, policy, { store, inputs: m.inputs, deps }); // grava a duplicata
  const rev = store.rev();
  await syncPass(DEBATE, policy, { store, inputs: m.inputs, deps });
  await syncPass(DEBATE, policy, { store, inputs: m.inputs, deps });
  assert.equal(store.rev(), rev);

  // o lote sempre regrava a duplicata (copiar custa nada): é a diferença que a política guarda
  await syncPass(DEBATE, batchPolicy(), { store, inputs: m.inputs, deps });
  assert.ok(store.rev() > rev);
});

test("syncPass ao vivo: editor e regra sem fonte gravam na hora, sem chamar o modelo; revisão por modelo sem MODEL_FACTCHECK fica de fora", async () => {
  const claims = [claim(1, { edited_by_editor: true }), claim(2, { verdict: "falso", sources: [] }), claim(3)];
  const store = createMemoryTurnSyncStore();
  const { deps, reviewCalls } = scriptedDeps();
  let skipped = 0;
  await syncPass(DEBATE, live(false, { allowModelReviews: () => false }), { store, inputs: memoryInputs({ claims }).inputs, deps, hooks: { modelReviewsSkipped: () => skipped++ } });
  assert.deepEqual((await store.listReviews(1)).map((r) => [r.claim_id, r.verdict]), [[1, "impreciso"], [2, "sem_dados"]]);
  assert.deepEqual(reviewCalls, []);
  assert.equal(skipped, 1);
});

test("syncPass ao vivo: revisão que falha 3 vezes desiste (fica sem revisão) e não trava as outras", async () => {
  const claims = [claim(1), claim(2)];
  const store = createMemoryTurnSyncStore();
  const { deps, reviewCalls } = scriptedDeps({ failReview: (c) => c.id === 1 });
  const policy = live();
  for (let i = 0; i < 5; i++) await syncPass(DEBATE, policy, { store, inputs: memoryInputs({ claims }).inputs, deps });
  assert.deepEqual((await store.listReviews(1)).map((r) => r.claim_id), [2]);
  assert.equal(reviewCalls.filter((id) => id === 1).length, 3);
});

test("syncPass --dry: planeja e avisa pelos hooks, sem chamar o modelo nem gravar", async () => {
  const m = memoryInputs({ segs: threeSegs(), claims: [claim(1)] });
  const store = createMemoryTurnSyncStore();
  const { deps, turnCalls, reviewCalls } = scriptedDeps();
  const seen: string[] = [];
  await syncPass(DEBATE, batchPolicy({ dry: true }), {
    store,
    inputs: m.inputs,
    deps,
    hooks: { turnsPlanned: (p) => seen.push(`turnos ${p.todo.length}`), reviewsPlanned: (p) => seen.push(`revisões ${p.todo.length}`) },
  });
  assert.deepEqual(seen, ["turnos 3", "revisões 1"]);
  assert.deepEqual([turnCalls.length, reviewCalls.length, store.rev()], [0, 0, 0]);
});

test("syncPass lote: --limit corta turnos e revisões; --turns e --reviews escolhem a parte", async () => {
  const m = memoryInputs({ segs: threeSegs(), claims: [claim(1), claim(2)] });
  const store = createMemoryTurnSyncStore();
  const { deps, turnCalls, reviewCalls } = scriptedDeps();
  await syncPass(DEBATE, batchPolicy({ limit: 2, reviews: false }), { store, inputs: m.inputs, deps });
  assert.equal(turnCalls.length, 2);
  assert.equal((await store.listReviews(1)).length, 0);
  await syncPass(DEBATE, batchPolicy({ limit: 1, turns: false }), { store, inputs: m.inputs, deps });
  assert.equal(reviewCalls.length, 1);
  assert.equal(turnCalls.length, 2);
});

test("syncPass lote: o turno órfão vira obsolete na hora, mesmo sem limite de fechamento", async () => {
  const m = memoryInputs({ segs: threeSegs() });
  const store = createMemoryTurnSyncStore();
  const { deps } = scriptedDeps();
  await syncPass(DEBATE, batchPolicy(), { store, inputs: m.inputs, deps });
  m.state.segs = m.state.segs.filter((s) => s.id !== 3);
  await syncPass(DEBATE, batchPolicy(), { store, inputs: m.inputs, deps });
  assert.deepEqual(await statuses(store), { 0: "done", 31_000: "done", 61_000: "obsolete" });
});

test("tentativas: immediateRetry sempre tenta e esgota na primeira falha", () => {
  assert.equal(immediateRetry.shouldAttempt("k", 0), true);
  assert.deepEqual(immediateRetry.onFail("k", 0), { exhausted: true, fails: 1, max: 1 });
});
