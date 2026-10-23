// Adapter em memória do PostStore e do PostLifecycle (um estado só), só para testes. Segue o mesmo contrato do Postgres
// (postStore.test.ts e postLifecycle.test.ts).
import { detectEdit, type PostLifecycle } from "./postLifecycle.ts";
import { RETRY_BACKOFF_S, WORKABLE_STATUSES, type PostPatch, type PostStore } from "./postStore.ts";
import { isBeforeCutoff } from "./cutoff.ts";
import { contentHash } from "./text.ts";
import type { PostRow } from "./types.ts";

interface Stored {
  row: PostRow;
  createdAt: number;
  updatedAt: number;
}

export interface MemoryPostStore extends PostStore, PostLifecycle {
  /** Põe um post na tabela (id sequencial quando omitido) e devolve a linha gravada. */
  insert(post: Partial<PostRow> & Pick<PostRow, "person_id" | "url">): PostRow;
  /** A linha como está agora (cópia), ou undefined. */
  get(id: number): PostRow | undefined;
  /** Recua a última mudança do post em `seconds` (a espera depois de uma falha conta dela). */
  age(id: number, seconds: number): void;
  addPerson(id: string, name: string, role: string | null): void;
  /** O post de uma plataforma pelo `external_id` (cópia), ou undefined. */
  find(platform: string, externalId: string): PostRow | undefined;
  /** Dá ao post uma ocorrência em checagem publicada (no Postgres, é a junção com claim_occurrences e fact_checks). */
  markPublished(id: number): void;
  /** Recua a criação do post em `seconds` (a janela do rearquivamento conta dela). */
  ageCreated(id: number, seconds: number): void;
}

const clone = (r: PostRow): PostRow => structuredClone(r);

export function createMemoryPostStore(o: { now?: () => number } = {}): MemoryPostStore {
  const now = o.now ?? Date.now;
  const rows = new Map<number, Stored>();
  const people = new Map<string, { name: string; role: string | null }>();
  const published = new Set<number>();
  let nextId = 1;

  return {
    insert(post) {
      const id = post.id ?? nextId;
      nextId = Math.max(nextId, id + 1);
      const row: PostRow = {
        account_id: null,
        platform: "bluesky",
        external_id: `ext-${id}`,
        posted_at: null,
        text: "",
        transcript: null,
        media: [],
        metrics: {},
        archive_url: null,
        content_hash: null,
        edited_at: null,
        deleted_at: null,
        source: "collector",
        status: "new",
        error: null,
        attempts: 0,
        followers: null,
        ...post,
        id,
      };
      const t = now();
      rows.set(id, { row: clone(row), createdAt: t, updatedAt: t });
      return clone(row);
    },

    get(id) {
      const s = rows.get(id);
      return s && clone(s.row);
    },

    age(id, seconds) {
      const s = rows.get(id);
      if (s) s.updatedAt -= seconds * 1000;
    },

    addPerson(id, name, role) {
      people.set(id, { name, role });
    },

    find(platform, externalId) {
      const s = [...rows.values()].find((x) => x.row.platform === platform && x.row.external_id === externalId);
      return s && clone(s.row);
    },

    markPublished(id) {
      published.add(id);
    },

    ageCreated(id, seconds) {
      const s = rows.get(id);
      if (s) s.createdAt -= seconds * 1000;
    },

    async listWorkable(limit, excludeIds) {
      const t = now();
      return [...rows.values()]
        .filter(({ row, updatedAt }) => WORKABLE_STATUSES.includes(row.status) && !excludeIds.includes(row.id) && (row.attempts === 0 || updatedAt < t - row.attempts * RETRY_BACKOFF_S * 1000))
        .sort((a, b) => Number(b.row.source === "editor") - Number(a.row.source === "editor") || a.createdAt - b.createdAt || a.row.id - b.row.id)
        .slice(0, limit)
        .map((s) => clone(s.row));
    },

    async patch(id, from, patch: PostPatch) {
      if (!Object.keys(patch).length) return true; // como no Postgres: patch vazio não confere o status
      const s = rows.get(id);
      if (!s || s.row.status !== from) return false;
      // como no Postgres: chave presente com undefined grava nulo; a data chega como texto e volta como Date
      for (const [k, v] of Object.entries(structuredClone(patch))) {
        (s.row as unknown as Record<string, unknown>)[k] = v === undefined || v === null ? null : k === "posted_at" ? new Date(v as string) : v;
      }
      s.updatedAt = now();
      return true;
    },

    async isCurrent(id, status, hash) {
      const s = rows.get(id);
      return !!s && s.row.status === status && s.row.content_hash === hash;
    },

    async personLabel(personId) {
      const p = people.get(personId);
      return p ? `${p.role ?? "Figura pública"} ${p.name}` : personId;
    },

    // ---------- PostLifecycle ----------

    async upsert(account, raw, opts) {
      const cur = [...rows.values()].find((s) => s.row.platform === account.platform && s.row.external_id === raw.external_id);
      if (!cur) {
        if (isBeforeCutoff(raw.posted_at, opts.backfillCutoff)) return "skipped";
        const id = nextId++;
        const t = now();
        const row: PostRow = {
          id,
          account_id: account.id,
          person_id: account.person_id,
          platform: account.platform,
          external_id: raw.external_id,
          url: raw.url,
          posted_at: raw.posted_at ? new Date(raw.posted_at) : null,
          text: raw.text,
          transcript: null,
          media: structuredClone(raw.media),
          metrics: structuredClone(raw.metrics),
          archive_url: null,
          content_hash: contentHash(raw.text, null),
          edited_at: null,
          deleted_at: null,
          source: "collector",
          status: "new",
          error: null,
          attempts: 0,
          followers: account.followers,
        };
        rows.set(id, { row, createdAt: t, updatedAt: t });
        return "inserted";
      }
      const { edited, hash } = detectEdit(cur.row, raw.text);
      const metrics = { ...cur.row.metrics, ...structuredClone(raw.metrics) };
      const metricsChanged = JSON.stringify(metrics) !== JSON.stringify(cur.row.metrics);
      if (edited) {
        Object.assign(cur.row, { text: raw.text, content_hash: hash, metrics, edited_at: new Date(now()), status: "new", attempts: 0, error: null });
        cur.updatedAt = now();
        return "edited";
      }
      if (!metricsChanged) return "unchanged";
      cur.row.metrics = metrics;
      cur.updatedAt = now();
      return "updated";
    },

    async listPublished() {
      return [...rows.values()].filter((s) => published.has(s.row.id) && !s.row.deleted_at).map((s) => ({ id: s.row.id, url: s.row.url, platform: s.row.platform }));
    },

    async markDeleted(id) {
      const s = rows.get(id);
      if (!s || s.row.deleted_at) return;
      s.row.deleted_at = new Date(now());
      s.updatedAt = now();
    },

    async setArchiveUrl(id, url) {
      const s = rows.get(id);
      if (!s || s.row.archive_url !== null) return;
      s.row.archive_url = url;
      s.updatedAt = now();
    },

    async listUnarchived(windowDays, limit) {
      const since = now() - windowDays * 86_400_000;
      return [...rows.values()]
        .filter(({ row, createdAt }) => row.archive_url === null && !row.deleted_at && row.status !== "ignored" && createdAt > since)
        .map(({ row, createdAt }) => ({ id: row.id, url: row.url, published: published.has(row.id), created_at: new Date(createdAt) }))
        .sort((a, b) => Number(b.published) - Number(a.published) || b.created_at.getTime() - a.created_at.getTime() || a.id - b.id)
        .slice(0, limit);
    },
  };
}
