// Teste de contrato do FactCheckStore, passando por applyAction e mergeFactChecks: o mesmo conjunto roda no adapter em memória e no
// Postgres (este só com TEST_DATABASE_URL).
import { after, before, beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import { getPool } from "./db";
import { draftRev, type Actor } from "./factcheck-flow";
import { createMemoryFactCheckStore, type SeedCheck } from "./factcheck-store.memory";
import { createPgFactCheckStore, type FactCheckRow, type FactCheckStore, type FactCheckTx } from "./factcheck-store";
import { applyAction, getDetail, listQueue, mergeFactChecks } from "./factchecks-editor";
import { closeTestPool, recreateTestDatabase, skipWithoutTestDb } from "./testDb";

const ana: Actor = { name: "Ana", role: "editor" };
const beto: Actor = { name: "Beto", role: "editor" };
const chefe: Actor = { name: "admin", role: "chefe" };

/** Pronta para ir a revisão e ser publicada. */
const READY: SeedCheck = {
  headline: "PIB não cresceu 10% em 2024",
  verdict: "falso",
  explanation: "Segundo o IBGE, o crescimento foi bem menor.",
  sources: [{ title: "IBGE", url: "https://ibge.gov.br/pib" }],
};

/** O que o teste precisa além do FactCheckStore: montar as tabelas e ler o que ficou gravado. */
interface Harness {
  store: FactCheckStore;
  check(s?: SeedCheck): Promise<number>;
  occurrence(factCheckId: number): Promise<void>;
  row(id: number): Promise<FactCheckRow>;
  events(id: number): Promise<FactCheckRow[]>;
  occurrenceCount(id: number): Promise<number>;
  /** O que o worker faz por fora do ciclo (ai_*, priority, harm). */
  workerTouch(id: number, cols: Record<string, unknown>): Promise<void>;
}

function memoryHarness(): Harness {
  const store = createMemoryFactCheckStore();
  return {
    store,
    async check(s) {
      return store.seed(s);
    },
    async occurrence(id) {
      store.addOccurrence(id);
    },
    async row(id) {
      const r = store.get(id);
      assert.ok(r, `checagem ${id} não existe`);
      return r;
    },
    async events(id) {
      return store.events(id) as unknown as FactCheckRow[];
    },
    async occurrenceCount(id) {
      return store.occurrenceCount(id);
    },
    async workerTouch(id, cols) {
      store.patch(id, cols);
    },
  };
}

async function pgHarness(): Promise<Harness> {
  // o pool usa DATABASE_URL: só segue se recreateTestDatabase já o apontou para o banco de teste
  assert.ok(process.env.TEST_DATABASE_URL && process.env.DATABASE_URL === process.env.TEST_DATABASE_URL, "DATABASE_URL não é o banco de teste");
  const db = getPool();
  // o TRUNCATE apaga tudo: confere, na conexão, que é o banco de teste local e não outro
  const { current_database: name } = (await db.query<{ current_database: string }>("SELECT current_database()")).rows[0]!;
  if (!name.endsWith("_local") || !/_test(_|$)/.test(name)) throw new Error(`recusado: TRUNCATE em "${name}", que não é um banco de teste local`);
  await db.query("TRUNCATE fact_checks, claim_occurrences, fact_check_events, people RESTART IDENTITY CASCADE");
  let n = 0;
  return {
    store: createPgFactCheckStore(),
    async check(s = {}) {
      const cols = Object.entries({ claim: "O PIB cresceu 10% em 2024.", ...s });
      const r = await db.query<{ id: number }>(
        `INSERT INTO fact_checks (${cols.map(([k]) => k).join(", ")})
         VALUES (${cols.map(([k], i) => `$${i + 1}${k === "sources" ? "::jsonb" : ""}`).join(", ")}) RETURNING id`,
        cols.map(([k, v]) => (k === "sources" ? JSON.stringify(v) : v)),
      );
      return r.rows[0]!.id;
    },
    async occurrence(id) {
      n++;
      await db.query("INSERT INTO claim_occurrences (fact_check_id, quote) VALUES ($1, $2)", [id, `trecho ${n}`]);
    },
    async row(id) {
      const r = await db.query("SELECT * FROM fact_checks WHERE id = $1", [id]);
      assert.ok(r.rows[0], `checagem ${id} não existe`);
      return r.rows[0];
    },
    async events(id) {
      return (await db.query("SELECT * FROM fact_check_events WHERE fact_check_id = $1 ORDER BY id", [id])).rows;
    },
    async occurrenceCount(id) {
      return Number((await db.query("SELECT count(*) AS n FROM claim_occurrences WHERE fact_check_id = $1", [id])).rows[0].n);
    },
    async workerTouch(id, cols) {
      const keys = Object.keys(cols);
      const json = (v: unknown) => Array.isArray(v); // listas vão como jsonb (ai_sources)
      await db.query(
        `UPDATE fact_checks SET ${keys.map((k, i) => `${k} = $${i + 2}${json(cols[k]) ? "::jsonb" : ""}`).join(", ")} WHERE id = $1`,
        [id, ...keys.map((k) => (json(cols[k]) ? JSON.stringify(cols[k]) : cols[k]))],
      );
    },
  };
}

const ADAPTERS: { name: string; skip?: string; setup?: () => Promise<void>; teardown?: () => Promise<void>; fresh: () => Harness | Promise<Harness> }[] = [
  { name: "memória", fresh: memoryHarness },
  { name: "Postgres", skip: skipWithoutTestDb, setup: () => recreateTestDatabase(), teardown: closeTestPool, fresh: pgHarness },
];

/** Roda a unidade de trabalho inteira e, em seguida, falha como um slug repetido: o rollback tem de desfazer o que ela gravou. */
function conflictAfterWork(store: FactCheckStore, failures: number) {
  let runs = 0;
  const wrapped: FactCheckStore = {
    detail: (id) => store.detail(id),
    run: (fn) => {
      const fail = ++runs <= failures;
      return store.run(async (tx) => {
        const result = await fn(tx);
        if (fail) throw Object.assign(new Error("duplicate key value violates unique constraint"), { code: "23505" });
        return result;
      });
    },
  };
  return { store: wrapped, runs: () => runs };
}

/** Faz `method` falhar dentro da unidade de trabalho (o `store.detail` de fora segue intacto). */
function failingTx(store: FactCheckStore, method: keyof FactCheckTx): FactCheckStore {
  return {
    detail: (id) => store.detail(id),
    run: (fn) =>
      store.run((tx) =>
        fn({
          ...tx,
          [method]: async () => {
            throw new Error("falha simulada");
          },
        }),
      ),
  };
}

for (const a of ADAPTERS) {
  describe(`FactCheckStore (${a.name})`, { skip: a.skip }, () => {
    let h: Harness;
    before(async () => a.setup?.());
    after(async () => a.teardown?.());
    beforeEach(async () => {
      h = await a.fresh();
    });

    const baseOf = async (id: number) => (await h.store.detail(id))!.editorial_hash;
    // validate leva a identidade do rascunho que o chefe viu; os testes mandam a atual, salvo quando dizem outra.
    const act = async (id: number, action: Parameters<typeof applyAction>[1], who: Actor, body: Parameters<typeof applyAction>[3] = {}, store = h.store) => {
      if (action === "validate" && !("draft" in body)) {
        const r = await h.row(id);
        body = { ...body, draft: draftRev({ verdict: r.ai_verdict, explanation: r.ai_explanation, sources: r.ai_sources ?? [], confidence: r.ai_confidence } as Parameters<typeof draftRev>[0]) };
      }
      return applyAction(id, action, who, body, store);
    };

    test("base ausente ou inválida: 400 nas ações que mudam texto; nas demais só a inválida", async () => {
      const id = await h.check({ status: "checking", assignee: "Ana" });
      for (const body of [{}, { base: "xyz" }, { base: 7 }, { base: "A".repeat(40) }]) {
        const r = await act(id, "edit", ana, { ...body, fields: { topic: "economia" } });
        assert.equal(r.ok, false);
        assert.equal(!r.ok && r.status, 400);
      }
      assert.equal((await h.row(id)).topic, null);
      const bad = await act(id, "note", ana, { base: "xyz", note: "oi" });
      assert.equal(!bad.ok && bad.status, 400);
      const ok = await act(id, "note", ana, { note: "sem base, sem problema" });
      assert.equal(ok.ok, true);
    });

    test("checagem que não existe: 404", async () => {
      const r = await act(999, "assign", ana);
      assert.equal(r.ok, false);
      assert.equal(!r.ok && r.status, 404);
    });

    test("mudança editorial depois da leitura: 409 com a versão atual, sem sobrescrever", async () => {
      const id = await h.check({ status: "checking", assignee: "Ana" });
      const stale = await baseOf(id);
      assert.equal((await act(id, "edit", ana, { base: stale, fields: { topic: "economia" } })).ok, true);
      const r = await act(id, "edit", ana, { base: stale, fields: { topic: "saúde" } });
      assert.equal(r.ok, false);
      assert.equal(!r.ok && r.status, 409);
      const current = !r.ok ? r.current : null;
      assert.equal(current?.fact_check.topic, "economia");
      assert.equal(current?.editorial_hash, await baseOf(id));
      assert.notEqual(current?.editorial_hash, stale);
      assert.equal((await h.row(id)).topic, "economia");
    });

    test("mudança só de ai_*, priority ou harm não gera 409", async () => {
      const id = await h.check({ status: "checking", assignee: "Ana" });
      const base = await baseOf(id);
      await h.workerTouch(id, { ai_explanation: "rascunho novo da IA", priority: 80, harm: "alto" });
      assert.equal(await baseOf(id), base);
      const r = await act(id, "edit", ana, { base, fields: { topic: "economia" } });
      assert.equal(r.ok, true);
      assert.equal((await h.row(id)).topic, "economia");
      assert.equal(Number((await h.row(id)).priority), 80);
    });

    test("reabrir sem nenhuma ocorrência: 422; com uma, volta à triagem", async () => {
      const id = await h.check({ status: "discarded", discard_reason: "ruído" });
      const r = await act(id, "reopen", ana);
      assert.equal(!r.ok && r.status, 422);
      assert.equal((await h.row(id)).status, "discarded");
      assert.equal((await h.events(id)).length, 0);
      await h.occurrence(id);
      const ok = await act(id, "reopen", ana);
      assert.equal(ok.ok, true);
      const row = await h.row(id);
      assert.equal(row.status, "triage");
      assert.equal(row.discard_reason, null);
    });

    test("eventos: tipo, ator, diff e público", async () => {
      const id = await h.check({ ...READY, status: "checking", assignee: "Ana" });
      await act(id, "submit", ana, { base: await baseOf(id) });
      await act(id, "publish", beto, { base: await baseOf(id), note: "ok" });
      await act(id, "correct", beto, { base: await baseOf(id), fields: { headline: "PIB cresceu menos de 10%" }, note: "Título mais preciso." });
      const [submitted, published, corrected] = await h.events(id);
      assert.deepEqual([submitted?.kind, published?.kind, corrected?.kind], ["submitted", "published", "corrected"]);
      assert.deepEqual([submitted?.actor, published?.actor, corrected?.actor], ["Ana", "Beto", "Beto"]);
      assert.deepEqual([submitted?.public, published?.public, corrected?.public], [false, false, true]);
      assert.deepEqual(published?.diff, { assignee: "Ana", reviewer: "Beto", self_published: false });
      assert.deepEqual(corrected?.diff, { headline: ["PIB não cresceu 10% em 2024", "PIB cresceu menos de 10%"] });
      assert.equal(corrected?.note, "Título mais preciso.");
      const detail = (await h.store.detail(id))!;
      assert.deepEqual(detail.events.map((e) => e.kind), ["corrected", "published", "submitted"]); // mais recente primeiro
    });

    test("validate: o chefe assume, preenche e publica numa transação, com um evento só", async () => {
      const id = await h.check({ status: "triage" });
      await h.workerTouch(id, {
        ai_status: "done",
        ai_verdict: "falso",
        ai_explanation: "Segundo o IBGE, o crescimento foi bem menor.",
        ai_sources: READY.sources,
        ai_confidence: 0.9,
        ai_headline: READY.headline,
      });
      const fields = { verdict: "falso", headline: READY.headline, explanation: "Segundo o IBGE, o crescimento foi bem menor.", sources: READY.sources };
      const denied = await act(id, "validate", ana, { base: await baseOf(id), fields });
      assert.equal(!denied.ok && denied.status, 403);
      assert.equal((await h.row(id)).status, "triage");
      assert.equal((await h.events(id)).length, 0);

      const r = await act(id, "validate", chefe, { base: await baseOf(id), fields });
      assert.equal(r.ok, true);
      const row = await h.row(id);
      assert.equal(row.status, "published");
      assert.equal(row.assignee, "admin");
      assert.equal(row.reviewer, "admin");
      assert.equal(row.headline, READY.headline);
      assert.ok(row.slug);
      assert.ok(row.published_at);
      const events = await h.events(id);
      assert.deepEqual(events.map((e) => e.kind), ["published"]);
      assert.equal(events[0]?.actor, "admin");
      assert.deepEqual(events[0]?.diff, { assignee: "admin", reviewer: "admin", self_published: true, validated: true, headline_edited: false });
    });

    test("validate: o servidor publica o rascunho da IA, mesmo que o cliente mande outro veredito", async () => {
      const id = await h.check({ status: "triage" });
      await h.workerTouch(id, { ai_status: "done", ai_verdict: "falso", ai_explanation: "Texto da IA.", ai_sources: READY.sources, ai_confidence: 0.9, ai_headline: "Título da IA" });
      const fields = { verdict: "verdadeiro", explanation: "Texto do cliente.", sources: [], headline: "Título do chefe" };
      const r = await act(id, "validate", chefe, { base: await baseOf(id), fields });
      assert.equal(r.ok, true);
      const row = await h.row(id);
      assert.equal(row.verdict, "falso");
      assert.equal(row.explanation, "Texto da IA.");
      assert.equal(row.headline, "Título do chefe");
      assert.deepEqual((await h.events(id))[0]?.diff, { assignee: "admin", reviewer: "admin", self_published: true, validated: true, headline_edited: true });
    });

    test("validate a partir de checking: livre e minha passam; de outra pessoa ou com trabalho salvo diferente, 409", async () => {
      const ai = { ai_status: "done", ai_verdict: "falso", ai_explanation: "Texto da IA.", ai_sources: READY.sources, ai_confidence: 0.9, ai_headline: "Título da IA" };
      const free = await h.check({ status: "checking", assignee: null });
      await h.workerTouch(free, ai);
      assert.equal((await act(free, "validate", chefe, { base: await baseOf(free) })).ok, true);
      const mine = await h.check({ status: "checking", assignee: "admin" });
      await h.workerTouch(mine, ai);
      assert.equal((await act(mine, "validate", chefe, { base: await baseOf(mine) })).ok, true);

      const other = await h.check({ status: "checking", assignee: "Ana" });
      await h.workerTouch(other, ai);
      const o = await act(other, "validate", chefe, { base: await baseOf(other) });
      assert.equal(!o.ok && o.status, 409);

      const saved = await h.check({ status: "checking", assignee: "admin", verdict: "enganoso", explanation: "Trabalho da Ana." });
      await h.workerTouch(saved, ai);
      const s = await act(saved, "validate", chefe, { base: await baseOf(saved) });
      assert.equal(!s.ok && s.status, 409);
      assert.match(!s.ok ? s.error : "", /salvos/);
      const row = await h.row(saved);
      assert.equal(row.status, "checking");
      assert.equal(row.explanation, "Trabalho da Ana.");
      assert.equal((await h.events(saved)).length, 0);
    });

    test("validate: base velha dá 409 e sem base dá 400, sem gravar nada", async () => {
      const id = await h.check({ status: "checking", assignee: "admin" });
      await h.workerTouch(id, { ai_status: "done", ai_verdict: "falso", ai_explanation: "Texto da IA.", ai_sources: READY.sources, ai_confidence: 0.9, ai_headline: "Título da IA" });
      const stale = await baseOf(id);
      assert.equal((await act(id, "edit", chefe, { base: stale, fields: { topic: "economia" } })).ok, true);
      const old = await act(id, "validate", chefe, { base: stale });
      assert.equal(!old.ok && old.status, 409);
      const none = await act(id, "validate", chefe, {});
      assert.equal(!none.ok && none.status, 400);
      assert.equal((await h.row(id)).status, "checking");
    });

    test("validate: rascunho da IA trocado depois de aberto (rechecagem) dá 409, sem gravar nada", async () => {
      const id = await h.check({ status: "triage" });
      await h.workerTouch(id, { ai_status: "done", ai_verdict: "falso", ai_explanation: "Texto da IA.", ai_sources: READY.sources, ai_confidence: 0.9, ai_headline: "Título da IA" });
      const seen = draftRev({ verdict: "falso", explanation: "Texto da IA.", sources: READY.sources!, confidence: 0.9 });
      await h.workerTouch(id, { ai_verdict: "verdadeiro", ai_explanation: "Outro texto da IA." });
      const r = await act(id, "validate", chefe, { base: await baseOf(id), draft: seen });
      assert.equal(!r.ok && r.status, 409);
      assert.equal((await h.row(id)).status, "triage");
      assert.equal((await h.events(id)).length, 0);
    });

    test("validate com confiança baixa: 422 e nada gravado", async () => {
      const id = await h.check({ status: "triage" });
      await h.workerTouch(id, { ai_status: "done", ai_verdict: "falso", ai_explanation: "x", ai_sources: READY.sources, ai_confidence: 0.4 });
      const r = await act(id, "validate", chefe, { base: await baseOf(id), fields: READY });
      assert.equal(!r.ok && r.status, 422);
      assert.equal((await h.row(id)).status, "triage");
      assert.equal((await h.events(id)).length, 0);
    });

    test("slug nasce na primeira publicação e published_at não muda numa correção", async () => {
      const id = await h.check({ ...READY, status: "review", assignee: "Ana" });
      const r = await act(id, "publish", beto, { base: await baseOf(id) });
      assert.equal(r.ok, true);
      const first = await h.row(id);
      assert.equal(first.slug, "pib-nao-cresceu-10-em-2024");
      assert.ok(first.published_at);
      assert.equal(first.status, "published");
      assert.equal(first.reviewer, "Beto");
      await new Promise((resolve) => setTimeout(resolve, 15));
      const c = await act(id, "correct", beto, { base: await baseOf(id), fields: { headline: "PIB cresceu bem menos que 10%" }, note: "Título corrigido." });
      assert.equal(c.ok, true);
      const after = await h.row(id);
      assert.equal(after.slug, first.slug);
      assert.equal(new Date(after.published_at as string).getTime(), new Date(first.published_at as string).getTime());
      assert.equal(after.headline, "PIB cresceu bem menos que 10%");
    });

    test("publicar títulos iguais ao mesmo tempo dá slugs diferentes", async () => {
      const ids = [await h.check({ ...READY, status: "review", assignee: "Ana" }), await h.check({ ...READY, status: "review", assignee: "Ana" })];
      const bases = await Promise.all(ids.map(baseOf));
      const results = await Promise.all(ids.map((id, i) => act(id, "publish", beto, { base: bases[i] })));
      assert.deepEqual(results.map((r) => r.ok), [true, true]);
      const slugs = (await Promise.all(ids.map(h.row))).map((r) => r.slug).sort();
      assert.deepEqual(slugs, ["pib-nao-cresceu-10-em-2024", "pib-nao-cresceu-10-em-2024-2"]);
    });

    test("um slug repetido na gravação (23505) é tentado de novo; passando de 3 tentativas, o erro sobe", async () => {
      const id = await h.check({ ...READY, status: "review", assignee: "Ana" });
      const base = await baseOf(id);
      const twice = conflictAfterWork(h.store, 2);
      const r = await act(id, "publish", beto, { base }, twice.store);
      assert.equal(r.ok, true);
      assert.equal(twice.runs(), 3);
      assert.equal((await h.row(id)).status, "published");
      assert.equal((await h.events(id)).filter((e) => e.kind === "published").length, 1); // as tentativas que falharam não deixaram evento

      const other = await h.check({ ...READY, status: "review", assignee: "Ana" });
      const always = conflictAfterWork(h.store, 99);
      await assert.rejects(act(other, "publish", beto, { base: await baseOf(other) }, always.store), { code: "23505" });
      assert.equal(always.runs(), 4);
      assert.equal((await h.row(other)).status, "review");
      assert.equal((await h.row(other)).slug, null);
      assert.equal((await h.events(other)).length, 0);
    });

    test("23505 fora da publicação não é tentado de novo", async () => {
      const id = await h.check();
      const once = conflictAfterWork(h.store, 99);
      await assert.rejects(act(id, "assign", ana, {}, once.store), { code: "23505" });
      assert.equal(once.runs(), 1);
      assert.equal((await h.row(id)).status, "triage");
    });

    test("falha no meio da ação desfaz tudo, eventos inclusive", async () => {
      const id = await h.check();
      await assert.rejects(act(id, "assign", ana, {}, failingTx(h.store, "detail")), /falha simulada/);
      const row = await h.row(id);
      assert.equal(row.status, "triage");
      assert.equal(row.assignee, null);
      assert.equal((await h.events(id)).length, 0);
      // a unidade seguinte não fica presa à que falhou
      assert.equal((await act(id, "assign", ana)).ok, true);
      assert.equal((await h.events(id)).length, 1);
    });

    // -----------------------------------------------------------------------
    // Juntar
    // -----------------------------------------------------------------------

    const merge = (src: number, tgt: number, who: Actor, body: Parameters<typeof mergeFactChecks>[3], store = h.store) => mergeFactChecks(src, tgt, who, body, store);

    test("juntar: base ausente ou inválida é 400; a mesma checagem também", async () => {
      const src = await h.check();
      const tgt = await h.check();
      for (const body of [{}, { base: "xyz" }, { base: 3 }]) {
        const r = await merge(src, tgt, ana, body);
        assert.equal(!r.ok && r.status, 400);
      }
      const same = await merge(src, src, ana, { base: await baseOf(src) });
      assert.equal(!same.ok && same.status, 400);
      assert.equal((await h.row(src)).status, "triage");
    });

    test("juntar: origem ou destino que não existe é 404", async () => {
      const src = await h.check();
      const base = await baseOf(src);
      assert.equal((await merge(src, 999, ana, { base }) as { status: number }).status, 404);
      assert.equal((await merge(999, src, ana, { base }) as { status: number }).status, 404);
    });

    test("juntar: base velha da origem é 409 com a origem atual", async () => {
      const src = await h.check({ status: "checking", assignee: "Ana" });
      const tgt = await h.check();
      const stale = await baseOf(src);
      await act(src, "edit", ana, { base: stale, fields: { topic: "economia" } });
      const r = await merge(src, tgt, ana, { base: stale });
      assert.equal(!r.ok && r.status, 409);
      assert.equal(!r.ok && r.current?.fact_check.id, src);
      assert.equal(!r.ok && r.current?.editorial_hash, await baseOf(src));
      assert.equal((await h.row(src)).status, "checking");
      assert.equal((await h.events(tgt)).length, 0);
    });

    test("juntar: mudança só do worker na origem não é conflito", async () => {
      const src = await h.check();
      const tgt = await h.check();
      const base = await baseOf(src);
      await h.workerTouch(src, { priority: 55, ai_explanation: "novo rascunho" });
      assert.equal((await merge(src, tgt, ana, { base })).ok, true);
    });

    test("juntar: origem fora de triagem/checagem ou destino descartado é 409; de outra pessoa em checagem é 403", async () => {
      const tgt = await h.check();
      for (const status of ["review", "published", "discarded"] as const) {
        const src = await h.check({ status, assignee: "Ana" });
        const r = await merge(src, tgt, chefe, { base: await baseOf(src) });
        assert.equal(!r.ok && r.status, 409, status);
      }
      const owned = await h.check({ status: "checking", assignee: "Ana" });
      const forbidden = await merge(owned, tgt, beto, { base: await baseOf(owned) });
      assert.equal(!forbidden.ok && forbidden.status, 403);
      assert.match(!forbidden.ok ? forbidden.error : "", /Ana/);
      const dead = await h.check({ status: "discarded" });
      const src = await h.check();
      const toDead = await merge(src, dead, ana, { base: await baseOf(src) });
      assert.equal(!toDead.ok && toDead.status, 409);
      assert.match(!toDead.ok ? toDead.error : "", /destino/);
      assert.equal((await h.row(owned)).status, "checking");
      // o chefe junta a checagem de outra pessoa
      assert.equal((await merge(owned, tgt, chefe, { base: await baseOf(owned) })).ok, true);
    });

    test("juntar: move as ocorrências, mantém a maior prioridade, descarta a origem e registra dois eventos", async () => {
      const src = await h.check({ priority: 70, status: "checking", assignee: "Ana", reviewer: "Beto" });
      const tgt = await h.check({ priority: 30 });
      await h.occurrence(src);
      await h.occurrence(src);
      await h.occurrence(tgt);
      const r = await merge(src, tgt, ana, { base: await baseOf(src) });
      assert.equal(r.ok, true);
      assert.equal(r.ok && r.detail.fact_check.id, tgt);
      assert.equal(r.ok && r.detail.occurrences.length, 3);
      assert.equal(await h.occurrenceCount(src), 0);
      assert.equal(await h.occurrenceCount(tgt), 3);

      const s = await h.row(src);
      assert.equal(s.status, "discarded");
      assert.equal(s.discard_reason, `Juntada com a checagem #${tgt}`);
      assert.equal(s.assignee, null);
      assert.equal(s.reviewer, null);
      assert.equal(Number((await h.row(tgt)).priority), 70);

      const [fromSrc] = await h.events(src);
      const [onTgt] = await h.events(tgt);
      assert.deepEqual([fromSrc?.kind, fromSrc?.actor, fromSrc?.public], ["merged", "Ana", false]);
      assert.deepEqual(fromSrc?.diff, { into: tgt, moved: 2 });
      assert.deepEqual([onTgt?.kind, onTgt?.actor, onTgt?.public], ["merged", "Ana", false]);
      assert.deepEqual(onTgt?.diff, { from: src, moved: 2 });
      assert.equal((await h.events(src)).length, 1);
      assert.equal((await h.events(tgt)).length, 1);
    });

    test("juntar: o destino de prioridade maior a mantém", async () => {
      const src = await h.check({ priority: 10 });
      const tgt = await h.check({ priority: 90 });
      await h.occurrence(src);
      assert.equal((await merge(src, tgt, ana, { base: await baseOf(src) })).ok, true);
      assert.equal(Number((await h.row(tgt)).priority), 90);
    });

    test("juntar: falha no meio desfaz tudo", async () => {
      const src = await h.check({ priority: 70 });
      const tgt = await h.check({ priority: 30 });
      await h.occurrence(src);
      await assert.rejects(merge(src, tgt, ana, { base: await baseOf(src) }, failingTx(h.store, "detail")), /falha simulada/);
      assert.equal(await h.occurrenceCount(src), 1);
      assert.equal(await h.occurrenceCount(tgt), 0);
      assert.equal((await h.row(src)).status, "triage");
      assert.equal(Number((await h.row(tgt)).priority), 30);
      assert.equal((await h.events(src)).length, 0);
      assert.equal((await h.events(tgt)).length, 0);
      assert.equal((await merge(src, tgt, ana, { base: await baseOf(src) })).ok, true);
    });

    // O editorial_hash que a fila anexa é a `base` do merge: se divergir do hash da mesa, todo merge viraria 409.
    test("fila: o editorial_hash do item é o mesmo da mesa", { skip: a.name !== "Postgres" && "só com o SQL da fila (Postgres)" }, async () => {
      const full = await h.check({ ...READY, status: "checking", assignee: "Ana", topic: "economia" });
      const bare = await h.check();
      await h.occurrence(full);
      const { items } = await listQueue({ limit: 10 });
      assert.deepEqual(items.map((i) => i.id).sort(), [full, bare]);
      for (const item of items) assert.equal(item.editorial_hash, (await getDetail(item.id))!.editorial_hash);
      // e serve de base para juntar
      const r = await mergeFactChecks(full, bare, ana, { base: items.find((i) => i.id === full)!.editorial_hash });
      assert.equal(r.ok, true);
    });
  });
}
