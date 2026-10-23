/**
 * Ciclo da checagem: fila, mesa, ações da redação (applyAction), junção (mergeFactChecks) e painel.
 * As regras moram em factcheck-flow.ts (puras); o que depende do banco (trava, gravação, evento, slug único) passa por um
 * FactCheckStore (factcheck-store.ts), que os testes trocam pelo adapter em memória. Fila e painel seguem em SQL direto.
 */
import { FACT_STATUSES, PLATFORMS, type FactCheck, type FactStatus } from "@debate/shared";
import { query } from "./db";
import {
  REV_REQUIRED,
  STALE_BASE,
  checkMerge,
  checkMergePair,
  checkReopen,
  parseBase,
  pickSlug,
  slugifyTitle,
  transition,
  type Actor,
  type AiDraft,
  type FactAction,
  type FlowState,
  type Rejection,
} from "./factcheck-flow";
import { createPgFactCheckStore, editorialHash, type Detail, type FactCheckRow, type FactCheckStore, type FactCheckTx } from "./factcheck-store";

type Row = FactCheckRow;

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
  /** A `base` que a junção devolve: a versão desta checagem que a fila mostrou. */
  editorial_hash: string;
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
    items: items.map((r) => ({ ...r, editorial_hash: editorialHash(r) })) as unknown as QueueCard[],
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

export { editorialHash, type DeskOccurrence, type Detail } from "./factcheck-store";

const defaultStore = createPgFactCheckStore();

export const getDetail = (id: number): Promise<Detail | null> => defaultStore.detail(id);

// ---------------------------------------------------------------------------
// Transições
// ---------------------------------------------------------------------------

export type ActionResult =
  | { ok: true; detail: Detail }
  | { ok: false; status: number; error: string; current?: Detail | null };

/** Recusa dentro da unidade de trabalho: lançar desfaz o que ela já gravou; quem chamou a transforma em ActionResult. */
class Rejected extends Error {
  constructor(readonly rejection: Rejection) {
    super(rejection.error);
  }
}

const reject = (r: Rejection): never => {
  throw new Rejected(r);
};

/** Fecha o resultado de uma unidade que recusou. O 409 leva a versão atual, lida depois do rollback. */
async function refused(store: FactCheckStore, e: Rejected, id: number): Promise<ActionResult> {
  const { status, error } = e.rejection;
  return { ok: false, status, error, current: status === 409 ? await store.detail(id) : undefined };
}

function rowToState(r: FactCheckRow): FlowState {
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
    ai: {
      status: (r.ai_status as AiDraft["status"] | undefined) ?? "pending",
      verdict: (r.ai_verdict as AiDraft["verdict"] | undefined) ?? null,
      explanation: (r.ai_explanation as string | null | undefined) ?? null,
      sources: (r.ai_sources as AiDraft["sources"] | undefined) ?? [],
      confidence: r.ai_confidence == null ? null : Number(r.ai_confidence),
      headline: (r.ai_headline as string | null | undefined) ?? null,
    },
  };
}

async function uniqueSlug(tx: FactCheckTx, id: number, headline: string | null): Promise<string> {
  const base = slugifyTitle(headline ?? "") || `checagem-${id}`;
  return pickSlug(base, new Set(await tx.takenSlugs(base)));
}

export async function applyAction(
  id: number,
  action: FactAction,
  actor: Actor,
  body: { base?: unknown; fields?: unknown; note?: unknown; draft?: unknown },
  store: FactCheckStore = defaultStore,
): Promise<ActionResult> {
  const parsed = parseBase(body.base, REV_REQUIRED.has(action));
  if (!parsed.ok) return { ok: false, status: 400, error: parsed.error };

  for (let attempt = 0; ; attempt++) {
    try {
      return await store.run((tx) => runAction(tx, id, action, actor, parsed.base, body));
    } catch (e) {
      if (e instanceof Rejected) return refused(store, e, id);
      // Duas publicações simultâneas escolheram o mesmo slug: tenta de novo com a lista atualizada.
      if ((e as { code?: string }).code === "23505" && (action === "publish" || action === "validate") && attempt < 3) continue;
      throw e;
    }
  }
}

async function runAction(
  tx: FactCheckTx,
  id: number,
  action: FactAction,
  actor: Actor,
  base: string | undefined,
  body: { fields?: unknown; note?: unknown; draft?: unknown },
): Promise<ActionResult> {
  const [row] = await tx.lock([id]);
  if (!row) return reject({ status: 404, error: "Checagem não encontrada." });
  // Conflito só se mudou algo editorial. O 409 vale para as ações de REV_REQUIRED; as demais conferem o estado na transição.
  if (base !== undefined && REV_REQUIRED.has(action) && editorialHash(row) !== base) return reject(STALE_BASE);
  if (action === "reopen" && row.status === "discarded") {
    const blocked = checkReopen(await tx.countOccurrences(id));
    if (blocked) return reject(blocked);
  }
  const result = transition(rowToState(row), action, actor, { fields: body.fields, note: body.note, draft: body.draft });
  if (!result.ok) return reject({ status: result.status, error: result.error });

  const slug = result.needsSlug && !row.slug ? await uniqueSlug(tx, id, (result.set.headline as string | undefined) ?? (row.headline as string | null)) : undefined;
  await tx.update(id, { set: result.set, slug, stampPublishedAt: result.setPublishedAt });
  if (result.event) await tx.insertEvent(id, actor.name, result.event);
  return { ok: true, detail: (await tx.detail(id))! };
}

// ---------------------------------------------------------------------------
// Juntar com outra checagem
// ---------------------------------------------------------------------------

/**
 * Junta a origem à de destino. Como as ações que mudam texto, exige a `base` (editorial_hash) da ORIGEM que o editor viu;
 * se ela mudou, 409 com a versão atual. Devolve o detalhe do destino.
 */
export async function mergeFactChecks(
  sourceId: number,
  targetId: number,
  actor: Actor,
  body: { base?: unknown } = {},
  store: FactCheckStore = defaultStore,
): Promise<ActionResult> {
  const same = checkMergePair(sourceId, targetId);
  if (same) return { ok: false, status: same.status, error: same.error };
  const parsed = parseBase(body.base, true);
  if (!parsed.ok) return { ok: false, status: 400, error: parsed.error };

  try {
    return await store.run(async (tx) => {
      const rows = await tx.lock([sourceId, targetId]);
      const src = rows.find((r) => r.id === sourceId);
      const tgt = rows.find((r) => r.id === targetId);
      const blocked = checkMerge(src && rowToState(src), tgt && rowToState(tgt), actor, !!src && editorialHash(src) === parsed.base);
      if (blocked) return reject(blocked);

      const n = await tx.moveOccurrences(sourceId, targetId);
      await tx.update(sourceId, { set: { status: "discarded", discard_reason: `Juntada com a checagem #${targetId}`, assignee: null, reviewer: null } });
      await tx.raisePriority(targetId, src!.priority as number);
      await tx.insertEvent(sourceId, actor.name, {
        kind: "merged",
        note: `Juntada com a checagem #${targetId}: ${n} ocorrência(s) movida(s).`,
        diff: { into: targetId, moved: n },
        public: false,
      });
      await tx.insertEvent(targetId, actor.name, {
        kind: "merged",
        note: `Recebeu ${n} ocorrência(s) da checagem #${sourceId}.`,
        diff: { from: sourceId, moved: n },
        public: false,
      });
      return { ok: true, detail: (await tx.detail(targetId))! };
    });
  } catch (e) {
    if (e instanceof Rejected) return refused(store, e, sourceId);
    throw e;
  }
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
