import pg from "pg";
import { buildSpeakerMaps, type Candidate, type Quality, type Sentence, type Source, type SpeakerMaps, type Verdict, type DebateStatus } from "@debate/shared";
import { withRetry } from "./retry.ts";

// bigint (int8) → number (ms e revs cabem com folga em 2^53)
pg.types.setTypeParser(20, (v) => Number(v));

export interface DebateRow {
  id: number;
  slug: string;
  title: string;
  youtube_id: string | null;
  source_url: string | null;
  source_start_s: number;
  offset_s: number;
  candidates: Candidate[];
  status: DebateStatus;
  live_audio_ms: number;
  /** ms desde o último worker_heartbeat (relógio do próprio banco); null se nunca houve */
  heartbeat_age_ms: number | null;
}

export interface SegmentRow {
  id: number;
  debate_id: number;
  speaker_label: string | null;
  speaker_override: string | null;
  speaker_ai: string | null;
  speaker_ai_reason: string | null;
  start_ms: number;
  end_ms: number;
  text: string;
  sentences: Sentence[];
  quality: Quality | null;
  analysis_status: string;
}

export interface ClaimRow {
  id: number;
  debate_id: number;
  segment_id: number;
  claim: string;
  quote: string;
  duplicate_of: number | null;
  status: string;
  verdict: Verdict | null;
  explanation: string | null;
  sources: Source[];
  confidence: number | null;
}

let pool: pg.Pool | null = null;
let lastWrite = 0;

export function getPool(): pg.Pool {
  if (!pool) {
    if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL não definida");
    // O túnel (guara proxy) pode cair e voltar: conexões ociosas mortas são descartadas pelo pool
    // (evento 'error' tratado abaixo) e novas são abertas sozinhas; query_timeout evita consulta pendurada.
    pool = new pg.Pool({
      connectionString: process.env.DATABASE_URL,
      max: Number(process.env.PG_POOL_MAX ?? 3), // o túnel da Guará aceita no máx. 5 conexões simultâneas
      keepAlive: true,
      keepAliveInitialDelayMillis: 10_000,
      connectionTimeoutMillis: 10_000,
      idleTimeoutMillis: 30_000,
      query_timeout: 25_000,
    });
    pool.on("error", (e) => console.error(`${new Date().toISOString()} [db] erro no pool (será recriada a conexão):`, e.message));
  }
  return pool;
}

export async function closePool(): Promise<void> {
  await pool?.end();
  pool = null;
}

/** Leitura/escrita sem retentativa (consultas periódicas que se repetem sozinhas ou podem ser descartadas). */
interface QOpts {
  retry?: boolean;
}

/** Toda escrita (e leitura da análise) passa por aqui: com retentativa/backoff por padrão. */
async function q<R extends pg.QueryResultRow = any>(text: string, params: unknown[], o: QOpts = {}, label = "db"): Promise<pg.QueryResult<R>> {
  if (o.retry === false) return getPool().query<R>(text, params);
  return withRetry(() => getPool().query<R>(text, params), { label });
}

const DEBATE_COLS =
  "id, slug, title, youtube_id, source_url, source_start_s, offset_s, candidates, status, live_audio_ms, " +
  "CASE WHEN worker_heartbeat IS NULL THEN NULL ELSE floor(extract(epoch FROM (now() - worker_heartbeat)) * 1000)::bigint END AS heartbeat_age_ms";

export async function listActiveDebates(): Promise<DebateRow[]> {
  const r = await q<DebateRow>(`SELECT ${DEBATE_COLS} FROM debates WHERE status IN ('live','stopping') ORDER BY id`, [], { retry: false });
  return r.rows;
}

export async function getDebate(id: number): Promise<DebateRow | null> {
  const r = await q<DebateRow>(`SELECT ${DEBATE_COLS} FROM debates WHERE id = $1`, [id]);
  return r.rows[0] ?? null;
}

export async function getDebateBySlug(slug: string): Promise<DebateRow | null> {
  const r = await q<DebateRow>(`SELECT ${DEBATE_COLS} FROM debates WHERE slug = $1`, [slug]);
  return r.rows[0] ?? null;
}

export async function heartbeat(id: number, force = false): Promise<void> {
  if (!force && Date.now() - lastWrite < 2500) return; // updateLive já carimba o heartbeat
  lastWrite = Date.now();
  await q("UPDATE debates SET worker_heartbeat = now() WHERE id = $1", [id], { retry: false });
}

/**
 * Só o worker marca "ended", e só se o status ainda é o esperado (o editor pode ter mudado nesse meio-tempo):
 * 'stopping' no caminho de parada; 'live' no fim natural de vídeo gravado.
 */
export async function markEnded(id: number, from: Extract<DebateStatus, "live" | "stopping">): Promise<boolean> {
  const r = await q("UPDATE debates SET status = 'ended' WHERE id = $1 AND status = $2", [id, from], {}, "status→ended");
  return (r.rowCount ?? 0) > 0;
}

export async function setOffset(id: number, offsetS: number): Promise<void> {
  await q("UPDATE debates SET offset_s = $2 WHERE id = $1 AND offset_s = 0", [id, offsetS], {}, "offset_s");
}

export async function setLiveViewers(id: number, viewers: number): Promise<void> {
  await q("UPDATE debates SET live_viewers = $2 WHERE id = $1", [id, viewers], { retry: false }, "live_viewers");
}

export async function updateLive(id: number, text: string, speaker: string | null, audioMs: number): Promise<void> {
  lastWrite = Date.now();
  // throttled: se falhar, descarta (a próxima escrita traz o estado mais novo)
  await q(
    "UPDATE debates SET live_text = $2, live_speaker = $3, live_audio_ms = $4, worker_heartbeat = now() WHERE id = $1",
    [id, text, speaker, Math.round(audioMs)],
    { retry: false },
  );
}

export async function maxSegmentEndMs(debateId: number): Promise<number> {
  const r = await q<{ m: number | null }>("SELECT max(end_ms) AS m FROM segments WHERE debate_id = $1", [debateId]);
  return r.rows[0]?.m ?? 0;
}

/** Rótulos de falante já gravados + se há algum segmento (para decidir a sessão inicial do diarizador). */
export async function existingSpeakerLabels(debateId: number): Promise<{ labels: string[]; hasSegments: boolean }> {
  const r = await q<{ speaker_label: string | null }>("SELECT DISTINCT speaker_label FROM segments WHERE debate_id = $1", [debateId]);
  const m = await q<{ label: string }>("SELECT label FROM speaker_map WHERE debate_id = $1", [debateId]);
  return {
    labels: [...r.rows.map((x) => x.speaker_label).filter((x): x is string => !!x), ...m.rows.map((x) => x.label)],
    hasSegments: r.rows.length > 0,
  };
}

export async function insertSegment(
  debateId: number,
  s: { speaker: string | null; startMs: number; endMs: number; text: string; sentences: Sentence[]; skipped: boolean },
): Promise<number> {
  const start = Math.round(s.startMs);
  const end = Math.round(s.endMs);
  // Retentativa idempotente: se uma tentativa anterior chegou a gravar (ack perdido na queda), reaproveita o id.
  return withRetry(
    async (attempt) => {
      if (attempt > 0) {
        const ex = await getPool().query<{ id: number }>(
          "SELECT id FROM segments WHERE debate_id = $1 AND start_ms = $2 AND end_ms = $3 AND text = $4 ORDER BY id LIMIT 1",
          [debateId, start, end, s.text],
        );
        if (ex.rows[0]) return ex.rows[0].id;
      }
      const r = await getPool().query<{ id: number }>(
        `INSERT INTO segments (debate_id, speaker_label, start_ms, end_ms, text, sentences, analysis_status)
         VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7) RETURNING id`,
        [debateId, s.speaker, start, end, s.text, JSON.stringify(s.sentences), s.skipped ? "skipped" : "pending"],
      );
      return r.rows[0]!.id;
    },
    { label: "insert segmento" },
  );
}

export async function getSegment(id: number): Promise<SegmentRow | null> {
  const r = await q<SegmentRow>(
    `SELECT id, debate_id, speaker_label, speaker_override, speaker_ai, speaker_ai_reason, start_ms, end_ms, text, sentences, quality, analysis_status FROM segments WHERE id = $1`,
    [id],
  );
  return r.rows[0] ?? null;
}

export async function previousSegments(debateId: number, beforeStartMs: number, limit: number): Promise<SegmentRow[]> {
  const r = await q<SegmentRow>(
    `SELECT id, debate_id, speaker_label, speaker_override, speaker_ai, speaker_ai_reason, start_ms, end_ms, text, sentences, quality, analysis_status
       FROM segments WHERE debate_id = $1 AND start_ms < $2 ORDER BY start_ms DESC, id DESC LIMIT $3`,
    [debateId, beforeStartMs, limit],
  );
  return r.rows.reverse();
}

/** `quality` também é gravada com status 'pending' (tentativa parcial): a próxima tentativa não refaz a nota. */
export async function setSegmentResult(id: number, status: "pending" | "done" | "skipped" | "error", quality: Quality | null): Promise<void> {
  await q("UPDATE segments SET analysis_status = $2, quality = $3::jsonb WHERE id = $1", [id, status, quality ? JSON.stringify(quality) : null]);
}

export async function getSpeakerMaps(debateId: number): Promise<SpeakerMaps> {
  const r = await q<{ label: string; person: string; source: string }>("SELECT label, person, source FROM speaker_map WHERE debate_id = $1", [debateId]);
  return buildSpeakerMaps(r.rows);
}

/** Atribuição por fala da IA (null = incerto). O trigger bump_rev sobe o rev do segmento. */
export async function setSegmentSpeakerAi(id: number, person: string | null, reason: string | null): Promise<void> {
  await q("UPDATE segments SET speaker_ai = $2, speaker_ai_reason = $3 WHERE id = $1", [id, person, reason]);
}

/** Quantas falas deste rótulo já foram atribuídas a cada pessoa pela IA (pista fraca para a próxima atribuição). */
export async function labelAttributionCounts(debateId: number, label: string): Promise<{ person: string; n: number }[]> {
  const r = await q<{ person: string; n: number }>(
    `SELECT speaker_ai AS person, count(*)::bigint AS n FROM segments
      WHERE debate_id = $1 AND speaker_label = $2 AND speaker_ai IS NOT NULL AND speaker_ai <> 'intervalo'
      GROUP BY speaker_ai ORDER BY n DESC`,
    [debateId, label],
  );
  return r.rows;
}

/** Insere o palpite da IA sem nunca sobrescrever uma linha existente (inclusive do editor). */
export async function insertAiSpeaker(debateId: number, label: string, person: string): Promise<boolean> {
  const r = await q(
    `INSERT INTO speaker_map (debate_id, label, person, source) VALUES ($1,$2,$3,'ai') ON CONFLICT (debate_id, label) DO NOTHING`,
    [debateId, label, person],
  );
  return (r.rowCount ?? 0) > 0;
}

/** Afirmações recentes do debate com os campos do segmento necessários para resolver o falante (ordem crescente de id). */
export interface RecentClaim {
  id: number;
  claim: string;
  speaker_label: string | null;
  speaker_override: string | null;
  speaker_ai: string | null;
}

export async function recentClaims(debateId: number, limit = 80): Promise<RecentClaim[]> {
  const r = await q<RecentClaim>(
    `SELECT c.id, c.claim, s.speaker_label, s.speaker_override, s.speaker_ai
       FROM claims c JOIN segments s ON s.id = c.segment_id
      WHERE c.debate_id = $1 AND c.duplicate_of IS NULL AND c.status <> 'hidden' ORDER BY c.id DESC LIMIT $2`,
    [debateId, limit],
  );
  return r.rows.reverse();
}

export interface NewClaim {
  startMs: number;
  quote: string;
  claim: string;
  duplicateOf: number | null;
}

/**
 * Grava todas as afirmações de um segmento numa transação só: ou todas, ou nenhuma (queda no meio não deixa
 * um conjunto parcial que trava a reextração). Idempotente: se o segmento já tem afirmações (tentativa anterior
 * commitou e o ack se perdeu, ou outra extração chegou antes), devolve os ids existentes sem inserir.
 */
export async function insertClaims(segmentId: number, rows: NewClaim[]): Promise<number[]> {
  if (!rows.length) return [];
  return withRetry(
    async () => {
      const client = await getPool().connect();
      let failed: Error | undefined;
      try {
        await client.query("BEGIN");
        // trava o segmento: duas extrações simultâneas do mesmo segmento não duplicam afirmações
        const seg = await client.query<{ debate_id: number }>("SELECT debate_id FROM segments WHERE id = $1 FOR UPDATE", [segmentId]);
        const debateId = seg.rows[0]?.debate_id;
        const ex = await client.query<{ id: number }>("SELECT id FROM claims WHERE segment_id = $1 ORDER BY id", [segmentId]);
        if (debateId === undefined || ex.rows.length) {
          await client.query("ROLLBACK");
          return ex.rows.map((x) => x.id);
        }
        const ids: number[] = [];
        for (const c of rows) {
          const r = await client.query<{ id: number }>(
            `INSERT INTO claims (debate_id, segment_id, start_ms, quote, claim, duplicate_of) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
            [debateId, segmentId, Math.round(c.startMs), c.quote, c.claim, c.duplicateOf],
          );
          ids.push(r.rows[0]!.id);
        }
        await client.query("COMMIT");
        return ids;
      } catch (e) {
        failed = e instanceof Error ? e : new Error(String(e));
        await client.query("ROLLBACK").catch(() => undefined);
        throw e;
      } finally {
        client.release(failed); // conexão que falhou é descartada pelo pool
      }
    },
    { label: "insert afirmações" },
  );
}

export async function getClaim(id: number): Promise<ClaimRow | null> {
  const r = await q<ClaimRow>(
    `SELECT id, debate_id, segment_id, claim, quote, duplicate_of, status, verdict, explanation, sources, confidence FROM claims WHERE id = $1`,
    [id],
  );
  return r.rows[0] ?? null;
}

/** pending → checking. Falso se o editor ocultou/editou nesse meio-tempo. */
export async function markClaimChecking(id: number): Promise<boolean> {
  const r = await q("UPDATE claims SET status = 'checking' WHERE id = $1 AND status = 'pending' AND NOT edited_by_editor", [id]);
  return (r.rowCount ?? 0) > 0;
}

export async function finishClaim(
  id: number,
  f: { verdict: Verdict; explanation: string; sources: Source[]; confidence: number | null; duplicateOf?: number | null },
): Promise<boolean> {
  const r = await q(
    `UPDATE claims SET status = 'done', verdict = $2, explanation = $3, sources = $4::jsonb, confidence = $5,
            duplicate_of = COALESCE($6, duplicate_of),
            check_ms = LEAST(2147483647, GREATEST(0, EXTRACT(EPOCH FROM (now() - (SELECT created_at FROM segments WHERE id = claims.segment_id))) * 1000))::int
      WHERE id = $1 AND status IN ('pending','checking') AND NOT edited_by_editor`,
    [id, f.verdict, f.explanation, JSON.stringify(f.sources), f.confidence, f.duplicateOf ?? null],
  );
  return (r.rowCount ?? 0) > 0;
}

export async function failClaim(id: number): Promise<void> {
  await q("UPDATE claims SET status = 'error' WHERE id = $1 AND status IN ('pending','checking') AND NOT edited_by_editor", [id]);
}

/** Duplicata cujo original o editor ocultou: acompanha o original. */
export async function hideClaim(id: number): Promise<void> {
  await q("UPDATE claims SET status = 'hidden' WHERE id = $1 AND status IN ('pending','checking') AND NOT edited_by_editor", [id]);
}

/** Desvincula duplicata do original (a checagem passa a ser própria). */
export async function clearDuplicate(id: number): Promise<void> {
  await q("UPDATE claims SET duplicate_of = NULL WHERE id = $1 AND status <> 'hidden' AND NOT edited_by_editor", [id]);
}

export async function countClaimsOfSegment(segmentId: number): Promise<number> {
  const r = await q<{ n: number }>("SELECT count(*)::bigint AS n FROM claims WHERE segment_id = $1", [segmentId]);
  return r.rows[0]?.n ?? 0;
}

// ---------- varredura de órfãos (leituras sem retentativa: repetem a cada 15 s) ----------

export interface OrphanClaim {
  id: number;
  status: "pending" | "checking";
}

/** Afirmações pendentes/em checagem (inclui duplicatas) com pelo menos `graceS` s sem mudança. */
export async function openClaims(debateId: number, graceS = 10): Promise<OrphanClaim[]> {
  const r = await q<OrphanClaim>(
    `SELECT id, status FROM claims
      WHERE debate_id = $1 AND status IN ('pending','checking') AND NOT edited_by_editor
        AND updated_at < now() - make_interval(secs => $2)
      ORDER BY id`,
    [debateId, graceS],
    { retry: false },
  );
  return r.rows;
}

/** checking → pending (só se continua checking e não foi editada). */
export async function resetClaimPending(id: number): Promise<boolean> {
  const r = await q("UPDATE claims SET status = 'pending' WHERE id = $1 AND status = 'checking' AND NOT edited_by_editor", [id], {}, "claim→pending");
  return (r.rowCount ?? 0) > 0;
}

export async function pendingSegmentIds(debateId: number, graceS = 10): Promise<number[]> {
  const r = await q<{ id: number }>(
    `SELECT id FROM segments WHERE debate_id = $1 AND analysis_status = 'pending' AND updated_at < now() - make_interval(secs => $2) ORDER BY id`,
    [debateId, graceS],
    { retry: false },
  );
  return r.rows.map((x) => x.id);
}

export interface SkippedSegment {
  id: number;
  speaker_label: string | null;
  speaker_override: string | null;
  speaker_ai: string | null;
}

/**
 * Segmentos 'skipped' com pelo menos `minWords` palavras (pulados por mediador/outro, não por serem curtos).
 * `minWords` deve ser o limite do segmentador (DEFAULT_SEGMENTER_OPTIONS.minWords), que grava 'skipped' abaixo dele.
 */
export async function skippedLongSegments(debateId: number, minWords: number): Promise<SkippedSegment[]> {
  const r = await q<SkippedSegment>(
    `SELECT id, speaker_label, speaker_override, speaker_ai FROM segments
      WHERE debate_id = $1 AND analysis_status = 'skipped'
        AND coalesce(array_length(regexp_split_to_array(btrim(text), '\\s+'), 1), 0) >= $2
      ORDER BY id`,
    [debateId, minWords],
    { retry: false },
  );
  return r.rows;
}

/** skipped → pending (só se continua skipped). */
export async function resetSegmentPending(id: number): Promise<boolean> {
  const r = await q("UPDATE segments SET analysis_status = 'pending', quality = NULL WHERE id = $1 AND analysis_status = 'skipped'", [id], {}, "segmento→pending");
  return (r.rowCount ?? 0) > 0;
}

// ---------- análise v2 ao vivo (docs/analise-v2.md, 4.3 e 4.4) ----------

export interface V2Config {
  /** o worker calcula a v2 durante a transmissão */
  v2_live: boolean;
  /** formato do debate escrito pelo editor (dica para a rubrica) */
  format_hint: string | null;
}

/** Lido a cada volta do v2 ao vivo: o editor liga e desliga sem reiniciar o worker. Sem retentativa (a volta seguinte repete). */
export async function getV2Config(debateId: number): Promise<V2Config | null> {
  const r = await q<V2Config>("SELECT v2_live, format_hint FROM debates WHERE id = $1", [debateId], { retry: false });
  return r.rows[0] ?? null;
}

export interface QuestionMarkRow {
  id: number;
  at_ms: number;
  /** null = o editor voltou ao automático */
  question: string | null;
}

/** Marcas "pergunta atual" do editor, em ordem de at_ms. */
export async function listQuestionMarks(debateId: number): Promise<QuestionMarkRow[]> {
  const r = await q<QuestionMarkRow>("SELECT id, at_ms, question FROM question_marks WHERE debate_id = $1 ORDER BY at_ms, id", [debateId]);
  return r.rows;
}
