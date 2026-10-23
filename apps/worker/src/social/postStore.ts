// PostStore: o seam entre a fila de posts e o banco. Dois adapters, presos ao mesmo teste de contrato (postStore.test.ts):
// o Postgres daqui (produção) e o em memória de postStore.memory.ts (testes).
import type { PostMedia, PostMetrics, PostStatus } from "@debate/shared";
import { q } from "./sql.ts";
import type { PostRow } from "./types.ts";

export interface PostPatch {
  status?: PostStatus;
  text?: string;
  transcript?: string | null;
  media?: PostMedia[];
  metrics?: PostMetrics;
  posted_at?: string | null;
  archive_url?: string | null;
  content_hash?: string | null;
  error?: string | null;
  attempts?: number;
}

/** Status com trabalho a fazer: o resto (`done`, `error`, `ignored`) é final. */
export const WORKABLE_STATUSES: readonly PostStatus[] = ["new", "fetching", "transcribing", "extracting"];

/** Quanto um post que falhou espera por tentativa antes de voltar à fila. */
export const RETRY_BACKOFF_S = 30;

export interface PostStore {
  /**
   * Posts com trabalho a fazer, os enviados pela redação primeiro e depois os mais antigos. Um post que falhou espera
   * `RETRY_BACKOFF_S × tentativas` desde a última mudança. `excludeIds`: posts esperando o fim de uma transmissão.
   */
  listWorkable(limit: number, excludeIds: readonly number[]): Promise<PostRow[]>;
  /** Grava só se o post ainda está em `from` (outra coleta pode tê-lo devolvido a `new`). false = mudou no meio. */
  patch(id: number, from: PostStatus, patch: PostPatch): Promise<boolean>;
  /** O post ainda está no passo e com o conteúdo com que a extração começou? (uma edição no meio invalida o resultado) */
  isCurrent(id: number, status: PostStatus, hash: string | null): Promise<boolean>;
  /** "Candidato a presidente Fulano": como o modelo é informado de quem publicou. Sem a pessoa, o próprio id. */
  personLabel(personId: string): Promise<string>;
}

const POST_COLS =
  "p.id, p.account_id, p.person_id, p.platform, p.external_id, p.url, p.posted_at, p.text, p.transcript, p.media, p.metrics, p.archive_url, p.content_hash, p.edited_at, p.deleted_at, p.source, p.status, p.error, p.attempts, a.followers";

const JSON_COLS = new Set(["media", "metrics"]);

/** Adapter Postgres (o banco de DATABASE_URL, pelo pool de ../db.ts). */
export function createPgPostStore(): PostStore {
  const labels = new Map<string, string>();
  return {
    async listWorkable(limit, excludeIds) {
      const r = await q<PostRow>(
        `SELECT ${POST_COLS} FROM social_posts p LEFT JOIN social_accounts a ON a.id = p.account_id
          WHERE p.status = ANY($3::text[])
            AND (p.attempts = 0 OR p.updated_at < now() - make_interval(secs => p.attempts * $4::int))
            AND NOT (p.id = ANY($2::int[]))
          ORDER BY (p.source = 'editor') DESC, p.created_at, p.id LIMIT $1`,
        [limit, excludeIds, WORKABLE_STATUSES, RETRY_BACKOFF_S],
      );
      return r.rows;
    },

    async patch(id, from, patch) {
      const keys = Object.keys(patch) as (keyof PostPatch)[];
      if (!keys.length) return true;
      const sets = keys.map((k, i) => `${k} = $${i + 3}${JSON_COLS.has(k) ? "::jsonb" : ""}`);
      const vals = keys.map((k) => (JSON_COLS.has(k) ? JSON.stringify(patch[k]) : patch[k]));
      const r = await q(`UPDATE social_posts SET ${sets.join(", ")} WHERE id = $1 AND status = $2`, [id, from, ...vals]);
      return (r.rowCount ?? 0) > 0;
    },

    async isCurrent(id, status, hash) {
      const r = await q("SELECT 1 FROM social_posts WHERE id = $1 AND status = $2 AND content_hash IS NOT DISTINCT FROM $3", [id, status, hash]);
      return r.rows.length > 0;
    },

    async personLabel(personId) {
      const hit = labels.get(personId);
      if (hit) return hit;
      const r = await q<{ name: string; role: string | null }>("SELECT name, role FROM people WHERE id = $1", [personId]);
      const row = r.rows[0];
      const label = row ? `${row.role ?? "Figura pública"} ${row.name}` : personId;
      labels.set(personId, label);
      return label;
    },
  };
}
