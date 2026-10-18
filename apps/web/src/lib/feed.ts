import type { Claim, Debate, FeedResponse, Segment, SpeakerMapEntry } from "@debate/shared";
import { cache } from "react";
import { query, withClient } from "./db";
import { SLUG_RE } from "./validate";

export const DEBATE_COLS = `id, slug, title, youtube_id, source_url, source_start_s, offset_s, candidates,
  status, live_text, live_speaker, live_audio_ms, worker_heartbeat, rev`;
export const SEGMENT_COLS = `id, speaker_label, speaker_override, start_ms, end_ms, text, sentences,
  quality, analysis_status, rev`;
export const CLAIM_COLS = `id, segment_id, start_ms, quote, claim, duplicate_of, status, verdict,
  explanation, sources, confidence, edited_by_editor, rev`;

type DebateRow = Omit<Debate, "worker_heartbeat"> & { worker_heartbeat: Date | string | null };

export function toDebate(row: DebateRow): Debate {
  const hb = row.worker_heartbeat;
  return {
    ...row,
    worker_heartbeat: hb ? new Date(hb).toISOString() : null,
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

interface Entry<T> {
  promise: Promise<T>;
  /** Instante de expiração; Infinity enquanto a promessa está em voo. */
  expires: number;
}

class TtlCache<T> {
  private map = new Map<string, Entry<T>>();

  get(key: string, compute: () => Promise<T>): Promise<T> {
    const now = Date.now();
    const hit = this.map.get(key);
    if (hit && hit.expires > now) return hit.promise;
    if (hit) this.map.delete(key);

    const entry: Entry<T> = { promise: undefined as unknown as Promise<T>, expires: Infinity };
    entry.promise = compute().then(
      (v) => {
        entry.expires = Date.now() + TTL_MS;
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
    if (this.map.size <= MAX_ENTRIES) return;
    // Primeiro descarta o que já expirou; depois as mais antigas (ordem de inserção).
    for (const [k, e] of this.map) if (e.expires <= now) this.map.delete(k);
    for (const k of this.map.keys()) {
      if (this.map.size <= MAX_ENTRIES) break;
      this.map.delete(k);
    }
  }
}

const g = globalThis as unknown as { __feedCache?: TtlCache<FeedResult | null>; __debateCache?: TtlCache<Debate | null> };
const feedCache = (g.__feedCache ??= new TtlCache<FeedResult | null>());
const debateCache = (g.__debateCache ??= new TtlCache<Debate | null>());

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
export async function getFeedFresh(slug: string, since: number): Promise<FeedResponse | null> {
  // As 4 queries rodam em sequência numa única conexão: cada cálculo do feed
  // ocupa exatamente 1 conexão do pool (em vez de até 3 de uma vez), o que evita
  // esgotar o pool sob carga e deixa o limite de concorrência previsível.
  return withClient(async (c) => {
    const dr = await c.query<DebateRow>(`SELECT ${DEBATE_COLS} FROM debates WHERE slug = $1`, [slug]);
    if (!dr.rows[0]) return null;
    const debateRow = toDebate(dr.rows[0]);
    const id = debateRow.id;
    // `rev` vem de nextval() no momento do write, mas writes concorrentes podem
    // commitar fora de ordem: uma linha com rev menor pode ficar visível depois que
    // o cliente já leu um rev maior. Reler uma janela de revs anteriores evita
    // perder essas linhas; o cliente faz merge por id, então repetir é inofensivo.
    const from = since > 0 ? Math.max(0, since - 50) : 0;

    const mapRows = (
      await c.query<SpeakerMapEntry>(
        `SELECT label, person, source, rev FROM speaker_map WHERE debate_id = $1 AND rev > $2 ORDER BY rev`,
        [id, from],
      )
    ).rows;
    const segments = (
      await c.query<Segment>(
        `SELECT ${SEGMENT_COLS} FROM segments WHERE debate_id = $1 AND rev > $2 ORDER BY rev`,
        [id, from],
      )
    ).rows;
    const claims = (
      await c.query<Claim>(
        `SELECT ${CLAIM_COLS} FROM claims WHERE debate_id = $1 AND rev > $2 ORDER BY rev`,
        [id, from],
      )
    ).rows;

    const debate = debateRow.rev > since ? debateRow : null;
    let rev = since;
    if (debate) rev = Math.max(rev, debate.rev);
    for (const r of mapRows) rev = Math.max(rev, r.rev);
    for (const r of segments) rev = Math.max(rev, r.rev);
    for (const r of claims) rev = Math.max(rev, r.rev);

    return { rev, debate, speaker_map: mapRows, segments, claims };
  });
}
