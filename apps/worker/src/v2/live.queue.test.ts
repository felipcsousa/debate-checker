// A fila real do LiveV2 (em voo por chave, closed, drain, finalize) com o store em memória e portas roteirizadas: sem rede e sem banco.
// Cada teste usa um debate de id próprio: o em voo e as tentativas do live.ts são do módulo, compartilhados entre instâncias.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import type { DebateRow } from "../db.ts";
import { CANDS, MAPS, seg, words } from "./fixtures.ts";
import { LiveV2 } from "./live.ts";
import { finalizeEvaluation } from "./rubric.ts";
import { turnSchema } from "./schemas.ts";
import type { SyncDeps } from "./sync.ts";
import { createMemoryTurnSyncStore } from "./syncStore.memory.ts";
import type { SyncInputs } from "./syncInputs.ts";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const evaluation = () =>
  finalizeEvaluation(turnSchema.parse({ question: "Por quê?", question_source: "adversario", question_from: "Flávio", question_parts: ["x"], parts_answered: 1, answer_quote: "não", evasion: 4, clarity: 5, substance: 5, summary: "ok" }), "lula", CANDS, null);

// Lula 0–30, Flávio 31–60, Lula 61–90: os dois primeiros turnos estão fechados; o das 61 s está aberto
const segs = [seg("lula", 0, 30, words(30), 1), seg("flavio", 31, 60, words(30), 2), seg("lula", 61, 90, words(30), 3)];

function setup(id: number, model: (turnStart: number) => Promise<ReturnType<typeof evaluation>>) {
  const debate = { id, slug: `d${id}`, title: "Debate", candidates: CANDS } as unknown as DebateRow;
  const store = createMemoryTurnSyncStore();
  const calls: number[] = [];
  const inputs: SyncInputs = {
    debate: async () => debate,
    v2Config: async () => ({ v2_live: true, format_hint: null }),
    segments: async () => segs.map((s) => ({ ...s })),
    speakerMaps: async () => MAPS,
    questionMarks: async () => [],
    claims: async () => [],
  };
  const deps: SyncDeps = {
    evaluateTurn: async (turn) => {
      calls.push(turn.start_ms);
      return model(turn.start_ms);
    },
    review: async () => {
      throw new Error("sem revisões neste teste");
    },
  };
  return { live: new LiveV2(id, { store, inputs, deps }), store, calls };
}
const statuses = async (store: ReturnType<typeof createMemoryTurnSyncStore>, id: number) => (await store.listTurns(id)).map((t) => t.status).sort();

const saved = { key: process.env.OPENROUTER_API_KEY };
before(() => {
  process.env.OPENROUTER_API_KEY = "teste"; // o tick só age com a chave (nunca usada: o modelo é roteirizado)
});
after(() => {
  if (saved.key === undefined) delete process.env.OPENROUTER_API_KEY;
  else process.env.OPENROUTER_API_KEY = saved.key;
});

test("LiveV2: o tick não espera o modelo, e a chamada lenta em voo não é reenviada pelas voltas seguintes; o drain espera", async () => {
  const { live, store, calls } = setup(7001, async () => (await sleep(300), evaluation()));
  const t0 = Date.now();
  await live.tick();
  assert.ok(Date.now() - t0 < 200, "o tick esperou o modelo");
  await live.tick();
  await live.tick();
  assert.deepEqual([...calls].sort((a, b) => a - b), [0, 31_000]); // cada turno uma vez só
  assert.deepEqual(await statuses(store, 7001), []); // ainda em voo: nada gravado
  assert.equal(await live.drain(3000), true);
  assert.deepEqual(await statuses(store, 7001), ["done", "done"]);
});

test("LiveV2: drain devolve false se o prazo acaba com trabalho em voo", async () => {
  // o drain confere o prazo a cada 500 ms (comportamento já existente): o modelo precisa durar mais que uma espiada
  const { live, store } = setup(7002, async () => (await sleep(800), evaluation()));
  await live.tick();
  assert.equal(await live.drain(50), false);
  assert.equal(await live.drain(3000), true);
  assert.equal((await store.listTurns(7002)).length, 2);
});

test("LiveV2: depois do close nada novo é agendado (nem a volta final)", async () => {
  const { live, store, calls } = setup(7003, async () => evaluation());
  live.close();
  await live.tick();
  await live.tick(true);
  assert.deepEqual(calls, []);
  assert.equal((await store.listTurns(7003)).length, 0);
});

test("LiveV2: o close não derruba o que já está em voo", async () => {
  const { live, store } = setup(7004, async () => (await sleep(150), evaluation()));
  await live.tick();
  live.close();
  assert.equal(await live.drain(3000), true);
  assert.deepEqual(await statuses(store, 7004), ["done", "done"]);
});

test("LiveV2: finalize(final=true) fecha o turno aberto e espera as avaliações", async () => {
  const { live, store } = setup(7005, async () => (await sleep(100), evaluation()));
  await live.tick();
  await live.drain(2000);
  assert.equal((await store.listTurns(7005)).length, 2); // o das 61 s segue aberto
  assert.equal(await live.finalize(3000, true), true);
  assert.deepEqual(await statuses(store, 7005), ["done", "done", "done"]);
});

test("LiveV2: finalize sem final (deploy, SIGTERM) não fecha o turno aberto", async () => {
  const { live, store } = setup(7006, async () => evaluation());
  assert.equal(await live.finalize(3000, false), true);
  assert.equal((await store.listTurns(7006)).length, 2);
});

test("LiveV2: modelo que falha não deixa rejeição sem tratamento e a 1ª falha não grava nada", async () => {
  let unhandled = 0;
  const onUnhandled = () => unhandled++;
  process.on("unhandledRejection", onUnhandled);
  try {
    const { live, store } = setup(7007, async () => {
      throw new Error("o modelo falhou");
    });
    await live.tick();
    assert.equal(await live.drain(2000), true);
    await sleep(50);
    assert.equal((await store.listTurns(7007)).length, 0);
    assert.equal(unhandled, 0);
  } finally {
    process.off("unhandledRejection", onUnhandled);
  }
});
