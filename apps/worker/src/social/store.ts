// Acesso ao banco do worker de redes. Usa o pool de ../db.ts (no máximo 2 conexões: ver index.ts).
import type pg from "pg";
import { buildSpeakerMaps, resolveSpeaker, type Harm, type PostMedia, type PostMetrics, type PostStatus, type Source, type Verdict } from "@debate/shared";
import { getPool } from "../db.ts";
import { withRetry } from "../retry.ts";
import { MATCH_WINDOW_DAYS, poolItem, type PoolItem } from "./match.ts";
import { isBeforeCutoff } from "./cutoff.ts";
import { computePriority, maxHarm, maxReach, postReach } from "./priority.ts";
import { contentHash } from "./text.ts";
import type { AccountRow, PostRow, RawPost } from "./types.ts";

async function q<R extends pg.QueryResultRow = any>(text: string, params: unknown[] = []): Promise<pg.QueryResult<R>> {
  return withRetry(() => getPool().query<R>(text, params), { label: "redes/db" });
}

/** Transação com um cliente do pool; a falha desfaz tudo. */
async function tx<T>(fn: (c: pg.PoolClient) => Promise<T>): Promise<T> {
  const client = await getPool().connect();
  let failed: Error | undefined;
  try {
    await client.query("BEGIN");
    const r = await fn(client);
    await client.query("COMMIT");
    return r;
  } catch (e) {
    failed = e instanceof Error ? e : new Error(String(e));
    await client.query("ROLLBACK").catch(() => undefined);
    throw e;
  } finally {
    client.release(failed);
  }
}

// ---------- contas ----------

const ACCOUNT_COLS = "a.id, a.person_id, a.platform, a.handle, a.url, a.external_id, a.mode, a.followers, a.cursor, a.last_polled_at, a.last_error";

/** Contas ativas em modo automático, de pessoas ativas, as mais atrasadas primeiro. */
export async function listAutoAccounts(): Promise<AccountRow[]> {
  const r = await q<AccountRow>(
    `SELECT ${ACCOUNT_COLS} FROM social_accounts a JOIN people p ON p.id = a.person_id
      WHERE a.active AND a.mode = 'auto' AND p.active ORDER BY a.last_polled_at NULLS FIRST, a.id`,
  );
  return r.rows;
}

export async function finishPoll(id: number, o: { cursor?: string | null; followers?: number | null; externalId?: string | null; error: string | null }): Promise<void> {
  await q(
    `UPDATE social_accounts SET last_polled_at = now(), last_error = $2, cursor = COALESCE($3, cursor),
            followers = COALESCE($4, followers), external_id = COALESCE($5, external_id) WHERE id = $1`,
    [id, o.error, o.cursor ?? null, o.followers ?? null, o.externalId ?? null],
  );
}

// ---------- posts ----------

/** O texto mudou? O hash guardado cobre texto + transcrição; a transcrição guardada não muda numa nova coleta. */
export function detectEdit(existing: { content_hash: string | null; transcript: string | null }, newText: string): { edited: boolean; hash: string } {
  const hash = contentHash(newText, existing.transcript);
  return { edited: existing.content_hash !== null && existing.content_hash !== hash, hash };
}

export type UpsertResult = "inserted" | "updated" | "edited" | "unchanged" | "skipped";

/** Entra um post coletado. Repetido: atualiza métricas; texto diferente marca `edited_at` e volta a `new` para reextrair. */
export async function upsertPost(account: AccountRow, raw: RawPost, opts: { backfillCutoff: Date }): Promise<UpsertResult> {
  const ex = await q<{ id: number; text: string; transcript: string | null; content_hash: string | null; metrics: PostMetrics }>(
    "SELECT id, text, transcript, content_hash, metrics FROM social_posts WHERE platform = $1 AND external_id = $2",
    [account.platform, raw.external_id],
  );
  const cur = ex.rows[0];
  if (!cur) {
    // o corte vale para todo post novo do coletor (os da redação entram por outro caminho e nunca passam por aqui)
    if (isBeforeCutoff(raw.posted_at, opts.backfillCutoff)) return "skipped";
    const r = await q(
      `INSERT INTO social_posts (account_id, person_id, platform, external_id, url, posted_at, text, media, metrics, content_hash, source, status)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9::jsonb,$10,'collector','new') ON CONFLICT (platform, external_id) DO NOTHING`,
      [account.id, account.person_id, account.platform, raw.external_id, raw.url, raw.posted_at, raw.text, JSON.stringify(raw.media), JSON.stringify(raw.metrics), contentHash(raw.text, null)],
    );
    return (r.rowCount ?? 0) > 0 ? "inserted" : "unchanged";
  }
  const { edited, hash } = detectEdit(cur, raw.text);
  const metrics = { ...cur.metrics, ...raw.metrics };
  const metricsChanged = JSON.stringify(metrics) !== JSON.stringify(cur.metrics);
  if (edited) {
    await q(
      `UPDATE social_posts SET text = $2, content_hash = $3, metrics = $4::jsonb, edited_at = now(), status = 'new', attempts = 0, error = NULL WHERE id = $1`,
      [cur.id, raw.text, hash, JSON.stringify(metrics)],
    );
    return "edited";
  }
  if (!metricsChanged) return "unchanged";
  await q("UPDATE social_posts SET metrics = $2::jsonb WHERE id = $1", [cur.id, JSON.stringify(metrics)]);
  return "updated";
}

const POST_COLS =
  "p.id, p.account_id, p.person_id, p.platform, p.external_id, p.url, p.posted_at, p.text, p.transcript, p.media, p.metrics, p.archive_url, p.content_hash, p.edited_at, p.deleted_at, p.source, p.status, p.error, p.attempts, a.followers";

/** Posts com trabalho a fazer (os enviados pela redação primeiro). Um post que falhou espera `30 s × tentativas`. `excludeIds`: posts esperando o fim de uma transmissão. */
export async function listWorkablePosts(limit: number, excludeIds: number[] = []): Promise<PostRow[]> {
  const r = await q<PostRow>(
    `SELECT ${POST_COLS} FROM social_posts p LEFT JOIN social_accounts a ON a.id = p.account_id
      WHERE p.status IN ('new','fetching','transcribing','extracting')
        AND (p.attempts = 0 OR p.updated_at < now() - make_interval(secs => p.attempts * 30))
        AND NOT (p.id = ANY($2::int[]))
      ORDER BY (p.source = 'editor') DESC, p.created_at, p.id LIMIT $1`,
    [limit, excludeIds],
  );
  return r.rows;
}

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

const JSON_COLS = new Set(["media", "metrics"]);

/** Atualiza o post só se ele ainda está em `from` (outra coleta pode tê-lo devolvido a `new`). false = mudou no meio. */
export async function patchPost(id: number, from: PostStatus, patch: PostPatch): Promise<boolean> {
  const keys = Object.keys(patch) as (keyof PostPatch)[];
  if (!keys.length) return true;
  const sets = keys.map((k, i) => `${k} = $${i + 3}${JSON_COLS.has(k) ? "::jsonb" : ""}`);
  const vals = keys.map((k) => (JSON_COLS.has(k) ? JSON.stringify(patch[k]) : patch[k]));
  const r = await q(`UPDATE social_posts SET ${sets.join(", ")} WHERE id = $1 AND status = $2`, [id, from, ...vals]);
  return (r.rowCount ?? 0) > 0;
}

// ---------- memória de checagens ----------

export async function loadPool(): Promise<PoolItem[]> {
  // inclui as descartadas: uma afirmação repetida reabre a checagem (attachToFactCheck)
  const fcs = await q<{ id: number; claim: string }>(
    `SELECT id, claim FROM fact_checks WHERE created_at > now() - make_interval(days => $1)`,
    [MATCH_WINDOW_DAYS],
  );
  // afirmações de debate concluídas e ainda sem checagem editorial (as já ligadas a uma entram pelo texto da checagem)
  const claims = await q<{ id: number; claim: string }>(
    `SELECT c.id, c.claim FROM claims c
      WHERE c.status = 'done' AND c.verdict IS NOT NULL AND c.duplicate_of IS NULL AND c.created_at > now() - make_interval(days => $1)
        AND NOT EXISTS (SELECT 1 FROM claim_occurrences o WHERE o.debate_claim_id = c.id)`,
    [MATCH_WINDOW_DAYS],
  );
  return [...fcs.rows.map((r) => poolItem("fact_check", r.id, r.claim)), ...claims.rows.map((r) => poolItem("debate_claim", r.id, r.claim))];
}

export async function occurrenceExists(postId: number, quote: string): Promise<boolean> {
  const r = await q("SELECT 1 FROM claim_occurrences WHERE post_id = $1 AND quote = $2", [postId, quote]);
  return r.rows.length > 0;
}

export interface OccurrenceInput {
  post: Pick<PostRow, "id" | "person_id" | "posted_at" | "url">;
  quote: string;
  matchScore: number;
}

interface ClaimMeta {
  checkworthiness: number;
  harm: Harm;
}

async function insertOccurrence(c: pg.PoolClient, fcId: number, o: OccurrenceInput): Promise<boolean> {
  const r = await c.query(
    `INSERT INTO claim_occurrences (fact_check_id, person_id, post_id, quote, said_at, match_score)
     VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (post_id, quote) DO NOTHING`,
    [fcId, o.post.person_id, o.post.id, o.quote, o.post.posted_at, o.matchScore],
  );
  return (r.rowCount ?? 0) > 0;
}

/**
 * O post repete uma checagem existente: nova ocorrência + evento `matched`.
 * Só a triagem (ou uma checagem descartada que é reaberta) tem checabilidade e dano atualizados, e só se algo muda: em
 * `checking`, `review` ou `published` nada de `fact_checks` é tocado, para não bumpar o `rev` à toa.
 * Checagem descartada volta a `triage`, sem responsável, revisor nem motivo (eventos `reopened` e `matched`).
 */
export async function attachToFactCheck(fcId: number, o: OccurrenceInput, meta: ClaimMeta): Promise<"attached" | "exists" | "gone"> {
  const res = await tx(async (c) => {
    const fc = (await c.query<{ status: string; checkworthiness: number | null; harm: Harm | null }>("SELECT status, checkworthiness, harm FROM fact_checks WHERE id = $1 FOR UPDATE", [fcId])).rows[0];
    if (!fc) return "gone" as const;
    if (!(await insertOccurrence(c, fcId, o))) return "exists" as const;
    const revived = fc.status === "discarded";
    const triage = revived || fc.status === "triage";
    const sets: string[] = [];
    const params: unknown[] = [fcId];
    const set = (col: string, v: unknown, cast = "") => {
      params.push(v);
      sets.push(`${col} = $${params.length}${cast}`);
    };
    if (revived) sets.push("status = 'triage'", "assignee = NULL", "reviewer = NULL", "discard_reason = NULL");
    if (triage) {
      const cw = Math.max(fc.checkworthiness ?? 0, meta.checkworthiness);
      const harm = maxHarm(fc.harm, meta.harm);
      if (cw !== fc.checkworthiness) set("checkworthiness", cw, "::real");
      if (harm !== fc.harm) set("harm", harm, "::text");
    }
    if (sets.length) await c.query(`UPDATE fact_checks SET ${sets.join(", ")} WHERE id = $1`, params);
    const diff = JSON.stringify({ post_id: o.post.id, url: o.post.url, quote: o.quote, match_score: o.matchScore });
    if (revived) {
      await c.query(`INSERT INTO fact_check_events (fact_check_id, actor, kind, note, diff) VALUES ($1,'ia','reopened',$2,$3::jsonb)`, [
        fcId,
        "A checagem estava descartada, mas a afirmação voltou a aparecer; reaberta na triagem.",
        JSON.stringify({ from: "discarded", post_id: o.post.id, url: o.post.url }),
      ]);
    }
    await c.query(`INSERT INTO fact_check_events (fact_check_id, actor, kind, note, diff) VALUES ($1,'ia','matched',$2,$3::jsonb)`, [fcId, "Afirmação repetida em novo post.", diff]);
    return triage ? ("attached" as const) : ("attached-quiet" as const);
  });
  if (res === "attached") await recomputePriority(fcId);
  return res === "attached-quiet" ? "attached" : res;
}

export interface DebateCopy {
  claimId: number;
  quote: string;
  personId: string | null;
  verdict: Verdict;
  explanation: string;
  sources: Source[];
  confidence: number | null;
  parts: { fact: string; verdict: Verdict }[];
}

export interface NewFactCheck extends ClaimMeta {
  claim: string;
  personId: string;
  topic: string | null;
  /** quando a afirmação casou só com uma afirmação de debate: ai_* copiados dela */
  fromDebate?: { copy: DebateCopy; matchScore: number };
}

/** A afirmação de debate já pertence a outra checagem (outro processo foi mais rápido). */
class DebateClaimTaken extends Error {
  constructor(public factCheckId: number) {
    super("a afirmação de debate já está ligada a outra checagem");
  }
}

/**
 * Cria a checagem em triagem com a ocorrência do post (e a do debate, se houver) e o evento `created`.
 * Se a ocorrência do debate cai no ON CONFLICT, nada é criado e devolve `existing`: o chamador anexa o post a essa checagem.
 */
export async function createFactCheck(n: NewFactCheck, o: OccurrenceInput): Promise<{ id: number; existing: boolean }> {
  const priority = computePriority(n.checkworthiness, n.harm, postReach(null, null));
  let id: number;
  try {
    id = await createInTx(n, o, priority);
  } catch (e) {
    if (e instanceof DebateClaimTaken) return { id: e.factCheckId, existing: true };
    throw e;
  }
  await recomputePriority(id);
  return { id, existing: false };
}

async function createInTx(n: NewFactCheck, o: OccurrenceInput, priority: number): Promise<number> {
  return tx(async (c) => {
    const d = n.fromDebate?.copy;
    const r = await c.query<{ id: number }>(
      `INSERT INTO fact_checks (claim, person_id, topic, status, priority, checkworthiness, harm, ai_status, ai_verdict, ai_explanation, ai_sources, ai_confidence, ai_parts)
       VALUES ($1,$2,$3,'triage',$4,$5,$6,$7,$8,$9,$10::jsonb,$11,$12::jsonb) RETURNING id`,
      [n.claim, n.personId, n.topic, priority, n.checkworthiness, n.harm, d ? "done" : "pending", d?.verdict ?? null, d?.explanation ?? null, JSON.stringify(d?.sources ?? []), d?.confidence ?? null, JSON.stringify(d?.parts ?? [])],
    );
    const fcId = r.rows[0]!.id;
    await c.query(`INSERT INTO fact_check_events (fact_check_id, actor, kind, note, diff) VALUES ($1,'coletor','created',$2,$3::jsonb)`, [
      fcId,
      d ? "Criada a partir de um post que repete uma afirmação de debate já checada." : "Criada a partir de um post.",
      JSON.stringify({ post_id: o.post.id, url: o.post.url, debate_claim_id: d?.claimId ?? null }),
    ]);
    if (d) {
      const occ = await c.query(
        `INSERT INTO claim_occurrences (fact_check_id, person_id, debate_claim_id, quote, match_score) VALUES ($1,$2,$3,$4,1) ON CONFLICT (debate_claim_id) DO NOTHING`,
        [fcId, d.personId, d.claimId, d.quote],
      );
      if (!occ.rowCount) {
        const owner = (await c.query<{ fact_check_id: number }>("SELECT fact_check_id FROM claim_occurrences WHERE debate_claim_id = $1", [d.claimId])).rows[0];
        if (owner) throw new DebateClaimTaken(owner.fact_check_id);
      }
      await c.query(`INSERT INTO fact_check_events (fact_check_id, actor, kind, note, diff) VALUES ($1,'ia','ai_checked',$2,$3::jsonb)`, [
        fcId,
        "Veredito da IA copiado da checagem do debate.",
        JSON.stringify({ debate_claim_id: d.claimId, verdict: d.verdict }),
      ]);
    }
    const score = n.fromDebate ? Math.min(0.99, n.fromDebate.matchScore) : 1;
    if (!(await insertOccurrence(c, fcId, { ...o, matchScore: score }))) throw new Error("ocorrência do post já existia");
    return fcId;
  });
}

/** Dados da afirmação de debate (e da revisão v2, se houver) para copiar à checagem nova. */
export async function loadDebateCopy(claimId: number): Promise<DebateCopy | null> {
  const r = await q<any>(
    `SELECT c.id, c.debate_id, c.quote, c.verdict, c.explanation, c.sources, c.confidence,
            r.verdict AS r_verdict, r.explanation AS r_explanation, r.sources AS r_sources, r.confidence AS r_confidence, r.parts AS r_parts,
            s.speaker_label, s.speaker_override, s.speaker_ai
       FROM claims c JOIN segments s ON s.id = c.segment_id LEFT JOIN claim_reviews r ON r.claim_id = c.id
      WHERE c.id = $1 AND c.status = 'done' AND c.verdict IS NOT NULL`,
    [claimId],
  );
  const c = r.rows[0];
  if (!c) return null;
  const maps = buildSpeakerMaps((await q<{ label: string; person: string; source: string }>("SELECT label, person, source FROM speaker_map WHERE debate_id = $1", [c.debate_id])).rows);
  const who = resolveSpeaker({ speaker_label: c.speaker_label, speaker_override: c.speaker_override, speaker_ai: c.speaker_ai }, maps);
  const known = who ? (await q("SELECT 1 FROM people WHERE id = $1", [who])).rows.length > 0 : false;
  const rev = c.r_verdict !== null;
  return {
    claimId: c.id,
    quote: c.quote,
    personId: known ? who : null,
    verdict: rev ? c.r_verdict : c.verdict,
    explanation: (rev ? c.r_explanation : c.explanation) ?? "",
    sources: (rev ? c.r_sources : c.sources) ?? [],
    confidence: (rev ? c.r_confidence : c.confidence) ?? null,
    parts: rev ? c.r_parts ?? [] : [],
  };
}

/** Prioridade = checabilidade × dano × maior alcance entre as ocorrências. Só a triagem é recalculada. */
export async function recomputePriority(fcId: number): Promise<void> {
  const r = await q<{ checkworthiness: number | null; harm: Harm | null; status: string; metrics: PostMetrics | null; followers: number | null }>(
    `SELECT f.checkworthiness, f.harm, f.status, p.metrics, a.followers FROM fact_checks f
       LEFT JOIN claim_occurrences o ON o.fact_check_id = f.id
       LEFT JOIN social_posts p ON p.id = o.post_id
       LEFT JOIN social_accounts a ON a.id = p.account_id WHERE f.id = $1`,
    [fcId],
  );
  const first = r.rows[0];
  if (!first || first.checkworthiness === null || first.status !== "triage") return;
  const priority = computePriority(first.checkworthiness, first.harm ?? "medio", maxReach(r.rows.map((x) => postReach(x.metrics, x.followers))));
  await q("UPDATE fact_checks SET priority = $2 WHERE id = $1 AND priority IS DISTINCT FROM $2", [fcId, priority]);
}

// ---------- checagem por IA ----------

export interface PendingCheck {
  id: number;
  claim: string;
  person_id: string | null;
}

/** A IA escreve só campos `ai_*`; por isso confere checagens em qualquer estado ativo, inclusive as publicadas. */
export async function listPendingChecks(limit: number): Promise<PendingCheck[]> {
  const r = await q<PendingCheck>(
    `SELECT id, claim, person_id FROM fact_checks WHERE status IN ('triage','checking','review','published') AND ai_status = 'pending' ORDER BY priority DESC, id LIMIT $1`,
    [limit],
  );
  return r.rows;
}

// Uma checagem por vez neste processo. Nada é gravado em `fact_checks` enquanto a IA trabalha (cada UPDATE sobe o `rev`);
// `ai_status` continua `pending` até o resultado. Dois processos simultâneos podem repetir a mesma checagem: o resultado é idempotente.
const checking = new Set<number>();

export function claimCheck(id: number): boolean {
  if (checking.has(id)) return false;
  checking.add(id);
  return true;
}

export function releaseCheck(id: number): void {
  checking.delete(id);
}

/** Quem disse e o trecho da primeira ocorrência, para o prompt da checagem. */
export async function checkContext(fcId: number): Promise<{ quote: string; who: string }> {
  const r = await q<{ quote: string; name: string | null; role: string | null }>(
    `SELECT o.quote, COALESCE(pp.name, fp.name) AS name, COALESCE(pp.role, fp.role) AS role
       FROM fact_checks f LEFT JOIN people fp ON fp.id = f.person_id
       LEFT JOIN claim_occurrences o ON o.fact_check_id = f.id LEFT JOIN people pp ON pp.id = o.person_id
      WHERE f.id = $1 ORDER BY o.id LIMIT 1`,
    [fcId],
  );
  const row = r.rows[0];
  const claim = (await q<{ claim: string }>("SELECT claim FROM fact_checks WHERE id = $1", [fcId])).rows[0]?.claim ?? "";
  return { quote: row?.quote ?? claim, who: row?.name ? `${row.role ?? "figura pública"} ${row.name}` : "figura pública não identificada" };
}

export interface AiResult {
  verdict: Verdict;
  explanation: string;
  sources: Source[];
  confidence: number | null;
  parts: { fact: string; verdict: Verdict }[];
}

/** Grava só `ai_*` (nunca status, veredito nem manchete). false = a checagem não está mais esperando a IA. */
export async function saveCheck(id: number, r: AiResult, note: string | null): Promise<boolean> {
  return tx(async (c) => {
    const u = await c.query(
      `UPDATE fact_checks SET ai_status = 'done', ai_error = NULL, ai_verdict = $2, ai_explanation = $3, ai_sources = $4::jsonb, ai_confidence = $5, ai_parts = $6::jsonb
        WHERE id = $1 AND ai_status IN ('pending','checking')`,
      [id, r.verdict, r.explanation, JSON.stringify(r.sources), r.confidence, JSON.stringify(r.parts)],
    );
    if (!u.rowCount) return false;
    await c.query(`INSERT INTO fact_check_events (fact_check_id, actor, kind, note, diff) VALUES ($1,'ia','ai_checked',$2,$3::jsonb)`, [
      id,
      note,
      JSON.stringify({ verdict: r.verdict, sources: r.sources.length, parts: r.parts.length }),
    ]);
    return true;
  });
}

export async function failCheck(id: number, message: string): Promise<void> {
  await tx(async (c) => {
    const u = await c.query("UPDATE fact_checks SET ai_status = 'error', ai_error = $2 WHERE id = $1 AND ai_status IN ('pending','checking')", [id, message.slice(0, 500)]);
    if (u.rowCount) await c.query(`INSERT INTO fact_check_events (fact_check_id, actor, kind, note) VALUES ($1,'ia','note',$2)`, [id, `Falha na checagem por IA: ${message}`.slice(0, 500)]);
  });
}

/** Linhas antigas que ficaram `checking` (versões anteriores do worker, ou outro processo que caiu) voltam a `pending`. */
export async function resetStaleChecks(minutes = 15): Promise<number> {
  const r = await q("UPDATE fact_checks SET ai_status = 'pending' WHERE ai_status = 'checking' AND updated_at < now() - make_interval(mins => $1)", [minutes]);
  return r.rowCount ?? 0;
}

// ---------- apagamento ----------

export async function listPublishedPosts(): Promise<{ id: number; url: string; platform: string }[]> {
  const r = await q<{ id: number; url: string; platform: string }>(
    `SELECT DISTINCT p.id, p.url, p.platform FROM social_posts p JOIN claim_occurrences o ON o.post_id = p.id JOIN fact_checks f ON f.id = o.fact_check_id
      WHERE f.status = 'published' AND p.deleted_at IS NULL`,
  );
  return r.rows;
}

export async function markPostDeleted(id: number): Promise<void> {
  await q("UPDATE social_posts SET deleted_at = now() WHERE id = $1 AND deleted_at IS NULL", [id]);
}

// ---------- arquivo e edição ----------

/** Grava a cópia arquivada confirmada pelo Save Page Now (só se ainda não há uma). */
export async function setArchiveUrl(id: number, url: string): Promise<void> {
  await q("UPDATE social_posts SET archive_url = $2 WHERE id = $1 AND archive_url IS NULL", [id, url]);
}

/** Posts sem cópia arquivada, coletados nos últimos `windowDays` dias (não apagados nem ignorados). `published` = tem ocorrência em checagem publicada. */
export async function listUnarchivedPosts(windowDays: number, limit: number): Promise<{ id: number; url: string; published: boolean; created_at: Date }[]> {
  const r = await q<{ id: number; url: string; published: boolean; created_at: Date }>(
    `SELECT p.id, p.url, p.created_at,
            EXISTS (SELECT 1 FROM claim_occurrences o JOIN fact_checks f ON f.id = o.fact_check_id WHERE o.post_id = p.id AND f.status = 'published') AS published
       FROM social_posts p
      WHERE p.archive_url IS NULL AND p.deleted_at IS NULL AND p.status <> 'ignored'
        AND p.created_at > now() - make_interval(days => $1::int)
      ORDER BY published DESC, p.created_at DESC, p.id LIMIT $2`,
    [windowDays, limit],
  );
  return r.rows;
}

/** O post ainda está no passo e com o conteúdo com que a extração começou? (uma edição no meio invalida o resultado) */
export async function postIsCurrent(id: number, status: PostStatus, hash: string | null): Promise<boolean> {
  const r = await q("SELECT 1 FROM social_posts WHERE id = $1 AND status = $2 AND content_hash IS NOT DISTINCT FROM $3", [id, status, hash]);
  return r.rows.length > 0;
}

// ---------- pessoas ----------

const labels = new Map<string, string>();

/** "Candidato a presidente Fulano": como o modelo é informado de quem publicou. */
export async function personLabel(id: string): Promise<string> {
  const hit = labels.get(id);
  if (hit) return hit;
  const r = await q<{ name: string; role: string | null }>("SELECT name, role FROM people WHERE id = $1", [id]);
  const row = r.rows[0];
  const label = row ? `${row.role ?? "Figura pública"} ${row.name}` : id;
  labels.set(id, label);
  return label;
}
