// Teste de contrato do TurnSyncStore: o mesmo conjunto roda no adapter em memória e no Postgres (este só com TEST_DATABASE_URL).
import { after, before, beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import { closePool, getPool } from "../db.ts";
import { recreateTestDatabase, skipWithoutTestDb } from "../testDb.ts";
import type { ReviewData } from "./review.ts";
import { finalizeEvaluation } from "./rubric.ts";
import { CANDS } from "./fixtures.ts";
import { turnSchema } from "./schemas.ts";
import { createPgTurnSyncStore, type TurnEvalData, type TurnSyncStore } from "./syncStore.ts";
import { createMemoryTurnSyncStore } from "./syncStore.memory.ts";
import type { DraftTurn } from "./turns.ts";

/** A linha como o feed a vê, com o rev. */
interface TurnFull {
  id: number;
  status: string;
  person: string;
  end_ms: number;
  segment_ids: number[];
  question: string | null;
  quality: unknown;
  proposals: unknown[];
  rev: number;
}
interface ReviewFull {
  verdict: string;
  explanation: string;
  confidence: number | null;
  changed: boolean;
  reason: string | null;
  rev: number;
}

/** O que o teste precisa além do TurnSyncStore: criar debates e checagens, e ler as linhas inteiras (com o rev). */
interface Harness {
  store: TurnSyncStore;
  debate(): Promise<number>;
  claim(debateId: number): Promise<number>;
  turn(debateId: number, startMs: number): Promise<TurnFull | undefined>;
  review(claimId: number): Promise<ReviewFull | undefined>;
}

function memoryHarness(): Harness {
  const store = createMemoryTurnSyncStore();
  let debates = 0;
  let claims = 0;
  return {
    store,
    async debate() {
      return ++debates;
    },
    async claim() {
      return ++claims;
    },
    async turn(debateId, startMs) {
      return store.turn(debateId, startMs);
    },
    async review(claimId) {
      return store.review(claimId);
    },
  };
}

async function pgHarness(): Promise<Harness> {
  // o pool usa DATABASE_URL: só segue se recreateTestDatabase já o apontou para o banco de teste
  assert.ok(process.env.TEST_DATABASE_URL && process.env.DATABASE_URL === process.env.TEST_DATABASE_URL, "DATABASE_URL não é o banco de teste");
  const db = getPool();
  await db.query("TRUNCATE debates RESTART IDENTITY CASCADE");
  let n = 0;
  return {
    store: createPgTurnSyncStore(),
    async debate() {
      n++;
      return (await db.query<{ id: number }>("INSERT INTO debates (slug, title) VALUES ($1, 'Debate') RETURNING id", [`debate-${n}`])).rows[0]!.id;
    },
    async claim(debateId) {
      const seg = (await db.query<{ id: number }>("INSERT INTO segments (debate_id, start_ms, end_ms, text) VALUES ($1, 0, 1000, 'fala') RETURNING id", [debateId])).rows[0]!.id;
      return (await db.query<{ id: number }>("INSERT INTO claims (debate_id, segment_id, start_ms, quote, claim) VALUES ($1, $2, 0, 'q', 'c') RETURNING id", [debateId, seg])).rows[0]!.id;
    },
    async turn(debateId, startMs) {
      return (await db.query<TurnFull>("SELECT * FROM turns WHERE debate_id = $1 AND start_ms = $2", [debateId, startMs])).rows[0];
    },
    async review(claimId) {
      return (await db.query<ReviewFull>("SELECT * FROM claim_reviews WHERE claim_id = $1", [claimId])).rows[0];
    },
  };
}

const ADAPTERS: { name: string; skip?: string; setup?: () => Promise<void>; teardown?: () => Promise<void>; fresh: () => Harness | Promise<Harness> }[] = [
  { name: "memória", fresh: memoryHarness },
  { name: "Postgres", skip: skipWithoutTestDb, setup: () => recreateTestDatabase(), teardown: closePool, fresh: pgHarness },
];

const draft = (start: number, end: number, ids: number[], person = "lula"): DraftTurn => ({ person, segment_ids: ids, start_ms: start, end_ms: end });
const evaluation = (evasion: number, question: string | null = "Por quê?"): TurnEvalData => {
  const ev = finalizeEvaluation(turnSchema.parse({ question, question_source: "adversario", question_from: "Flávio", question_parts: ["imposto"], parts_answered: 1, answer_quote: "não", evasion, clarity: 5, substance: 5, summary: "ok" }), "lula", CANDS, null);
  return { question: ev.question, quality: ev.quality, proposals: ev.proposals };
};
// confidence 0.5: real no Postgres (float4) devolve exatamente o mesmo número
const review = (verdict: ReviewData["verdict"], extra: Partial<ReviewData> = {}): ReviewData => ({ verdict, explanation: `explicação ${verdict}`, sources: [], confidence: 0.5, parts: [], changed: false, reason: null, ...extra });

for (const a of ADAPTERS) {
  describe(`TurnSyncStore (${a.name})`, { skip: a.skip }, () => {
    let h: Harness;
    let d: number;
    before(async () => a.setup?.());
    after(async () => a.teardown?.());
    beforeEach(async () => {
      h = await a.fresh();
      d = await h.debate();
    });

    test("upsertTurn: grava o turno e listTurns o devolve", async () => {
      await h.store.upsertTurn(d, draft(1000, 5000, [1, 2]), evaluation(3), "done");
      const rows = await h.store.listTurns(d);
      assert.equal(rows.length, 1);
      assert.deepEqual({ ...rows[0]!, id: 0 }, { id: 0, person: "lula", start_ms: 1000, end_ms: 5000, segment_ids: [1, 2], status: "done" });
      const full = (await h.turn(d, 1000))!;
      assert.equal(full.question, "Por quê?");
      assert.equal((full.quality as { evasion: number }).evasion, 3);
    });

    test("upsertTurn: o mesmo (debate, start_ms) reaproveita a linha, com os dados novos", async () => {
      await h.store.upsertTurn(d, draft(1000, 5000, [1, 2]), evaluation(3), "done");
      const before = (await h.turn(d, 1000))!;
      await h.store.upsertTurn(d, draft(1000, 7000, [1, 2, 3], "flavio"), evaluation(8, null), "done");
      const rows = await h.store.listTurns(d);
      assert.equal(rows.length, 1);
      const after = (await h.turn(d, 1000))!;
      assert.equal(after.id, before.id);
      assert.deepEqual([after.person, after.end_ms, after.segment_ids, after.question], ["flavio", 7000, [1, 2, 3], null]);
      assert.equal((after.quality as { evasion: number }).evasion, 8);
    });

    test("upsertTurn: start_ms iguais em debates diferentes são linhas diferentes", async () => {
      const d2 = await h.debate();
      await h.store.upsertTurn(d, draft(1000, 5000, [1]), evaluation(1), "done");
      await h.store.upsertTurn(d2, draft(1000, 5000, [2]), evaluation(2), "done");
      assert.deepEqual((await h.store.listTurns(d)).map((t) => t.segment_ids), [[1]]);
      assert.deepEqual((await h.store.listTurns(d2)).map((t) => t.segment_ids), [[2]]);
    });

    test("upsertTurn: 'error' sem avaliação grava pergunta e nota nulas e nenhuma proposta", async () => {
      await h.store.upsertTurn(d, draft(1000, 5000, [1]), evaluation(3), "done");
      await h.store.upsertTurn(d, draft(1000, 5000, [1]), null, "error");
      const t = (await h.turn(d, 1000))!;
      assert.deepEqual([t.status, t.question, t.quality, t.proposals], ["error", null, null, []]);
    });

    test("markObsolete: só os ids pedidos do debate, e a linha continua lá", async () => {
      const d2 = await h.debate();
      await h.store.upsertTurn(d, draft(1000, 5000, [1]), evaluation(1), "done");
      await h.store.upsertTurn(d, draft(6000, 9000, [2]), evaluation(1), "done");
      await h.store.upsertTurn(d2, draft(1000, 5000, [3]), evaluation(1), "done");
      const [first] = (await h.store.listTurns(d)).filter((t) => t.start_ms === 1000);
      const other = (await h.store.listTurns(d2))[0]!;
      await h.store.markObsolete(d, [first!.id, other.id]); // o id do outro debate é ignorado
      const status = async (debate: number) => Object.fromEntries((await h.store.listTurns(debate)).map((t) => [t.start_ms, t.status]));
      assert.deepEqual(await status(d), { 1000: "obsolete", 6000: "done" });
      assert.deepEqual(await status(d2), { 1000: "done" });
    });

    test("markObsolete: lista vazia não faz nada; quem já é obsolete não é tocado (o rev não sobe)", async () => {
      await h.store.upsertTurn(d, draft(1000, 5000, [1]), evaluation(1), "done");
      const id = (await h.turn(d, 1000))!.id;
      await h.store.markObsolete(d, []);
      assert.equal((await h.turn(d, 1000))!.status, "done");
      await h.store.markObsolete(d, [id]);
      const rev = (await h.turn(d, 1000))!.rev;
      await h.store.markObsolete(d, [id]);
      assert.equal((await h.turn(d, 1000))!.rev, rev);
    });

    test("upsertTurn: o turno novo com o start_ms de um obsolete reaproveita a linha e volta a valer", async () => {
      await h.store.upsertTurn(d, draft(1000, 5000, [1]), evaluation(1), "done");
      const id = (await h.turn(d, 1000))!.id;
      await h.store.markObsolete(d, [id]);
      await h.store.upsertTurn(d, draft(1000, 5500, [1, 2]), evaluation(4), "done");
      const t = (await h.turn(d, 1000))!;
      assert.deepEqual([t.id, t.status, t.end_ms, t.segment_ids], [id, "done", 5500, [1, 2]]);
      assert.equal((await h.store.listTurns(d)).length, 1);
    });

    test("upsertReview: grava, listReviews devolve, e o mesmo claim_id é sobrescrito", async () => {
      const c = await h.claim(d);
      assert.deepEqual(await h.store.listReviews(d), []);
      await h.store.upsertReview(d, c, review("falso", { sources: [{ title: "Fonte", url: "https://exemplo.org" }], parts: [{ fact: "x", verdict: "falso" }], changed: true, reason: "sem fonte" }));
      let rows = await h.store.listReviews(d);
      assert.equal(rows.length, 1);
      assert.deepEqual(rows[0], { claim_id: c, verdict: "falso", explanation: "explicação falso", sources: [{ title: "Fonte", url: "https://exemplo.org" }], confidence: 0.5, parts: [{ fact: "x", verdict: "falso" }], changed: true, reason: "sem fonte" });
      await h.store.upsertReview(d, c, review("verdadeiro"));
      rows = await h.store.listReviews(d);
      assert.equal(rows.length, 1);
      assert.deepEqual([rows[0]!.verdict, rows[0]!.sources, rows[0]!.changed, rows[0]!.reason], ["verdadeiro", [], false, null]);
    });

    test("listReviews: só as do debate", async () => {
      const d2 = await h.debate();
      const c1 = await h.claim(d);
      const c2 = await h.claim(d2);
      await h.store.upsertReview(d, c1, review("falso"));
      await h.store.upsertReview(d2, c2, review("verdadeiro"));
      assert.deepEqual((await h.store.listReviews(d)).map((r) => r.claim_id), [c1]);
      assert.deepEqual((await h.store.listReviews(d2)).map((r) => r.claim_id), [c2]);
    });

    test("rev: sobe em toda escrita, inclusive a que não muda nada (como o gatilho bump_rev)", async () => {
      const dr = draft(1000, 5000, [1]);
      await h.store.upsertTurn(d, dr, evaluation(3), "done");
      let rev = (await h.turn(d, 1000))!.rev;
      for (let i = 0; i < 2; i++) {
        await h.store.upsertTurn(d, dr, evaluation(3), "done"); // idêntica
        const next = (await h.turn(d, 1000))!.rev;
        assert.ok(next > rev, `rev do turno não subiu (${rev} → ${next})`);
        rev = next;
      }
      await h.store.markObsolete(d, [(await h.turn(d, 1000))!.id]);
      assert.ok((await h.turn(d, 1000))!.rev > rev);

      const c = await h.claim(d);
      await h.store.upsertReview(d, c, review("falso"));
      let rrev = (await h.review(c))!.rev;
      for (let i = 0; i < 2; i++) {
        await h.store.upsertReview(d, c, review("falso")); // idêntica
        const next = (await h.review(c))!.rev;
        assert.ok(next > rrev, `rev da revisão não subiu (${rrev} → ${next})`);
        rrev = next;
      }
    });

    test("sem DELETE: a interface não tem operação de apagar e nenhuma escrita tira linha", async () => {
      const ops = Object.keys(h.store);
      assert.deepEqual(ops.filter((k) => /delet|remov|drop|trunc|clear|purge/i.test(k)), []);
      for (const op of ["listTurns", "upsertTurn", "markObsolete", "listReviews", "upsertReview"]) assert.ok(ops.includes(op), op);
      const c = await h.claim(d);
      await h.store.upsertTurn(d, draft(1000, 5000, [1]), evaluation(1), "done");
      await h.store.upsertTurn(d, draft(6000, 9000, [2]), evaluation(1), "done");
      await h.store.upsertReview(d, c, review("falso"));
      await h.store.markObsolete(d, (await h.store.listTurns(d)).map((t) => t.id));
      await h.store.upsertTurn(d, draft(1000, 5000, [1]), null, "error");
      await h.store.upsertReview(d, c, review("verdadeiro"));
      assert.equal((await h.store.listTurns(d)).length, 2);
      assert.equal((await h.store.listReviews(d)).length, 1);
    });
  });
}
