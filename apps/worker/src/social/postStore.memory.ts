// Adapter em memória do PostStore, só para testes. Segue o mesmo contrato do Postgres (postStore.test.ts).
import { RETRY_BACKOFF_S, WORKABLE_STATUSES, type PostPatch, type PostStore } from "./postStore.ts";
import type { PostRow } from "./types.ts";

interface Stored {
  row: PostRow;
  createdAt: number;
  updatedAt: number;
}

export interface MemoryPostStore extends PostStore {
  /** Põe um post na tabela (id sequencial quando omitido) e devolve a linha gravada. */
  insert(post: Partial<PostRow> & Pick<PostRow, "person_id" | "url">): PostRow;
  /** A linha como está agora (cópia), ou undefined. */
  get(id: number): PostRow | undefined;
  /** Recua a última mudança do post em `seconds` (a espera depois de uma falha conta dela). */
  age(id: number, seconds: number): void;
  addPerson(id: string, name: string, role: string | null): void;
}

const clone = (r: PostRow): PostRow => structuredClone(r);

export function createMemoryPostStore(o: { now?: () => number } = {}): MemoryPostStore {
  const now = o.now ?? Date.now;
  const rows = new Map<number, Stored>();
  const people = new Map<string, { name: string; role: string | null }>();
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
  };
}
