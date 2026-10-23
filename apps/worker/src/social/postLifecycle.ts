// PostLifecycle: o seam do resto da vida do post (coleta, edição, apagado e arquivo), ao lado do PostStore. Dois adapters, presos
// ao mesmo teste de contrato (postLifecycle.test.ts): o Postgres daqui (produção) e o em memória de postStore.memory.ts (testes).
import type { PostMetrics } from "@debate/shared";
import { withRetry } from "../retry.ts";
import { isBeforeCutoff } from "./cutoff.ts";
import { q, tx } from "./sql.ts";
import { contentHash } from "./text.ts";
import type { AccountRow, RawPost } from "./types.ts";

/** O texto mudou? O hash guardado cobre texto + transcrição; a transcrição guardada não muda numa nova coleta. */
export function detectEdit(existing: { content_hash: string | null; transcript: string | null }, newText: string): { edited: boolean; hash: string } {
  const hash = contentHash(newText, existing.transcript);
  return { edited: existing.content_hash !== null && existing.content_hash !== hash, hash };
}

export type UpsertResult = "inserted" | "updated" | "edited" | "unchanged" | "skipped";

export interface UnarchivedPost {
  id: number;
  url: string;
  /** tem ocorrência em checagem publicada */
  published: boolean;
  created_at: Date;
}

export interface PostLifecycle {
  /**
   * Entra um post coletado. Post novo anterior ao corte: `skipped` (o corte vale só para o novo; os da redação entram por outro
   * caminho e nunca passam por aqui). Repetido: as métricas novas se juntam às gravadas (`updated`, só se algo muda).
   * Texto diferente é uma edição (`edited`): grava texto, hash e métricas, marca `edited_at` e devolve o post a `new` com 0 tentativas
   * e sem erro, de qualquer status: é uma escrita forçada, e o compare-and-set do PostStore faz o passo em andamento desistir.
   * Não mexe em arquivo, transcrição, apagado nem mídia. A métrica junta contra a linha atual, sem perder um patch da fila.
   */
  upsert(account: AccountRow, raw: RawPost, opts: { backfillCutoff: Date }): Promise<UpsertResult>;
  /** Posts não apagados com ocorrência em checagem publicada, para a verificação de apagamento. */
  listPublished(): Promise<{ id: number; url: string; platform: string }[]>;
  /** Marca `deleted_at` uma vez: a primeira marca vence. */
  markDeleted(id: number): Promise<void>;
  /** Grava a cópia arquivada confirmada (só se ainda não há uma: a primeira vence). */
  setArchiveUrl(id: number, url: string): Promise<void>;
  /**
   * Posts sem cópia arquivada, coletados nos últimos `windowDays` dias (não apagados nem ignorados), os de checagem publicada
   * primeiro e depois os mais recentes.
   */
  listUnarchived(windowDays: number, limit: number): Promise<UnarchivedPost[]>;
}

/** Adapter Postgres (o banco de DATABASE_URL, pelo pool de ../db.ts). */
export function createPgPostLifecycle(): PostLifecycle {
  return {
    async upsert(account, raw, opts) {
      // FOR NO KEY UPDATE: a linha lida é a atual até o fim da transação (as métricas juntam contra ela e um patch da fila espera),
      // sem barrar o FOR KEY SHARE das ocorrências que apontam para o post. Com retentativa, como o q(): a transação desfaz tudo
      // e o upsert é idempotente.
      return withRetry(() => tx(async (c) => {
        const ex = await c.query<{ id: number; transcript: string | null; content_hash: string | null; metrics: PostMetrics }>(
          "SELECT id, transcript, content_hash, metrics FROM social_posts WHERE platform = $1 AND external_id = $2 FOR NO KEY UPDATE",
          [account.platform, raw.external_id],
        );
        const cur = ex.rows[0];
        if (!cur) {
          // o corte vale para todo post novo do coletor (os da redação entram por outro caminho e nunca passam por aqui)
          if (isBeforeCutoff(raw.posted_at, opts.backfillCutoff)) return "skipped" as const;
          const r = await c.query(
            `INSERT INTO social_posts (account_id, person_id, platform, external_id, url, posted_at, text, media, metrics, content_hash, source, status)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9::jsonb,$10,'collector','new') ON CONFLICT (platform, external_id) DO NOTHING`,
            [account.id, account.person_id, account.platform, raw.external_id, raw.url, raw.posted_at, raw.text, JSON.stringify(raw.media), JSON.stringify(raw.metrics), contentHash(raw.text, null)],
          );
          return (r.rowCount ?? 0) > 0 ? ("inserted" as const) : ("unchanged" as const);
        }
        const { edited, hash } = detectEdit(cur, raw.text);
        const metrics = { ...cur.metrics, ...raw.metrics };
        const metricsChanged = JSON.stringify(metrics) !== JSON.stringify(cur.metrics);
        if (edited) {
          await c.query(
            `UPDATE social_posts SET text = $2, content_hash = $3, metrics = $4::jsonb, edited_at = now(), status = 'new', attempts = 0, error = NULL WHERE id = $1`,
            [cur.id, raw.text, hash, JSON.stringify(metrics)],
          );
          return "edited" as const;
        }
        if (!metricsChanged) return "unchanged" as const;
        await c.query("UPDATE social_posts SET metrics = $2::jsonb WHERE id = $1", [cur.id, JSON.stringify(metrics)]);
        return "updated" as const;
      }), { label: "redes/db" });
    },

    async listPublished() {
      const r = await q<{ id: number; url: string; platform: string }>(
        `SELECT DISTINCT p.id, p.url, p.platform FROM social_posts p JOIN claim_occurrences o ON o.post_id = p.id JOIN fact_checks f ON f.id = o.fact_check_id
          WHERE f.status = 'published' AND p.deleted_at IS NULL`,
      );
      return r.rows;
    },

    async markDeleted(id) {
      await q("UPDATE social_posts SET deleted_at = now() WHERE id = $1 AND deleted_at IS NULL", [id]);
    },

    async setArchiveUrl(id, url) {
      await q("UPDATE social_posts SET archive_url = $2 WHERE id = $1 AND archive_url IS NULL", [id, url]);
    },

    async listUnarchived(windowDays, limit) {
      const r = await q<UnarchivedPost>(
        `SELECT p.id, p.url, p.created_at,
                EXISTS (SELECT 1 FROM claim_occurrences o JOIN fact_checks f ON f.id = o.fact_check_id WHERE o.post_id = p.id AND f.status = 'published') AS published
           FROM social_posts p
          WHERE p.archive_url IS NULL AND p.deleted_at IS NULL AND p.status <> 'ignored'
            AND p.created_at > now() - make_interval(days => $1::int)
          ORDER BY published DESC, p.created_at DESC, p.id LIMIT $2`,
        [windowDays, limit],
      );
      return r.rows;
    },
  };
}
