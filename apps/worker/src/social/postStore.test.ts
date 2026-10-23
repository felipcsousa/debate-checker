// Teste de contrato do PostStore: o mesmo conjunto roda no adapter em memória e no Postgres (este só com TEST_DATABASE_URL).
import { after, before, beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import type { PostMedia, PostMetrics, PostStatus } from "@debate/shared";
import { closePool, getPool } from "../db.ts";
import { recreateTestDatabase, skipWithoutTestDb } from "../testDb.ts";
import { createMemoryPostStore } from "./postStore.memory.ts";
import { createPgPostStore, RETRY_BACKOFF_S, type PostStore } from "./postStore.ts";
import type { PostRow } from "./types.ts";

interface Seed {
  status?: PostStatus;
  attempts?: number;
  source?: "collector" | "editor";
  text?: string;
  content_hash?: string | null;
  followers?: number | null;
}

/** O que o teste precisa além do PostStore: montar a tabela, ler uma linha e envelhecer a última mudança. */
interface Harness {
  store: PostStore;
  insert(s?: Seed): Promise<number>;
  get(id: number): Promise<PostRow>;
  age(id: number, seconds: number): Promise<void>;
  addPerson(id: string, name: string, role: string | null): Promise<void>;
}

const PERSON = "fulano";

function memoryHarness(): Harness {
  const store = createMemoryPostStore();
  return {
    store,
    async insert(s = {}) {
      return store.insert({ person_id: PERSON, url: "https://exemplo.org/p", ...s }).id;
    },
    async get(id) {
      const r = store.get(id);
      assert.ok(r, `post ${id} não existe`);
      return r;
    },
    async age(id, seconds) {
      store.age(id, seconds);
    },
    async addPerson(id, name, role) {
      store.addPerson(id, name, role);
    },
  };
}

async function pgHarness(): Promise<Harness> {
  // o pool usa DATABASE_URL: só segue se recreateTestDatabase já o apontou para o banco de teste
  assert.ok(process.env.TEST_DATABASE_URL && process.env.DATABASE_URL === process.env.TEST_DATABASE_URL, "DATABASE_URL não é o banco de teste");
  const db = getPool();
  await db.query("TRUNCATE social_posts, social_accounts, people RESTART IDENTITY CASCADE");
  await db.query("INSERT INTO people (id, name) VALUES ($1, 'Fulano')", [PERSON]);
  let n = 0;
  return {
    store: createPgPostStore(),
    async insert(s = {}) {
      n++;
      let account: number | null = null;
      if (s.followers !== undefined) {
        const a = await db.query<{ id: number }>("INSERT INTO social_accounts (person_id, platform, handle, followers) VALUES ($1, 'bluesky', $2, $3) RETURNING id", [PERSON, `conta-${n}`, s.followers]);
        account = a.rows[0]!.id;
      }
      const r = await db.query<{ id: number }>(
        `INSERT INTO social_posts (account_id, person_id, platform, external_id, url, text, content_hash, source, status, attempts)
         VALUES ($1, $2, 'bluesky', $3, 'https://exemplo.org/p', $4, $5, $6, $7, $8) RETURNING id`,
        [account, PERSON, `ext-${n}`, s.text ?? "", s.content_hash ?? null, s.source ?? "collector", s.status ?? "new", s.attempts ?? 0],
      );
      return r.rows[0]!.id;
    },
    async get(id) {
      const r = await db.query<PostRow>("SELECT p.*, a.followers FROM social_posts p LEFT JOIN social_accounts a ON a.id = p.account_id WHERE p.id = $1", [id]);
      assert.ok(r.rows[0], `post ${id} não existe`);
      return r.rows[0];
    },
    async age(id, seconds) {
      // o gatilho bump_rev regrava updated_at em todo UPDATE: desligado só para envelhecer a linha
      await db.query("ALTER TABLE social_posts DISABLE TRIGGER social_posts_rev");
      try {
        await db.query("UPDATE social_posts SET updated_at = updated_at - make_interval(secs => $2) WHERE id = $1", [id, seconds]);
      } finally {
        await db.query("ALTER TABLE social_posts ENABLE TRIGGER social_posts_rev");
      }
    },
    async addPerson(id, name, role) {
      await db.query("INSERT INTO people (id, name, role) VALUES ($1, $2, $3)", [id, name, role]);
    },
  };
}

const ADAPTERS: { name: string; skip?: string; setup?: () => Promise<void>; teardown?: () => Promise<void>; fresh: () => Harness | Promise<Harness> }[] = [
  { name: "memória", fresh: memoryHarness },
  { name: "Postgres", skip: skipWithoutTestDb, setup: () => recreateTestDatabase(), teardown: closePool, fresh: pgHarness },
];

const ids = (rows: PostRow[]) => rows.map((r) => r.id);

for (const a of ADAPTERS) {
  describe(`PostStore (${a.name})`, { skip: a.skip }, () => {
    let h: Harness;
    before(async () => a.setup?.());
    after(async () => a.teardown?.());
    beforeEach(async () => {
      h = await a.fresh();
    });

    test("listWorkable: só os status com trabalho a fazer", async () => {
      const want: number[] = [];
      for (const status of ["new", "fetching", "transcribing", "extracting"] as const) want.push(await h.insert({ status }));
      for (const status of ["done", "error", "ignored"] as const) await h.insert({ status });
      assert.deepEqual(ids(await h.store.listWorkable(10, [])), want);
    });

    test("listWorkable: os da redação primeiro, depois os mais antigos, até o limite", async () => {
      const c1 = await h.insert();
      const e1 = await h.insert({ source: "editor" });
      const c2 = await h.insert();
      const e2 = await h.insert({ source: "editor" });
      assert.deepEqual(ids(await h.store.listWorkable(10, [])), [e1, e2, c1, c2]);
      assert.deepEqual(ids(await h.store.listWorkable(3, [])), [e1, e2, c1]);
    });

    test("listWorkable: deixa de fora os excluídos", async () => {
      const p1 = await h.insert();
      const p2 = await h.insert();
      const p3 = await h.insert();
      assert.deepEqual(ids(await h.store.listWorkable(10, [p2])), [p1, p3]);
      assert.deepEqual(ids(await h.store.listWorkable(10, [p1, p3])), [p2]);
    });

    test("listWorkable: um post que falhou espera 30 s × tentativas desde a última mudança", async () => {
      const fresh = await h.insert({ attempts: 0 });
      const failed = await h.insert({ attempts: 2 });
      assert.deepEqual(ids(await h.store.listWorkable(10, [])), [fresh]);
      await h.age(failed, 2 * RETRY_BACKOFF_S - 5);
      assert.deepEqual(ids(await h.store.listWorkable(10, [])), [fresh]);
      await h.age(failed, 10);
      assert.deepEqual(ids(await h.store.listWorkable(10, [])), [fresh, failed]);
    });

    test("listWorkable: traz os seguidores da conta", async () => {
      const id = await h.insert({ followers: 1234 });
      const [row] = await h.store.listWorkable(10, []);
      assert.equal(row?.id, id);
      assert.equal(Number(row?.followers), 1234);
    });

    test("patch: compare-and-set pelo status", async () => {
      const id = await h.insert({ status: "fetching", text: "antes" });
      assert.equal(await h.store.patch(id, "new", { status: "extracting", text: "depois" }), false);
      assert.equal((await h.get(id)).status, "fetching");
      assert.equal((await h.get(id)).text, "antes");
      assert.equal(await h.store.patch(id, "fetching", { status: "extracting", text: "depois" }), true);
      const row = await h.get(id);
      assert.equal(row.status, "extracting");
      assert.equal(row.text, "depois");
    });

    test("patch: grava mídia, métricas, data e nulos", async () => {
      const id = await h.insert({ status: "new" });
      const media: PostMedia[] = [{ type: "video", url: "https://exemplo.org/v.mp4" }];
      const metrics: PostMetrics = { views: 10, likes: 2 };
      assert.equal(await h.store.patch(id, "new", { media, metrics, posted_at: "2026-10-01T12:00:00.000Z", transcript: null, error: null, attempts: 2, content_hash: "h" }), true);
      const row = await h.get(id);
      assert.deepEqual(row.media, media);
      assert.deepEqual(row.metrics, metrics);
      assert.equal(row.posted_at?.toISOString(), "2026-10-01T12:00:00.000Z");
      assert.equal(row.transcript, null);
      assert.equal(row.error, null);
      assert.equal(row.attempts, 2);
      assert.equal(row.content_hash, "h");
    });

    test("patch: vazio devolve true sem conferir o status", async () => {
      const id = await h.insert({ status: "done" });
      assert.equal(await h.store.patch(id, "new", {}), true);
    });

    test("patch: recomeça a contagem da espera", async () => {
      const id = await h.insert({ status: "fetching", attempts: 1 });
      await h.age(id, 10 * RETRY_BACKOFF_S);
      assert.deepEqual(ids(await h.store.listWorkable(10, [])), [id]);
      assert.equal(await h.store.patch(id, "fetching", { error: "falhou de novo" }), true);
      assert.deepEqual(ids(await h.store.listWorkable(10, [])), []);
    });

    test("isCurrent: status e hash iguais (nulo casa com nulo)", async () => {
      const id = await h.insert({ status: "extracting", content_hash: "abc" });
      const semHash = await h.insert({ status: "extracting", content_hash: null });
      assert.equal(await h.store.isCurrent(id, "extracting", "abc"), true);
      assert.equal(await h.store.isCurrent(id, "extracting", "outro"), false);
      assert.equal(await h.store.isCurrent(id, "new", "abc"), false);
      assert.equal(await h.store.isCurrent(id, "extracting", null), false);
      assert.equal(await h.store.isCurrent(semHash, "extracting", null), true);
      assert.equal(await h.store.isCurrent(semHash, "extracting", "abc"), false);
    });

    test("personLabel: cargo e nome, padrão sem cargo, o id sem pessoa", async () => {
      await h.addPerson("beltrano", "Beltrano", "Candidato a presidente");
      await h.addPerson("cicrano", "Cicrano", null);
      assert.equal(await h.store.personLabel("beltrano"), "Candidato a presidente Beltrano");
      assert.equal(await h.store.personLabel("cicrano"), "Figura pública Cicrano");
      assert.equal(await h.store.personLabel("ninguem"), "ninguem");
    });
  });
}
