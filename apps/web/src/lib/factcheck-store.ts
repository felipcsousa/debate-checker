// FactCheckStore: o seam entre o ciclo da checagem e o banco, uma unidade de trabalho por transação. Dois adapters, presos ao
// mesmo teste de contrato (factcheck-store.test.ts): o Postgres daqui (produção) e o em memória de factcheck-store.memory.ts.
import { createHash } from "node:crypto";
import type { PoolClient } from "pg";
import { videoSeconds, type FactCheck, type FactCheckEvent, type Person } from "@debate/shared";
import { query, withClient } from "./db";
import { stable, type FlowSet } from "./factcheck-flow";

export type FactCheckRow = Record<string, unknown>;

export interface DeskOccurrence {
  id: number;
  quote: string;
  said_at: string | null;
  match_score: number | null;
  platform: string | null;
  url: string | null;
  text: string | null;
  transcript: string | null;
  archive_url: string | null;
  metrics: Record<string, unknown> | null;
  media: unknown[] | null;
  posted_at: string | null;
  deleted_at: string | null;
  edited_at: string | null;
  debate_slug: string | null;
  debate_title: string | null;
  /** Id da fala no debate; o link da mesa é /d/<slug>?c=<id>. */
  debate_claim_id: number | null;
  /** Posição da fala no vídeo do debate, em segundos. */
  debate_seconds: number | null;
}

export interface Detail {
  fact_check: FactCheck;
  /** Impressão digital das colunas editoriais. O cliente a devolve em `base`; só mudança nelas conta como conflito. */
  editorial_hash: string;
  person: Pick<Person, "id" | "name" | "party" | "color" | "photo_url"> | null;
  occurrences: DeskOccurrence[];
  events: FactCheckEvent[];
}

/**
 * Hash das colunas que a redação edita ou que decidem quem pode agir (claim, topic, verdict, headline,
 * explanation, sources, assignee, reviewer, status). Mexer só em ai_*, priority, checkworthiness ou harm
 * (o worker faz isso o tempo todo) não muda o hash, então não vira 409.
 */
export function editorialHash(r: FactCheckRow): string {
  const cols = ["claim", "topic", "verdict", "headline", "explanation", "sources", "assignee", "reviewer", "status"];
  return createHash("sha1")
    .update(stable(cols.map((k) => r[k] ?? null)))
    .digest("hex");
}

/** Colunas de texto/estado que uma transição grava (`sources` à parte, por ser jsonb). */
export const SET_COLS = ["status", "assignee", "reviewer", "discard_reason", "ai_status", "ai_error", "claim", "topic", "verdict", "headline", "explanation"] as const;

/** O que uma ação grava na checagem: as colunas da transição mais o que só a unidade de trabalho decide (slug, published_at). */
export interface EditorialUpdate {
  set: FlowSet;
  slug?: string;
  /** published_at = COALESCE(published_at, now()): grava na primeira publicação e nunca regrava. */
  stampPublishedAt?: boolean;
}

export interface EventInput {
  kind: string;
  note: string | null;
  diff: unknown;
  public: boolean;
}

/** As operações de uma unidade de trabalho. Tudo o que se lê ou grava aqui vale ou some junto (commit/rollback). */
export interface FactCheckTx {
  /** Trava e lê as checagens pedidas, em ordem de id (a mesma ordem em todo lugar evita deadlock). Quem não existe fica de fora. */
  lock(ids: readonly number[]): Promise<FactCheckRow[]>;
  countOccurrences(id: number): Promise<number>;
  /** Slugs que colidem com `base`: ele mesmo e os `base-N`. */
  takenSlugs(base: string): Promise<string[]>;
  update(id: number, u: EditorialUpdate): Promise<void>;
  insertEvent(id: number, actor: string, ev: EventInput): Promise<void>;
  /** Passa as ocorrências de `from` para `to`; devolve quantas. */
  moveOccurrences(from: number, to: number): Promise<number>;
  /** priority = GREATEST(priority, atLeast). */
  raisePriority(id: number, atLeast: number): Promise<void>;
  detail(id: number): Promise<Detail | null>;
}

export interface FactCheckStore {
  /**
   * Roda `fn` numa unidade de trabalho: confirma se ela termina, desfaz tudo se lança (e relança). Um erro com `code`
   * "23505" (slug repetido) é o que o chamador espera para tentar de novo.
   */
  run<T>(fn: (tx: FactCheckTx) => Promise<T>): Promise<T>;
  /** O estado já confirmado, fora de qualquer unidade de trabalho (o `current` de um 409). */
  detail(id: number): Promise<Detail | null>;
}

// ---------------------------------------------------------------------------
// Postgres
// ---------------------------------------------------------------------------

type Run = <T extends FactCheckRow>(text: string, params: unknown[]) => Promise<T[]>;

async function loadDetail(id: number, run: Run): Promise<Detail | null> {
  const fcs = await run(`SELECT * FROM fact_checks WHERE id = $1`, [id]);
  if (!fcs[0]) return null;
  const fc = fcs[0] as unknown as FactCheck;
  const people = fc.person_id ? await run(`SELECT id, name, party, color, photo_url FROM people WHERE id = $1`, [fc.person_id]) : [];
  const occ = await run(
    `SELECT o.id, o.quote, o.said_at, o.match_score,
            COALESCE(sp.platform, CASE WHEN o.debate_claim_id IS NOT NULL THEN 'debate' END) AS platform,
            sp.url, sp.text, sp.transcript, sp.archive_url, sp.metrics, sp.media,
            COALESCE(sp.posted_at, o.said_at) AS posted_at, sp.deleted_at, sp.edited_at,
            o.debate_claim_id, d.slug AS debate_slug, d.title AS debate_title, d.offset_s, cl.start_ms
     FROM claim_occurrences o
     LEFT JOIN social_posts sp ON sp.id = o.post_id
     LEFT JOIN claims cl ON cl.id = o.debate_claim_id
     LEFT JOIN debates d ON d.id = cl.debate_id
     WHERE o.fact_check_id = $1
     ORDER BY COALESCE(sp.posted_at, o.said_at, o.created_at), o.id`,
    [id],
  );
  const events = await run(`SELECT * FROM fact_check_events WHERE fact_check_id = $1 ORDER BY id DESC`, [id]);
  return {
    fact_check: fc,
    editorial_hash: editorialHash(fcs[0]),
    person: (people[0] as Detail["person"]) ?? null,
    occurrences: occ.map((r) => {
      const { offset_s, start_ms, ...rest } = r as FactCheckRow & { offset_s: number | null; start_ms: number | null };
      return {
        ...(rest as unknown as DeskOccurrence),
        debate_seconds: start_ms != null ? videoSeconds(Number(start_ms), { offset_s: Number(offset_s ?? 0) }) : null,
      };
    }),
    events: events as unknown as FactCheckEvent[],
  };
}

function pgTx(c: PoolClient): FactCheckTx {
  const run: Run = (text, params) => c.query(text, params).then((r) => r.rows);
  return {
    async lock(ids) {
      return run(`SELECT * FROM fact_checks WHERE id = ANY($1::int[]) ORDER BY id FOR UPDATE`, [ids]);
    },

    async countOccurrences(id) {
      const rows = await run<{ n: number }>(`SELECT count(*) AS n FROM claim_occurrences WHERE fact_check_id = $1`, [id]);
      return Number(rows[0].n);
    },

    async takenSlugs(base) {
      const rows = await run<{ slug: string }>(`SELECT slug FROM fact_checks WHERE slug = $1 OR slug LIKE $2 ESCAPE '\\'`, [
        base,
        `${base.replace(/[\\%_]/g, (m) => `\\${m}`)}-%`,
      ]);
      return rows.map((r) => r.slug);
    },

    async update(id, { set, slug, stampPublishedAt }) {
      const sets: string[] = [];
      const vals: unknown[] = [];
      const cols = set as FlowSet & Record<string, unknown>;
      for (const col of SET_COLS) {
        if (col in cols) {
          vals.push(cols[col]);
          sets.push(`${col} = $${vals.length}`);
        }
      }
      if (set.sources !== undefined) {
        vals.push(JSON.stringify(set.sources));
        sets.push(`sources = $${vals.length}::jsonb`);
      }
      if (slug !== undefined) {
        vals.push(slug);
        sets.push(`slug = $${vals.length}`);
      }
      if (stampPublishedAt) sets.push(`published_at = COALESCE(published_at, now())`);
      if (!sets.length) return;
      vals.push(id);
      await c.query(`UPDATE fact_checks SET ${sets.join(", ")} WHERE id = $${vals.length}`, vals);
    },

    async insertEvent(id, actor, ev) {
      await c.query(`INSERT INTO fact_check_events (fact_check_id, actor, kind, note, diff, public) VALUES ($1, $2, $3, $4, $5::jsonb, $6)`, [
        id,
        actor,
        ev.kind,
        ev.note,
        ev.diff == null ? null : JSON.stringify(ev.diff),
        ev.public,
      ]);
    },

    async moveOccurrences(from, to) {
      const moved = await c.query(`UPDATE claim_occurrences SET fact_check_id = $1 WHERE fact_check_id = $2`, [to, from]);
      return moved.rowCount ?? 0;
    },

    async raisePriority(id, atLeast) {
      await c.query(`UPDATE fact_checks SET priority = GREATEST(priority, $2) WHERE id = $1`, [id, atLeast]);
    },

    detail: (id) => loadDetail(id, run),
  };
}

/** Adapter Postgres (o banco de DATABASE_URL, pelo pool de ./db.ts). Dono do BEGIN/COMMIT/ROLLBACK. */
export function createPgFactCheckStore(): FactCheckStore {
  return {
    run(fn) {
      return withClient(async (c) => {
        await c.query("BEGIN");
        try {
          const result = await fn(pgTx(c));
          await c.query("COMMIT");
          return result;
        } catch (e) {
          await c.query("ROLLBACK").catch(() => {});
          throw e;
        }
      });
    },

    detail: (id) => loadDetail(id, (text, params) => query(text, params)),
  };
}
