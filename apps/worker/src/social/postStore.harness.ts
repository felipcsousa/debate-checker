// Os dois adapters (memória e Postgres) de PostStore e PostLifecycle atrás de uma interface só, para os testes de contrato
// (postStore.test.ts e postLifecycle.test.ts). O Postgres só roda com TEST_DATABASE_URL.
import assert from "node:assert/strict";
import type { PostMedia, PostMetrics, PostStatus } from "@debate/shared";
import { closePool, getPool } from "../db.ts";
import { recreateTestDatabase, skipWithoutTestDb } from "../testDb.ts";
import { createPgPostLifecycle, type PostLifecycle } from "./postLifecycle.ts";
import { createMemoryPostStore } from "./postStore.memory.ts";
import { createPgPostStore, type PostStore } from "./postStore.ts";
import type { AccountRow, PostRow } from "./types.ts";

export interface Seed {
  status?: PostStatus;
  attempts?: number;
  source?: "collector" | "editor";
  text?: string;
  content_hash?: string | null;
  followers?: number | null;
  external_id?: string;
  transcript?: string | null;
  media?: PostMedia[];
  metrics?: PostMetrics;
  archive_url?: string | null;
  error?: string | null;
  /** já apagado pelo autor */
  deleted?: boolean;
}

/** O que o teste precisa além do PostStore e do PostLifecycle: montar a tabela, ler uma linha e envelhecer a linha. */
export interface Harness {
  store: PostStore;
  lifecycle: PostLifecycle;
  insert(s?: Seed): Promise<number>;
  get(id: number): Promise<PostRow>;
  /** O post coletado pelo `external_id` (na plataforma das contas do harness), ou undefined. */
  find(externalId: string): Promise<PostRow | undefined>;
  /** Uma conta automática da pessoa do harness, com seguidores. */
  account(followers?: number | null): Promise<AccountRow>;
  age(id: number, seconds: number): Promise<void>;
  /** Recua a criação do post (a janela do rearquivamento). */
  ageCreated(id: number, seconds: number): Promise<void>;
  addPerson(id: string, name: string, role: string | null): Promise<void>;
  /** Dá ao post uma ocorrência em checagem publicada. */
  markPublished(id: number): Promise<void>;
}

export const PERSON = "fulano";
const PLATFORM = "bluesky";

function accountRow(id: number, followers: number | null): AccountRow {
  return { id, person_id: PERSON, platform: PLATFORM, handle: `conta-${id}`, url: null, external_id: null, mode: "auto", followers, last_polled_at: null, last_error: null };
}

function memoryHarness(): Harness {
  const store = createMemoryPostStore();
  let accounts = 0;
  return {
    store,
    lifecycle: store,
    async insert(s = {}) {
      const { deleted, ...rest } = s;
      return store.insert({ person_id: PERSON, url: "https://exemplo.org/p", ...rest, ...(deleted ? { deleted_at: new Date() } : {}) }).id;
    },
    async get(id) {
      const r = store.get(id);
      assert.ok(r, `post ${id} não existe`);
      return r;
    },
    async find(externalId) {
      return store.find(PLATFORM, externalId);
    },
    async account(followers = null) {
      return accountRow(++accounts, followers);
    },
    async age(id, seconds) {
      store.age(id, seconds);
    },
    async ageCreated(id, seconds) {
      store.ageCreated(id, seconds);
    },
    async addPerson(id, name, role) {
      store.addPerson(id, name, role);
    },
    async markPublished(id) {
      store.markPublished(id);
    },
  };
}

async function pgHarness(): Promise<Harness> {
  // o pool usa DATABASE_URL: só segue se recreateTestDatabase já o apontou para o banco de teste
  assert.ok(process.env.TEST_DATABASE_URL && process.env.DATABASE_URL === process.env.TEST_DATABASE_URL, "DATABASE_URL não é o banco de teste");
  const db = getPool();
  await db.query("TRUNCATE social_posts, social_accounts, people, fact_checks RESTART IDENTITY CASCADE");
  await db.query("INSERT INTO people (id, name) VALUES ($1, 'Fulano')", [PERSON]);
  let n = 0;
  const account = async (followers: number | null): Promise<AccountRow> => {
    n++;
    const a = await db.query<{ id: number }>("INSERT INTO social_accounts (person_id, platform, handle, followers) VALUES ($1, $2, $3, $4) RETURNING id", [PERSON, PLATFORM, `conta-${n}`, followers]);
    return accountRow(a.rows[0]!.id, followers);
  };
  const select = "SELECT p.*, a.followers FROM social_posts p LEFT JOIN social_accounts a ON a.id = p.account_id";
  return {
    store: createPgPostStore(),
    lifecycle: createPgPostLifecycle(),
    async insert(s = {}) {
      n++;
      const acc = s.followers !== undefined ? await account(s.followers) : null;
      const r = await db.query<{ id: number }>(
        `INSERT INTO social_posts (account_id, person_id, platform, external_id, url, text, transcript, media, metrics, archive_url, content_hash, source, status, attempts, error, deleted_at)
         VALUES ($1, $2, $3, $4, 'https://exemplo.org/p', $5, $6, $7::jsonb, $8::jsonb, $9, $10, $11, $12, $13, $14, $15) RETURNING id`,
        [
          acc?.id ?? null,
          PERSON,
          PLATFORM,
          s.external_id ?? `ext-${n}`,
          s.text ?? "",
          s.transcript ?? null,
          JSON.stringify(s.media ?? []),
          JSON.stringify(s.metrics ?? {}),
          s.archive_url ?? null,
          s.content_hash ?? null,
          s.source ?? "collector",
          s.status ?? "new",
          s.attempts ?? 0,
          s.error ?? null,
          s.deleted ? new Date() : null,
        ],
      );
      return r.rows[0]!.id;
    },
    async get(id) {
      const r = await db.query<PostRow>(`${select} WHERE p.id = $1`, [id]);
      assert.ok(r.rows[0], `post ${id} não existe`);
      return r.rows[0];
    },
    async find(externalId) {
      return (await db.query<PostRow>(`${select} WHERE p.platform = $1 AND p.external_id = $2`, [PLATFORM, externalId])).rows[0];
    },
    account,
    async age(id, seconds) {
      // o gatilho bump_rev regrava updated_at em todo UPDATE: desligado só para envelhecer a linha
      await db.query("ALTER TABLE social_posts DISABLE TRIGGER social_posts_rev");
      try {
        await db.query("UPDATE social_posts SET updated_at = updated_at - make_interval(secs => $2) WHERE id = $1", [id, seconds]);
      } finally {
        await db.query("ALTER TABLE social_posts ENABLE TRIGGER social_posts_rev");
      }
    },
    async ageCreated(id, seconds) {
      await db.query("UPDATE social_posts SET created_at = created_at - make_interval(secs => $2) WHERE id = $1", [id, seconds]);
    },
    async addPerson(id, name, role) {
      await db.query("INSERT INTO people (id, name, role) VALUES ($1, $2, $3)", [id, name, role]);
    },
    async markPublished(id) {
      n++;
      const f = await db.query<{ id: number }>("INSERT INTO fact_checks (claim, status) VALUES ('afirmação', 'published') RETURNING id");
      await db.query("INSERT INTO claim_occurrences (fact_check_id, person_id, post_id, quote) VALUES ($1, $2, $3, $4)", [f.rows[0]!.id, PERSON, id, `citação ${n}`]);
    },
  };
}

export const ADAPTERS: { name: string; skip?: string; setup?: () => Promise<void>; teardown?: () => Promise<void>; fresh: () => Harness | Promise<Harness> }[] = [
  { name: "memória", fresh: memoryHarness },
  { name: "Postgres", skip: skipWithoutTestDb, setup: () => recreateTestDatabase(), teardown: closePool, fresh: pgHarness },
];
