import type { Claim, Debate, FeedResponse, Segment, SpeakerMapEntry } from "@debate/shared";
import { createHash } from "node:crypto";
import type { PoolClient } from "pg";
import { cache } from "react";
import { query, withClient } from "./db";
import { SLUG_RE } from "./validate";

export const DEBATE_COLS = `id, slug, title, youtube_id, source_url, source_start_s, offset_s, starts_at, live_viewers, candidates,
  status, live_text, live_speaker, live_audio_ms, worker_heartbeat, rev`;
export const SEGMENT_COLS = `id, speaker_label, speaker_override, speaker_ai, start_ms, end_ms, text, sentences,
  quality, analysis_status, rev`;
/** Painel do editor: inclui o motivo da atribuição da IA (não vai para o feed público). */
export const EDITOR_SEGMENT_COLS = `${SEGMENT_COLS}, speaker_ai_reason`;
export const CLAIM_COLS = `id, segment_id, start_ms, quote, claim, duplicate_of, status, verdict,
  explanation, sources, confidence, edited_by_editor, rev`;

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
  };
}

export async function getDebateRowBySlug(slug: string): Promise<(Debate & { id: number }) | null> {
  const rows = await query<DebateRow>(`SELECT ${DEBATE_COLS} FROM debates WHERE slug = $1`, [slug]);
  return rows[0] ? toDebate(rows[0]) : null;
}

/** Debate por slug, deduplicado dentro da mesma renderização (metadata + página). */
export const getDebateCached = cache((slug: string) => getDebateShared(slug));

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
  __feedCache?: TtlCache<FeedResult | null>;
  __debateCache?: TtlCache<Debate | null>;
  __liveCache?: TtlCache<PackedBody | null>;
  __snapshotCache?: TtlCache<PackedBody | null>;
};
const feedCache = (g.__feedCache ??= new TtlCache<FeedResult | null>());
const debateCache = (g.__debateCache ??= new TtlCache<Debate | null>());
// Caches próprios para /live e /snapshot: um flood de `?since=` aleatório no /feed não
// consegue expulsá-los (a expulsão é por ordem de inserção dentro de cada cache).
const liveCache = (g.__liveCache ??= new TtlCache<PackedBody | null>(LIVE_TTL_MS, 200));
const snapshotCache = (g.__snapshotCache ??= new TtlCache<PackedBody | null>(SNAPSHOT_TTL_MS, 200));

function getDebateShared(slug: string): Promise<Debate | null> {
  if (!SLUG_RE.test(slug)) return Promise.resolve(null);
  return debateCache.get(slug, () => getDebateRowBySlug(slug));
}

export interface FeedResult {
  feed: FeedResponse;
  /** JSON já serializado: evita serializar o mesmo payload a cada requisição. */
  body: string;
}

/** Feed incremental com cache de 1,5 s e coalescência. null se o debate não existe. */
export async function getFeedCached(slug: string, since: number): Promise<FeedResult | null> {
  if (!SLUG_RE.test(slug)) return null;
  // Inclui o "não existe" (null) no cache, para que slugs aleatórios não martelem o banco.
  return feedCache.get(`${slug}:${since}`, async () => {
    const feed = await getFeedFresh(slug, since);
    return feed ? { feed, body: JSON.stringify(feed) } : null;
  });
}

/** Feed sem cache (painel do editor). */
export async function getFeedFresh(slug: string, since: number, editor = false): Promise<FeedResponse | null> {
  // As 4 queries rodam em sequência numa única conexão: cada cálculo do feed
  // ocupa exatamente 1 conexão do pool (em vez de até 3 de uma vez), o que evita
  // esgotar o pool sob carga e deixa o limite de concorrência previsível.
  return withClient(async (c) => {
    const debateRow = await loadDebate(c, slug);
    if (!debateRow) return null;
    // `rev` vem de nextval() no momento do write, mas writes concorrentes podem
    // commitar fora de ordem: uma linha com rev menor pode ficar visível depois que
    // o cliente já leu um rev maior. Reler uma janela de revs anteriores evita
    // perder essas linhas; o cliente faz merge por id, então repetir é inofensivo.
    const from = since > 0 ? Math.max(0, since - 50) : 0;
    const { map, segments, claims } = await loadRows(c, debateRow.id, from, from, editor ? EDITOR_SEGMENT_COLS : SEGMENT_COLS);

    const debate = debateRow.rev > since ? debateRow : null;
    let rev = since;
    if (debate) rev = Math.max(rev, debate.rev);
    for (const r of map) rev = Math.max(rev, r.rev);
    for (const r of segments) rev = Math.max(rev, r.rev);
    for (const r of claims) rev = Math.max(rev, r.rev);

    return { rev, debate, speaker_map: map, segments, claims };
  });
}

async function loadDebate(c: PoolClient, slug: string): Promise<Debate | null> {
  const dr = await c.query<DebateRow>(`SELECT ${DEBATE_COLS} FROM debates WHERE slug = $1`, [slug]);
  return dr.rows[0] ? toDebate(dr.rows[0]) : null;
}

/** speaker_map com rev > mapFrom; segments e claims com rev > rowsFrom. Sequencial, numa conexão. */
async function loadRows(c: PoolClient, debateId: number, mapFrom: number, rowsFrom: number, segCols = SEGMENT_COLS) {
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
    await c.query<Claim>(`SELECT ${CLAIM_COLS} FROM claims WHERE debate_id = $1 AND rev > $2 ORDER BY rev`, [
      debateId,
      rowsFrom,
    ])
  ).rows;
  return { map, segments, claims };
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
    const debate = await loadDebate(c, slug);
    if (!debate) return null;
    const agg = (
      await c.query<{ old_max: number | null; recent_min: number | null; max_rev: number | null }>(
        `SELECT max(rev) FILTER (WHERE updated_at <= now() - make_interval(secs => $2)) AS old_max,
                min(rev) FILTER (WHERE updated_at >  now() - make_interval(secs => $2)) AS recent_min,
                max(rev) AS max_rev
           FROM (SELECT rev, updated_at FROM segments WHERE debate_id = $1
                 UNION ALL
                 SELECT rev, updated_at FROM claims WHERE debate_id = $1) t`,
        [debate.id, LIVE_WINDOW_S],
      )
    ).rows[0];
    const oldMax = agg?.old_max ?? 0;
    const windowFrom = agg?.recent_min != null ? Math.min(oldMax, agg.recent_min - 1) : oldMax;

    const { map, segments, claims } = await loadRows(c, debate.id, 0, windowFrom);

    let rev = Math.max(debate.rev, agg?.max_rev ?? 0);
    for (const r of map) rev = Math.max(rev, r.rev);
    return { rev, window_from: windowFrom, debate, speaker_map: map, segments, claims };
  });
}

/** /live com cache em memória (TTL curto), coalescência e corpo serializado. null se o debate não existe. */
export function getLiveCached(slug: string): Promise<PackedBody | null> {
  if (!SLUG_RE.test(slug)) return Promise.resolve(null);
  return liveCache.get(slug, async () => {
    const live = await getLiveFresh(slug);
    return live ? pack(live) : null;
  });
}

/** /snapshot (estado completo, igual a since=0) com cache em memória e coalescência. */
export function getSnapshotCached(slug: string): Promise<PackedBody | null> {
  if (!SLUG_RE.test(slug)) return Promise.resolve(null);
  return snapshotCache.get(slug, async () => {
    const feed = await getFeedFresh(slug, 0);
    return feed ? pack(feed) : null;
  });
}
