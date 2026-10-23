import type { Candidate, Claim, ClaimReview, Debate, DebateStatus, FeedResponse, Segment, SpeakerMapEntry, Turn, V2Response } from "@debate/shared";
import { createHash } from "node:crypto";
import type { PoolClient } from "pg";
import { cache } from "react";
import { query, withClient } from "./db";
import { SLUG_RE } from "./validate";

export const DEBATE_COLS = `id, slug, title, youtube_id, globo_id, player_mode, watch_url, source_url, source_start_s, offset_s, starts_at, live_viewers, candidates,
  status, live_text, live_speaker, live_audio_ms, worker_heartbeat, v2_published, v2_live, v1_history, format_hint, rev`;
/** Feed público: sem os campos internos do worker (fonte do áudio e batimento). Mesma ordem/forma de DEBATE_COLS. */
const PUBLIC_DEBATE_COLS = `id, slug, title, youtube_id, globo_id, player_mode, watch_url, NULL::text AS source_url, source_start_s, offset_s, starts_at, live_viewers,
  candidates, status, live_text, live_speaker, live_audio_ms, NULL::timestamptz AS worker_heartbeat, v2_published, v2_live, v1_history, NULL::text AS format_hint, rev`;
export const SEGMENT_COLS = `id, speaker_label, speaker_override, speaker_ai, start_ms, end_ms, text, sentences,
  quality, analysis_status, rev`;
/** Painel do editor: inclui o motivo da atribuição da IA (não vai para o feed público). */
export const EDITOR_SEGMENT_COLS = `${SEGMENT_COLS}, speaker_ai_reason`;
export const CLAIM_COLS = `id, segment_id, start_ms, quote, claim, duplicate_of, status, verdict,
  explanation, sources, confidence, check_ms, edited_by_editor, rev`;
/**
 * Feed público: checagens ocultas viram "lápide" (id/status/rev, sem conteúdo) para o cliente
 * removê-las quando a ocultação acontece depois, sem vazar o texto. Mesma ordem de CLAIM_COLS.
 */
const PUBLIC_CLAIM_COLS = `id, segment_id, start_ms,
  CASE WHEN status = 'hidden' THEN '' ELSE quote END AS quote,
  CASE WHEN status = 'hidden' THEN '' ELSE claim END AS claim,
  duplicate_of, status,
  CASE WHEN status = 'hidden' THEN NULL ELSE verdict END AS verdict,
  CASE WHEN status = 'hidden' THEN NULL ELSE explanation END AS explanation,
  CASE WHEN status = 'hidden' THEN '[]'::jsonb ELSE sources END AS sources,
  CASE WHEN status = 'hidden' THEN NULL ELSE confidence END AS confidence,
  CASE WHEN status = 'hidden' THEN NULL ELSE check_ms END AS check_ms,
  edited_by_editor, rev`;

/**
 * Turnos da v2. Turno `obsolete` vai sem nota nem propostas (só avisa o cliente de que saiu da lista),
 * para o snapshot não carregar peso morto.
 */
export const TURN_COLS = `id, person, segment_ids, start_ms, end_ms, question,
  CASE WHEN status = 'obsolete' THEN NULL ELSE quality END AS quality,
  CASE WHEN status = 'obsolete' THEN '[]'::jsonb ELSE proposals END AS proposals,
  status, rev`;
export const REVIEW_COLS = `claim_id, verdict, explanation, sources, confidence, parts, changed, reason, rev`;
/**
 * Revisões no caminho público: a revisão de checagem oculta ou editada pela redação não vaza o conteúdo.
 * Vira "lápide" (claim_id e rev, o resto vazio), como nas claims ocultas. O rev é o maior entre o da revisão e o da
 * checagem: ocultar, reexibir ou editar a checagem muda o rev DELA, não o da revisão, e o filtro por rev precisa notar.
 * Falta só o WHERE (debate_id e rev) e o ORDER BY de quem usa.
 */
const REVIEW_HIDDEN = `(c.status = 'hidden' OR c.edited_by_editor)`;
export const PUBLIC_REVIEW_SELECT = `SELECT r.claim_id,
  CASE WHEN ${REVIEW_HIDDEN} THEN '' ELSE r.verdict END AS verdict,
  CASE WHEN ${REVIEW_HIDDEN} THEN '' ELSE r.explanation END AS explanation,
  CASE WHEN ${REVIEW_HIDDEN} THEN '[]'::jsonb ELSE r.sources END AS sources,
  CASE WHEN ${REVIEW_HIDDEN} THEN NULL ELSE r.confidence END AS confidence,
  CASE WHEN ${REVIEW_HIDDEN} THEN '[]'::jsonb ELSE r.parts END AS parts,
  CASE WHEN ${REVIEW_HIDDEN} THEN false ELSE r.changed END AS changed,
  CASE WHEN ${REVIEW_HIDDEN} THEN NULL ELSE r.reason END AS reason,
  GREATEST(r.rev, c.rev) AS rev
  FROM claim_reviews r JOIN claims c ON c.id = r.claim_id`;

type DebateRow = Omit<Debate, "worker_heartbeat" | "starts_at"> & {
  worker_heartbeat: Date | string | null;
  starts_at: Date | string | null;
};

export function toDebate(row: DebateRow): Debate {
  const hb = row.worker_heartbeat;
  return {
    ...row,
    worker_heartbeat: hb ? new Date(hb).toISOString() : null,
    starts_at: row.starts_at ? new Date(row.starts_at).toISOString() : null,
    v2_published: row.v2_published === true,
    v2_live: row.v2_live === true,
    v1_history: row.v1_history === true,
  };
}

export async function getDebateRowBySlug(slug: string): Promise<(Debate & { id: number }) | null> {
  const rows = await query<DebateRow>(`SELECT ${DEBATE_COLS} FROM debates WHERE slug = $1`, [slug]);
  return rows[0] ? toDebate(rows[0]) : null;
}

/** Versão pública (sem source_url/worker_heartbeat), para o HTML da página pública. */
export async function getPublicDebateRowBySlug(slug: string): Promise<(Debate & { id: number }) | null> {
  const rows = await query<DebateRow>(`SELECT ${PUBLIC_DEBATE_COLS} FROM debates WHERE slug = $1`, [slug]);
  return rows[0] ? toDebate(rows[0]) : null;
}

/** Debate por slug, deduplicado dentro da mesma renderização (metadata + página). Painel do editor. */
export const getDebateCached = cache((slug: string) => getDebateShared(slug));

/** Idem, para a página pública: nada de campos internos no HTML. */
export const getPublicDebateCached = cache((slug: string) => getPublicDebateShared(slug));

// ------------------------------------------------------------------------
// Cache em memória + coalescência de requisições em voo.
//
// Milhares de visitantes pedem o mesmo (slug, since) ao mesmo tempo; sem isso
// cada um custaria 4 queries. Com isso, no máximo uma computação por chave a
// cada TTL_MS, e requisições simultâneas compartilham a mesma promessa.
// ------------------------------------------------------------------------

const TTL_MS = 1500;
const MAX_ENTRIES = 500;
/** TTLs das rotas de CDN (/live e /snapshot): o servidor recalcula no máximo 1x por TTL e slug. */
const LIVE_TTL_MS = 1500;
const SNAPSHOT_TTL_MS = 5000;
/** Janela de mudanças que /live cobre (por tempo, não por contagem de revs). Folga sobre os ~60 s que um cliente atrasado deve aguentar. */
const LIVE_WINDOW_S = 90;

interface Entry<T> {
  promise: Promise<T>;
  /** Instante de expiração; Infinity enquanto a promessa está em voo. */
  expires: number;
}

class TtlCache<T> {
  private map = new Map<string, Entry<T>>();

  constructor(
    private readonly ttlMs: number = TTL_MS,
    private readonly maxEntries: number = MAX_ENTRIES,
  ) {}

  get(key: string, compute: () => Promise<T>): Promise<T> {
    const now = Date.now();
    const hit = this.map.get(key);
    if (hit && hit.expires > now) return hit.promise;
    if (hit) this.map.delete(key);

    const entry: Entry<T> = { promise: undefined as unknown as Promise<T>, expires: Infinity };
    entry.promise = compute().then(
      (v) => {
        entry.expires = Date.now() + this.ttlMs;
        return v;
      },
      (err) => {
        // Erros não são cacheados: a próxima requisição tenta de novo.
        if (this.map.get(key) === entry) this.map.delete(key);
        throw err;
      },
    );
    this.map.set(key, entry);
    this.evict(now);
    return entry.promise;
  }

  private evict(now: number) {
    if (this.map.size <= this.maxEntries) return;
    // Primeiro descarta o que já expirou; depois as mais antigas (ordem de inserção).
    for (const [k, e] of this.map) if (e.expires <= now) this.map.delete(k);
    for (const k of this.map.keys()) {
      if (this.map.size <= this.maxEntries) break;
      this.map.delete(k);
    }
  }
}

const g = globalThis as unknown as {
  __debateCache?: TtlCache<Debate | null>;
  __liveCache?: TtlCache<PackedBody | null>;
  __snapshotCache?: TtlCache<PackedBody | null>;
  __v2Cache?: TtlCache<PackedBody | null>;
  __publicDebateCache?: TtlCache<Debate | null>;
  __homeRowsCache?: TtlCache<HomeRow[]>;
  __knownSlugs?: { slugs: Set<string>; loadedAt: number };
  __knownSlugsLoading?: Promise<{ slugs: Set<string>; loadedAt: number } | null>;
};
const debateCache = (g.__debateCache ??= new TtlCache<Debate | null>());
// Caches próprios para /live e /snapshot: nada de fora consegue expulsá-los
// (a expulsão é por ordem de inserção dentro de cada cache).
const liveCache = (g.__liveCache ??= new TtlCache<PackedBody | null>(LIVE_TTL_MS, 200));
const snapshotCache = (g.__snapshotCache ??= new TtlCache<PackedBody | null>(SNAPSHOT_TTL_MS, 200));

/** Base da v2 pública (/api/.../v2): 7 s em memória e coalescência, para visitantes não baterem no banco um a um. */
const V2_TTL_MS = 7000;
const v2Cache = (g.__v2Cache ??= new TtlCache<PackedBody | null>(V2_TTL_MS, 200));

const publicDebateCache = (g.__publicDebateCache ??= new TtlCache<Debate | null>());
const HOME_TTL_MS = 15_000;
const homeRowsCache = (g.__homeRowsCache ??= new TtlCache<HomeRow[]>(HOME_TTL_MS, 1));

function getDebateShared(slug: string): Promise<Debate | null> {
  if (!SLUG_RE.test(slug)) return Promise.resolve(null);
  return debateCache.get(slug, () => getDebateRowBySlug(slug));
}

function getPublicDebateShared(slug: string): Promise<Debate | null> {
  if (!SLUG_RE.test(slug)) return Promise.resolve(null);
  return publicDebateCache.get(slug, async () => ((await slugExists(slug)) ? getPublicDebateRowBySlug(slug) : null));
}

// ------------------------------------------------------------------------
// Slugs conhecidos: slugs aleatórios (bots) não devem custar uma query cada.
// Conjunto em memória, válido por 30 s; num miss, recarrega no máximo 1x a cada 5 s
// (debate recém-criado aparece em até ~3 s). Se a query falhar, falha aberto:
// segue o caminho antigo e consulta o debate direto (é só otimização).
// ------------------------------------------------------------------------

const SLUGS_TTL_MS = 30_000;
const SLUGS_RECHECK_MS = 3_000;
/** Depois de uma falha, não tenta de novo por este tempo (banco lento não paga a query extra). */
const SLUGS_FAIL_BACKOFF_MS = 3_000;

let slugsFailedAt = 0;

function loadKnownSlugs(): Promise<{ slugs: Set<string>; loadedAt: number } | null> {
  if (Date.now() - slugsFailedAt < SLUGS_FAIL_BACKOFF_MS) return Promise.resolve(null);
  return (g.__knownSlugsLoading ??= query<{ slug: string }>(`SELECT slug FROM debates`)
    .then((rows) => (g.__knownSlugs = { slugs: new Set(rows.map((r) => r.slug)), loadedAt: Date.now() }))
    .catch((e) => {
      console.error("[slugs] falha ao carregar slugs:", (e as Error).message);
      slugsFailedAt = Date.now();
      return null;
    })
    .finally(() => {
      g.__knownSlugsLoading = undefined;
    }));
}

export async function slugExists(slug: string): Promise<boolean> {
  let known = g.__knownSlugs;
  if (!known || Date.now() - known.loadedAt > SLUGS_TTL_MS) {
    known = (await loadKnownSlugs()) ?? undefined;
    if (!known) return true;
    return known.slugs.has(slug);
  }
  if (known.slugs.has(slug)) return true;
  if (Date.now() - known.loadedAt <= SLUGS_RECHECK_MS) return false;
  known = (await loadKnownSlugs()) ?? undefined;
  return known ? known.slugs.has(slug) : true;
}

/** Chamar após criar um debate: ele passa a existir para o conjunto na hora. */
export function rememberSlug(slug: string): void {
  g.__knownSlugs?.slugs.add(slug);
}

export interface HomeRow {
  slug: string;
  title: string;
  status: DebateStatus;
  starts_at: Date | null;
  candidates: Candidate[];
  created_at: Date;
}

/** Linhas da home com cache de 15 s e coalescência (erros não são cacheados). */
export function getHomeRowsCached(): Promise<HomeRow[]> {
  return homeRowsCache.get("home", () =>
    query<HomeRow>(`SELECT slug, title, status, starts_at, candidates, created_at FROM debates`),
  );
}

/** Feed sem cache (painel do editor). */
export async function getFeedFresh(slug: string, since: number, editor = false): Promise<FeedResponse | null> {
  // As 4 queries rodam em sequência numa única conexão: cada cálculo do feed
  // ocupa exatamente 1 conexão do pool (em vez de até 3 de uma vez), o que evita
  // esgotar o pool sob carga e deixa o limite de concorrência previsível.
  return withClient(async (c) => {
    const debateRow = await loadDebate(c, slug, editor ? DEBATE_COLS : PUBLIC_DEBATE_COLS);
    if (!debateRow) return null;
    // `rev` vem de nextval() no momento do write, mas writes concorrentes podem
    // commitar fora de ordem: uma linha com rev menor pode ficar visível depois que
    // o cliente já leu um rev maior. Reler uma janela de revs anteriores evita
    // perder essas linhas; o cliente faz merge por id, então repetir é inofensivo.
    const from = since > 0 ? Math.max(0, since - 50) : 0;
    // v2 (turnos e revisões): o público só vê depois de publicada; o editor vê sempre (prévia e acompanhamento).
    const withV2 = editor ? "editor" : debateRow.v2_published === true ? "public" : false;
    const { map, segments, claims, turns, claim_reviews } = await loadRows(
      c,
      debateRow.id,
      from,
      from,
      editor ? EDITOR_SEGMENT_COLS : SEGMENT_COLS,
      editor ? CLAIM_COLS : PUBLIC_CLAIM_COLS,
      withV2,
    );

    const debate = debateRow.rev > since ? debateRow : null;
    let rev = since;
    if (debate) rev = Math.max(rev, debate.rev);
    for (const r of map) rev = Math.max(rev, r.rev);
    for (const r of segments) rev = Math.max(rev, r.rev);
    for (const r of claims) rev = Math.max(rev, r.rev);
    for (const r of turns) rev = Math.max(rev, r.rev);
    for (const r of claim_reviews) rev = Math.max(rev, r.rev ?? 0);

    // Sem v2 para este leitor, os campos nem existem na resposta (snapshot do público não engorda).
    return { rev, debate, speaker_map: map, segments, claims, ...(withV2 ? { turns, claim_reviews } : {}) };
  });
}

async function loadDebate(c: PoolClient, slug: string, cols: string): Promise<Debate | null> {
  const dr = await c.query<DebateRow>(`SELECT ${cols} FROM debates WHERE slug = $1`, [slug]);
  return dr.rows[0] ? toDebate(dr.rows[0]) : null;
}

/**
 * speaker_map com rev > mapFrom; segments e claims (e, com `withV2`, turns e claim_reviews) com rev > rowsFrom.
 * `withV2` "public" esconde o conteúdo das revisões de checagens ocultas ou editadas.
 * Sequencial, numa conexão.
 */
async function loadRows(
  c: PoolClient,
  debateId: number,
  mapFrom: number,
  rowsFrom: number,
  segCols = SEGMENT_COLS,
  claimCols = PUBLIC_CLAIM_COLS,
  withV2: false | "editor" | "public" = false,
) {
  const map = (
    await c.query<SpeakerMapEntry>(
      `SELECT label, person, source, rev FROM speaker_map WHERE debate_id = $1 AND rev > $2 ORDER BY rev`,
      [debateId, mapFrom],
    )
  ).rows;
  const segments = (
    await c.query<Segment>(`SELECT ${segCols} FROM segments WHERE debate_id = $1 AND rev > $2 ORDER BY rev`, [
      debateId,
      rowsFrom,
    ])
  ).rows;
  const claims = (
    await c.query<Claim>(`SELECT ${claimCols} FROM claims WHERE debate_id = $1 AND rev > $2 ORDER BY rev`, [
      debateId,
      rowsFrom,
    ])
  ).rows;
  const turns = withV2
    ? (await c.query<Turn>(`SELECT ${TURN_COLS} FROM turns WHERE debate_id = $1 AND rev > $2 ORDER BY rev`, [debateId, rowsFrom])).rows
    : [];
  const claim_reviews = !withV2
    ? []
    : withV2 === "editor"
      ? (await c.query<ClaimReview>(`SELECT ${REVIEW_COLS} FROM claim_reviews WHERE debate_id = $1 AND rev > $2 ORDER BY rev`, [debateId, rowsFrom])).rows
      : (
          await c.query<ClaimReview>(
            `${PUBLIC_REVIEW_SELECT} WHERE r.debate_id = $1 AND GREATEST(r.rev, c.rev) > $2 ORDER BY GREATEST(r.rev, c.rev)`,
            [debateId, rowsFrom],
          )
        ).rows;
  return { map, segments, claims, turns, claim_reviews };
}

// ------------------------------------------------------------------------
// Camada de CDN: /live e /snapshot têm URL fixa, idêntica para todo visitante.
// ------------------------------------------------------------------------

/** Resposta de /live: um FeedResponse (debate sempre presente) mais o início da janela. */
export type LiveResponse = FeedResponse & {
  /** Segments/claims só vêm se rev > window_from. Cliente com rev local < window_from precisa do /snapshot. */
  window_from: number;
};

/** Corpo JSON já serializado + ETag forte (hash do corpo). */
export interface PackedBody {
  body: string;
  etag: string;
}

function pack(value: unknown): PackedBody {
  const body = JSON.stringify(value);
  return { body, etag: `"${createHash("sha1").update(body).digest("base64url")}"` };
}

/**
 * Estado recente do debate, sem depender do cliente. `debate` e `speaker_map` (completo)
 * sempre vêm; segments/claims só os que mudaram na janela de LIVE_WINDOW_S segundos.
 *
 * window_from é o menor rev tal que nenhuma linha de segments/claims com rev <= window_from
 * mudou dentro da janela. Pela definição do enunciado seria "menor rev recente - 1", mas os
 * revs também são consumidos pelos updates frequentes de `debates` (live_text) e de
 * `speaker_map`; assim o "-1" cairia em um rev que nenhum cliente em dia jamais viu e,
 * após uma pausa de >90 s sem segmentos novos, TODOS os clientes cairiam no /snapshot ao
 * mesmo tempo. Por isso usamos o maior rev de segments/claims FORA da janela (P), limitado
 * a "menor rev recente - 1". Quem tem rev local >= window_from tem tudo que é mais antigo.
 */
export async function getLiveFresh(slug: string): Promise<LiveResponse | null> {
  return withClient(async (c) => {
    const debate = await loadDebate(c, slug, PUBLIC_DEBATE_COLS);
    if (!debate) return null;
    // Turnos e revisões da v2 entram na janela só quando publicados: antes disso o público nem os recebe,
    // e o ritmo de gravação deles (v2 ao vivo) não deve mexer no window_from.
    const withV2 = debate.v2_published === true;
    const agg = (
      await c.query<{ old_max: number | null; recent_min: number | null; max_rev: number | null }>(
        `SELECT max(rev) FILTER (WHERE updated_at <= now() - make_interval(secs => $2)) AS old_max,
                min(rev) FILTER (WHERE updated_at >  now() - make_interval(secs => $2)) AS recent_min,
                max(rev) AS max_rev
           FROM (SELECT rev, updated_at FROM segments WHERE debate_id = $1
                 UNION ALL
                 SELECT rev, updated_at FROM claims WHERE debate_id = $1${
                   withV2
                     ? `
                 UNION ALL
                 SELECT rev, updated_at FROM turns WHERE debate_id = $1
                 UNION ALL
                 SELECT rev, updated_at FROM claim_reviews WHERE debate_id = $1`
                     : ""
                 }) t`,
        [debate.id, LIVE_WINDOW_S],
      )
    ).rows[0];
    const oldMax = agg?.old_max ?? 0;
    const windowFrom = agg?.recent_min != null ? Math.min(oldMax, agg.recent_min - 1) : oldMax;

    const { map, segments, claims, turns, claim_reviews } = await loadRows(c, debate.id, 0, windowFrom, SEGMENT_COLS, PUBLIC_CLAIM_COLS, withV2 ? "public" : false);

    let rev = Math.max(debate.rev, agg?.max_rev ?? 0);
    for (const r of map) rev = Math.max(rev, r.rev);
    return { rev, window_from: windowFrom, debate, speaker_map: map, segments, claims, ...(withV2 ? { turns, claim_reviews } : {}) };
  });
}

/** /live com cache em memória (TTL curto), coalescência e corpo serializado. null se o debate não existe. */
export function getLiveCached(slug: string): Promise<PackedBody | null> {
  if (!SLUG_RE.test(slug)) return Promise.resolve(null);
  // slugExists fora do cache: slugs aleatórios não ocupam (nem expulsam) entradas do cache.
  return slugExists(slug).then((ok) => (!ok ? null : liveCache.get(slug, async () => {
    const live = await getLiveFresh(slug);
    return live ? pack(live) : null;
  })));
}

/** /snapshot (estado completo, igual a since=0) com cache em memória e coalescência. */
export function getSnapshotCached(slug: string): Promise<PackedBody | null> {
  if (!SLUG_RE.test(slug)) return Promise.resolve(null);
  return slugExists(slug).then((ok) => (!ok ? null : snapshotCache.get(slug, async () => {
    const feed = await getFeedFresh(slug, 0);
    return feed ? pack(feed) : null;
  })));
}

/**
 * Base da v2 (turnos concluídos e revisões). Público: só com v2_published e sem o conteúdo das revisões de checagens
 * ocultas ou editadas. Editor: sempre, completa. null = debate inexistente ou v2 ainda não publicada (sem editor).
 */
export async function getV2Fresh(slug: string, editor = false): Promise<V2Response | null> {
  return withClient(async (c) => {
    const dr = await c.query<{ id: number; v2_published: boolean }>(`SELECT id, v2_published FROM debates WHERE slug = $1`, [slug]);
    const debate = dr.rows[0];
    if (!debate || (!debate.v2_published && !editor)) return null;
    const turns = (
      await c.query<Turn>(`SELECT ${TURN_COLS} FROM turns WHERE debate_id = $1 AND status = 'done' ORDER BY start_ms`, [debate.id])
    ).rows;
    const claim_reviews = editor
      ? (await c.query<ClaimReview>(`SELECT ${REVIEW_COLS} FROM claim_reviews WHERE debate_id = $1 ORDER BY claim_id`, [debate.id])).rows
      : (await c.query<ClaimReview>(`${PUBLIC_REVIEW_SELECT} WHERE r.debate_id = $1 ORDER BY r.claim_id`, [debate.id])).rows;
    return { published: debate.v2_published, turns, claim_reviews };
  });
}

/** /v2 público com cache em memória (TTL curto), coalescência e corpo serializado. null = 404. */
export function getV2Cached(slug: string): Promise<PackedBody | null> {
  if (!SLUG_RE.test(slug)) return Promise.resolve(null);
  return slugExists(slug).then((ok) => (!ok ? null : v2Cache.get(slug, async () => {
    const v2 = await getV2Fresh(slug);
    return v2 ? pack(v2) : null;
  })));
}
