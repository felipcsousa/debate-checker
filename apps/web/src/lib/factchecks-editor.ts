/**
 * Acesso a dados da redação: fila, mesa de checagem, transições, junção e painel.
 * As regras de negócio moram em factcheck-flow.ts (pura); aqui só se lê, trava, grava e registra o evento.
 */
import { createHash } from "node:crypto";
import type { PoolClient } from "pg";
import {
  FACT_STATUSES,
  PLATFORMS,
  videoSeconds,
  type FactCheck,
  type FactCheckEvent,
  type FactStatus,
  type Person,
} from "@debate/shared";
import { withClient, query } from "./db";
import {
  REV_REQUIRED,
  ownsCheck,
  pickSlug,
  slugifyTitle,
  stable,
  transition,
  type Actor,
  type FactAction,
  type FlowSet,
  type FlowState,
} from "./factcheck-flow";

type Row = Record<string, unknown>;

// ---------------------------------------------------------------------------
// Fila
// ---------------------------------------------------------------------------

export interface QueueFilters {
  status?: FactStatus;
  person?: string;
  platform?: string;
  topic?: string;
  q?: string;
  /** Nome do editor, para "só minhas" (assignee ou reviewer). */
  mine?: string;
  sinceRev?: number;
  limit?: number;
}

export interface QueueCard extends FactCheck {
  person_name: string | null;
  person_color: string | null;
  occurrence_count: number;
  lead: {
    quote: string;
    platform: string | null;
    url: string | null;
    post_text: string | null;
    posted_at: string | null;
    metrics: Record<string, unknown> | null;
    debate_slug: string | null;
  } | null;
}

const escLike = (s: string) => s.replace(/[\\%_]/g, (c) => `\\${c}`);

/** WHERE comum a lista e contadores (tudo menos o status). */
function sharedWhere(f: QueueFilters, params: unknown[]): string[] {
  const where: string[] = [];
  const p = (v: unknown) => {
    params.push(v);
    return `$${params.length}`;
  };
  if (f.person) where.push(`fc.person_id = ${p(f.person)}`);
  if (f.topic) where.push(`fc.topic = ${p(f.topic)}`);
  if (f.mine) {
    const ph = p(f.mine);
    where.push(`(fc.assignee = ${ph} OR fc.reviewer = ${ph})`);
  }
  if (f.q) {
    const like = `%${escLike(f.q)}%`;
    const ph = p(like);
    where.push(`(fc.claim ILIKE ${ph} OR fc.headline ILIKE ${ph} OR fc.topic ILIKE ${ph} OR CAST(fc.id AS text) = ${p(f.q.replace(/^#/, ""))})`);
  }
  if (f.platform) {
    const ph = p(f.platform);
    where.push(
      `EXISTS (SELECT 1 FROM claim_occurrences o LEFT JOIN social_posts sp ON sp.id = o.post_id
               WHERE o.fact_check_id = fc.id AND (${ph} = COALESCE(sp.platform, CASE WHEN o.debate_claim_id IS NOT NULL THEN 'debate' END)))`,
    );
  }
  return where;
}

export function parseQueueFilters(sp: URLSearchParams, who: Actor): QueueFilters {
  const status = sp.get("status");
  const platform = sp.get("platform");
  const since = Number(sp.get("since_rev"));
  const lim = Number(sp.get("limit"));
  const s = (k: string, max = 120) => {
    const v = sp.get(k)?.trim();
    return v ? v.slice(0, max) : undefined;
  };
  return {
    status: status && (FACT_STATUSES as readonly string[]).includes(status) ? (status as FactStatus) : undefined,
    person: s("person", 40),
    topic: s("topic", 60),
    q: s("q", 100),
    platform: platform && ([...PLATFORMS, "debate"] as string[]).includes(platform) ? platform : undefined,
    mine: sp.get("mine") === "1" ? who.name : undefined,
    sinceRev: Number.isFinite(since) && since > 0 ? Math.floor(since) : undefined,
    limit: Number.isFinite(lim) && lim > 0 ? Math.min(Math.floor(lim), 200) : 100,
  };
}

const LEAD_JOIN = `
  LEFT JOIN LATERAL (
    SELECT o.quote, COALESCE(sp.platform, CASE WHEN o.debate_claim_id IS NOT NULL THEN 'debate' END) AS platform,
           sp.url, sp.text AS post_text, COALESCE(sp.posted_at, o.said_at) AS posted_at, sp.metrics, d.slug AS debate_slug
    FROM claim_occurrences o
    LEFT JOIN social_posts sp ON sp.id = o.post_id
    LEFT JOIN claims c ON c.id = o.debate_claim_id
    LEFT JOIN debates d ON d.id = c.debate_id
    WHERE o.fact_check_id = fc.id ORDER BY o.id LIMIT 1
  ) lead ON true`;

export async function listQueue(f: QueueFilters) {
  // Lido antes da lista: o que mudar entre as duas leituras entra na próxima volta do delta, nunca se perde.
  const meta = await query<{ max_rev: number }>(`SELECT COALESCE(max(rev), 0) AS max_rev FROM fact_checks`);
  const params: unknown[] = [];
  const where = sharedWhere(f, params);
  const listWhere = [...where];
  if (f.sinceRev !== undefined) {
    params.push(f.sinceRev);
    listWhere.push(`fc.rev > $${params.length}`);
  } else if (f.status) {
    params.push(f.status);
    listWhere.push(`fc.status = $${params.length}`);
  }
  const order =
    f.sinceRev !== undefined
      ? "fc.rev ASC"
      : f.status === "published"
        ? "fc.published_at DESC NULLS LAST, fc.id DESC"
        : f.status === "discarded"
          ? "fc.updated_at DESC"
          : "fc.priority DESC, fc.created_at ASC";
  params.push(f.limit ?? 100);
  const items = await query<Row>(
    `SELECT fc.*, p.name AS person_name, p.color AS person_color,
            (SELECT count(*) FROM claim_occurrences o WHERE o.fact_check_id = fc.id) AS occurrence_count,
            CASE WHEN lead.quote IS NULL THEN NULL ELSE to_jsonb(lead) END AS lead
     FROM fact_checks fc
     LEFT JOIN people p ON p.id = fc.person_id
     ${LEAD_JOIN}
     ${listWhere.length ? `WHERE ${listWhere.join(" AND ")}` : ""}
     ORDER BY ${order}
     LIMIT $${params.length}`,
    params,
  );

  const cParams: unknown[] = [];
  const cWhere = sharedWhere(f, cParams);
  const countRows = await query<{ status: string; n: number }>(
    `SELECT fc.status, count(*) AS n FROM fact_checks fc ${cWhere.length ? `WHERE ${cWhere.join(" AND ")}` : ""} GROUP BY fc.status`,
    cParams,
  );
  const counts = Object.fromEntries(FACT_STATUSES.map((s) => [s, 0])) as Record<FactStatus, number>;
  for (const r of countRows) counts[r.status as FactStatus] = Number(r.n);

  const limit = f.limit ?? 100;
  // Delta que bateu no limite: o cliente só viu até o maior rev devolvido; o resto vem na próxima volta.
  const truncated = f.sinceRev !== undefined && items.length >= limit;
  const maxRev = truncated ? Number((items[items.length - 1] as Row).rev) : Number(meta[0].max_rev);
  const result: { items: QueueCard[]; counts: Record<FactStatus, number>; max_rev: number; topics?: string[] } = {
    items: items as unknown as QueueCard[],
    counts,
    max_rev: maxRev,
  };
  if (f.sinceRev === undefined) {
    const topics = await query<{ topic: string }>(`SELECT DISTINCT topic FROM fact_checks WHERE topic IS NOT NULL ORDER BY topic`);
    result.topics = topics.map((t) => t.topic);
  }
  return result;
}

// ---------------------------------------------------------------------------
// Mesa de checagem
// ---------------------------------------------------------------------------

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
export function editorialHash(r: Row): string {
  const cols = ["claim", "topic", "verdict", "headline", "explanation", "sources", "assignee", "reviewer", "status"];
  return createHash("sha1")
    .update(stable(cols.map((k) => r[k] ?? null)))
    .digest("hex");
}

export async function getDetail(id: number, c?: PoolClient): Promise<Detail | null> {
  const run = <T extends Row>(text: string, params: unknown[]) => (c ? c.query<T>(text, params).then((r) => r.rows) : query<T>(text, params));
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
      const { offset_s, start_ms, ...rest } = r as Row & { offset_s: number | null; start_ms: number | null };
      return {
        ...(rest as unknown as DeskOccurrence),
        debate_seconds: start_ms != null ? videoSeconds(Number(start_ms), { offset_s: Number(offset_s ?? 0) }) : null,
      };
    }),
    events: events as unknown as FactCheckEvent[],
  };
}

// ---------------------------------------------------------------------------
// Transições
// ---------------------------------------------------------------------------

export type ActionResult =
  | { ok: true; detail: Detail }
  | { ok: false; status: number; error: string; current?: Detail | null };

const SET_COLS = ["status", "assignee", "reviewer", "discard_reason", "ai_status", "ai_error", "claim", "topic", "verdict", "headline", "explanation"] as const;

function rowToState(r: Row): FlowState {
  return {
    status: r.status as FactStatus,
    assignee: (r.assignee as string | null) ?? null,
    reviewer: (r.reviewer as string | null) ?? null,
    claim: r.claim as string,
    topic: (r.topic as string | null) ?? null,
    verdict: (r.verdict as FlowState["verdict"]) ?? null,
    headline: (r.headline as string | null) ?? null,
    explanation: (r.explanation as string | null) ?? null,
    sources: (r.sources as FlowState["sources"]) ?? [],
  };
}

async function uniqueSlug(c: PoolClient, id: number, headline: string | null): Promise<string> {
  const base = slugifyTitle(headline ?? "") || `checagem-${id}`;
  const { rows } = await c.query<{ slug: string }>(
    `SELECT slug FROM fact_checks WHERE slug = $1 OR slug LIKE $2 ESCAPE '\\'`,
    [base, `${base.replace(/[\\%_]/g, (m) => `\\${m}`)}-%`],
  );
  return pickSlug(base, new Set(rows.map((r) => r.slug)));
}

async function insertEvent(c: PoolClient, fcId: number, actor: string, ev: { kind: string; note: string | null; diff: unknown; public: boolean }) {
  await c.query(`INSERT INTO fact_check_events (fact_check_id, actor, kind, note, diff, public) VALUES ($1, $2, $3, $4, $5::jsonb, $6)`, [
    fcId,
    actor,
    ev.kind,
    ev.note,
    ev.diff == null ? null : JSON.stringify(ev.diff),
    ev.public,
  ]);
}

export async function applyAction(
  id: number,
  action: FactAction,
  actor: Actor,
  body: { base?: unknown; fields?: unknown; note?: unknown },
): Promise<ActionResult> {
  let base: string | undefined;
  if (body.base !== undefined && body.base !== null) {
    if (typeof body.base !== "string" || !/^[0-9a-f]{40}$/.test(body.base)) return { ok: false, status: 400, error: "base inválida." };
    base = body.base;
  } else if (REV_REQUIRED.has(action)) {
    return { ok: false, status: 400, error: "Informe a base (editorial_hash) da versão que você leu." };
  }

  for (let attempt = 0; ; attempt++) {
    try {
      return await withClient((c) => runAction(c, id, action, actor, base, body));
    } catch (e) {
      // Duas publicações simultâneas escolheram o mesmo slug: tenta de novo com a lista atualizada.
      if ((e as { code?: string }).code === "23505" && action === "publish" && attempt < 3) continue;
      throw e;
    }
  }
}

async function runAction(
  c: PoolClient,
  id: number,
  action: FactAction,
  actor: Actor,
  base: string | undefined,
  body: { fields?: unknown; note?: unknown },
): Promise<ActionResult> {
  await c.query("BEGIN");
  try {
    const { rows } = await c.query<Row>(`SELECT * FROM fact_checks WHERE id = $1 FOR UPDATE`, [id]);
    const row = rows[0];
    if (!row) {
      await c.query("ROLLBACK");
      return { ok: false, status: 404, error: "Checagem não encontrada." };
    }
    // Conflito só se mudou algo editorial. O 409 vale para as ações de REV_REQUIRED; as demais conferem o estado na transição.
    if (base !== undefined && REV_REQUIRED.has(action) && editorialHash(row) !== base) {
      await c.query("ROLLBACK");
      return {
        ok: false,
        status: 409,
        error: "Outra pessoa alterou esta checagem antes de você. Nada foi sobrescrito.",
        current: await getDetail(id),
      };
    }
    if (action === "reopen" && row.status === "discarded") {
      const { rows: occ } = await c.query<{ n: number }>(`SELECT count(*) AS n FROM claim_occurrences WHERE fact_check_id = $1`, [id]);
      if (Number(occ[0].n) === 0) {
        await c.query("ROLLBACK");
        return { ok: false, status: 422, error: "Não dá para reabrir: a checagem não tem nenhuma ocorrência." };
      }
    }
    const result = transition(rowToState(row), action, actor, { fields: body.fields, note: body.note });
    if (!result.ok) {
      await c.query("ROLLBACK");
      return { ok: false, status: result.status, error: result.error, current: result.status === 409 ? await getDetail(id) : undefined };
    }

    const sets: string[] = [];
    const vals: unknown[] = [];
    const set = result.set as FlowSet & Record<string, unknown>;
    for (const col of SET_COLS) {
      if (col in set) {
        vals.push(set[col]);
        sets.push(`${col} = $${vals.length}`);
      }
    }
    if (set.sources !== undefined) {
      vals.push(JSON.stringify(set.sources));
      sets.push(`sources = $${vals.length}::jsonb`);
    }
    if (result.needsSlug && !row.slug) {
      vals.push(await uniqueSlug(c, id, (set.headline as string | undefined) ?? (row.headline as string | null)));
      sets.push(`slug = $${vals.length}`);
    }
    if (result.setPublishedAt) sets.push(`published_at = COALESCE(published_at, now())`);
    if (sets.length) {
      vals.push(id);
      await c.query(`UPDATE fact_checks SET ${sets.join(", ")} WHERE id = $${vals.length}`, vals);
    }
    if (result.event) await insertEvent(c, id, actor.name, result.event);
    const detail = await getDetail(id, c);
    await c.query("COMMIT");
    return { ok: true, detail: detail! };
  } catch (e) {
    await c.query("ROLLBACK").catch(() => {});
    throw e;
  }
}

// ---------------------------------------------------------------------------
// Juntar com outra checagem
// ---------------------------------------------------------------------------

export async function mergeFactChecks(sourceId: number, targetId: number, actor: Actor): Promise<ActionResult> {
  if (sourceId === targetId) return { ok: false, status: 400, error: "Escolha outra checagem para juntar." };
  return withClient(async (c) => {
    await c.query("BEGIN");
    try {
      const { rows } = await c.query<Row>(`SELECT * FROM fact_checks WHERE id = ANY($1::int[]) ORDER BY id FOR UPDATE`, [[sourceId, targetId]]);
      const src = rows.find((r) => r.id === sourceId);
      const tgt = rows.find((r) => r.id === targetId);
      const fail = async (status: number, error: string): Promise<ActionResult> => {
        await c.query("ROLLBACK");
        return { ok: false, status, error, current: status === 409 ? await getDetail(sourceId) : undefined };
      };
      if (!src || !tgt) return fail(404, "Checagem não encontrada.");
      if (src.status !== "triage" && src.status !== "checking") return fail(409, "Só dá para juntar checagens em triagem ou em checagem.");
      if (src.status === "checking" && !ownsCheck({ assignee: src.assignee as string | null }, actor)) {
        return fail(403, `${src.assignee ?? "Outra pessoa"} está com esta checagem.`);
      }
      if (tgt.status === "discarded") return fail(409, "A checagem de destino foi descartada.");

      const moved = await c.query(`UPDATE claim_occurrences SET fact_check_id = $1 WHERE fact_check_id = $2`, [targetId, sourceId]);
      const n = moved.rowCount ?? 0;
      await c.query(
        `UPDATE fact_checks SET status = 'discarded', discard_reason = $2, assignee = NULL, reviewer = NULL WHERE id = $1`,
        [sourceId, `Juntada com a checagem #${targetId}`],
      );
      await c.query(`UPDATE fact_checks SET priority = GREATEST(priority, $2) WHERE id = $1`, [targetId, src.priority]);
      await insertEvent(c, sourceId, actor.name, {
        kind: "merged",
        note: `Juntada com a checagem #${targetId}: ${n} ocorrência(s) movida(s).`,
        diff: { into: targetId, moved: n },
        public: false,
      });
      await insertEvent(c, targetId, actor.name, {
        kind: "merged",
        note: `Recebeu ${n} ocorrência(s) da checagem #${sourceId}.`,
        diff: { from: sourceId, moved: n },
        public: false,
      });
      const detail = await getDetail(targetId, c);
      await c.query("COMMIT");
      return { ok: true, detail: detail! };
    } catch (e) {
      await c.query("ROLLBACK").catch(() => {});
      throw e;
    }
  });
}

// ---------------------------------------------------------------------------
// Painel
// ---------------------------------------------------------------------------

export interface Stats {
  published_today: number;
  /** Mediana (segundos) entre a captura do post e a publicação, nos últimos 30 dias. */
  median_capture_to_publish_s: number | null;
  by_status: Record<FactStatus, number>;
  /** Fatia (0..1) de checagens publicadas cujo veredito é igual ao ai_verdict; null sem amostra. */
  agreement: { rate: number | null; agree: number; total: number };
}

export async function getStats(): Promise<Stats> {
  const tz = `'America/Sao_Paulo'`;
  const [today, median, status, agree] = await Promise.all([
    query<{ n: number }>(
      `SELECT count(*) AS n FROM fact_checks WHERE status = 'published'
         AND published_at >= (date_trunc('day', now() AT TIME ZONE ${tz}) AT TIME ZONE ${tz})`,
    ),
    query<{ m: number | null }>(
      `SELECT percentile_cont(0.5) WITHIN GROUP (
                ORDER BY extract(epoch FROM (fc.published_at - COALESCE(cap.first_capture, fc.created_at)))) AS m
       FROM fact_checks fc
       LEFT JOIN LATERAL (
         SELECT min(sp.created_at) AS first_capture FROM claim_occurrences o JOIN social_posts sp ON sp.id = o.post_id WHERE o.fact_check_id = fc.id
       ) cap ON true
       WHERE fc.status = 'published' AND fc.published_at >= now() - interval '30 days'`,
    ),
    query<{ status: string; n: number }>(`SELECT status, count(*) AS n FROM fact_checks GROUP BY status`),
    query<{ total: number; agree: number }>(
      `SELECT count(*) FILTER (WHERE ai_verdict IS NOT NULL) AS total,
              count(*) FILTER (WHERE ai_verdict IS NOT NULL AND ai_verdict = verdict) AS agree
       FROM fact_checks WHERE status = 'published'`,
    ),
  ]);
  const by_status = Object.fromEntries(FACT_STATUSES.map((s) => [s, 0])) as Record<FactStatus, number>;
  for (const r of status) by_status[r.status as FactStatus] = Number(r.n);
  const total = Number(agree[0].total);
  const ag = Number(agree[0].agree);
  return {
    published_today: Number(today[0].n),
    median_capture_to_publish_s: median[0].m == null ? null : Math.round(Number(median[0].m)),
    by_status,
    agreement: { rate: total ? ag / total : null, agree: ag, total },
  };
}
