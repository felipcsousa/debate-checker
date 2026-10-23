import type { Claim, ClaimReview, Debate, FeedResponse, Segment, SpeakerMapEntry, Turn } from "@debate/shared";

/** Estado do debate no navegador, montado por rev a partir do feed (puro: sem React, sem rede). */
export interface FeedState {
  debate: Debate;
  map: Record<string, SpeakerMapEntry>;
  segments: Record<number, Segment>;
  claims: Record<number, Claim>;
  /** v2: turnos por id e revisões por claim_id (vazios enquanto o feed não os traz). */
  turns: Record<number, Turn>;
  reviews: Record<number, ClaimReview & { rev: number }>;
  /** `debate` veio do feed do editor (com source_url, format_hint…), não da linha pública do HTML. */
  full: boolean;
}

export function initialFeedState(debate: Debate): FeedState {
  return { debate, map: {}, segments: {}, claims: {}, turns: {}, reviews: {}, full: false };
}

/**
 * Merge por chave que ignora linhas com rev <= à já guardada. O feed repete uma
 * janela de 50 revs a cada poll e respostas de mutação podem chegar fora de ordem;
 * manter o objeto antigo evita regressão de estado e preserva a identidade (memo).
 * Devolve `prev` (mesma referência) quando nada mudou.
 */
export function mergeRows<K extends string | number, V extends { rev: number }>(
  prev: Record<K, V>,
  rows: V[] | undefined,
  key: (v: V) => K,
): Record<K, V> {
  if (!rows || rows.length === 0) return prev;
  let next = prev;
  for (const r of rows) {
    const k = key(r);
    const cur = next[k];
    if (cur && cur.rev >= r.rev) continue;
    if (next === prev) next = { ...prev };
    next[k] = r;
  }
  return next;
}

function sameJson(a: unknown, b: unknown): boolean {
  return a === b || JSON.stringify(a) === JSON.stringify(b);
}

/**
 * Aplica uma resposta do feed ao estado. `editorFeed`: a resposta veio do feed do editor
 * (a primeira dela promove o debate para `full`). Devolve `prev` (mesma referência) se nada mudou.
 * Turno `obsolete` fica no mapa (a rev dele vence um turno antigo que chegue depois); quem lista o filtra.
 */
export function mergeFeed(prev: FeedState, f: Partial<FeedResponse>, { editorFeed = false }: { editorFeed?: boolean } = {}): FeedState {
  let debate = prev.debate;
  // A linha pública inicial tem o mesmo rev da completa: a primeira resposta do editor a substitui mesmo assim.
  const becomesFull = editorFeed && !prev.full && !!f.debate;
  if (f.debate && (f.debate.rev > prev.debate.rev || becomesFull)) {
    // Mantém a identidade de `candidates` (usada como prop/dep de memo) se não mudou.
    debate = sameJson(f.debate.candidates, prev.debate.candidates)
      ? { ...f.debate, candidates: prev.debate.candidates }
      : f.debate;
  }
  const map = mergeRows(prev.map, f.speaker_map, (e) => e.label);
  const segments = mergeRows(prev.segments, f.segments, (s) => s.id);
  const claims = mergeRows(prev.claims, f.claims, (c) => c.id);
  const turns = mergeRows(prev.turns, f.turns, (t) => t.id);
  // Revisão sem rev (resposta antiga) conta como rev 0: só entra se ainda não houver revisão daquela checagem.
  const reviews = mergeRows(
    prev.reviews,
    f.claim_reviews?.map((r): ClaimReview & { rev: number } => ({ ...r, rev: r.rev ?? 0 })),
    (r) => r.claim_id,
  );
  const full = prev.full || becomesFull;
  if (debate === prev.debate && map === prev.map && segments === prev.segments && claims === prev.claims && turns === prev.turns && reviews === prev.reviews && full === prev.full) return prev;
  return { debate, map, segments, claims, turns, reviews, full };
}
