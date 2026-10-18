"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Claim, Debate, FeedResponse, Segment, SpeakerMapEntry } from "@debate/shared";

interface Store {
  debate: Debate;
  map: Record<string, SpeakerMapEntry>;
  segments: Record<number, Segment>;
  claims: Record<number, Claim>;
}

/**
 * Merge por chave que ignora linhas com rev <= à já guardada. O feed repete uma
 * janela de 50 revs a cada poll e respostas de mutação podem chegar fora de ordem;
 * manter o objeto antigo evita regressão de estado e preserva a identidade (memo).
 * Devolve `prev` (mesma referência) quando nada mudou.
 */
function mergeRows<K extends string | number, V extends { rev: number }>(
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

function merge(prev: Store, f: Partial<FeedResponse>): Store {
  let debate = prev.debate;
  if (f.debate && f.debate.rev > prev.debate.rev) {
    // Mantém a identidade de `candidates` (usada como prop/dep de memo) se não mudou.
    debate = sameJson(f.debate.candidates, prev.debate.candidates)
      ? { ...f.debate, candidates: prev.debate.candidates }
      : f.debate;
  }
  const map = mergeRows(prev.map, f.speaker_map, (e) => e.label);
  const segments = mergeRows(prev.segments, f.segments, (s) => s.id);
  const claims = mergeRows(prev.claims, f.claims, (c) => c.id);
  if (debate === prev.debate && map === prev.map && segments === prev.segments && claims === prev.claims) return prev;
  return { debate, map, segments, claims };
}

export interface UseFeedOptions {
  intervalMs?: number;
  /** Para de consultar quando a aba fica oculta (padrão: true). */
  pauseWhenHidden?: boolean;
  /** Painel do editor: lê com `?fresh=1` + x-editor-token (sem cache no servidor). */
  editorToken?: string;
}

const POLL_TIMEOUT_MS = 8000;
const MAX_BACKOFF_MS = 15_000;

/**
 * Sinal que aborta pelo controller existente ou após `ms` (o que vier primeiro).
 * `timedOut()` distingue estouro de tempo de um abort intencional nosso.
 */
function withTimeout(ctrl: AbortController, ms: number) {
  if (typeof AbortSignal.any === "function" && typeof AbortSignal.timeout === "function") {
    const t = AbortSignal.timeout(ms);
    return { signal: AbortSignal.any([ctrl.signal, t]), timedOut: () => t.aborted && !ctrl.signal.aborted, done: () => {} };
  }
  // Navegadores sem AbortSignal.any: mesmo efeito com um timer.
  let expired = false;
  const timer = setTimeout(() => {
    expired = true;
    ctrl.abort();
  }, ms);
  return { signal: ctrl.signal, timedOut: () => expired, done: () => clearTimeout(timer) };
}

/**
 * Estado do debate a partir do feed incremental. O SSR entrega só o debate; o
 * histórico vem do primeiro poll (`since=0`) e depois `?since=<rev>` periódico.
 */
export function useFeed(slug: string, initialDebate: Debate, opts: UseFeedOptions = {}) {
  const { intervalMs = 3000, pauseWhenHidden = true, editorToken } = opts;
  const [store, setStore] = useState<Store>(() => ({ debate: initialDebate, map: {}, segments: {}, claims: {} }));
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [serverNow, setServerNow] = useState<{ server: number; local: number } | null>(null);
  const revRef = useRef(0);
  const pollRef = useRef<() => void>(() => {});

  useEffect(() => {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let ctrl: AbortController | undefined;
    let failures = 0;

    const schedule = () => {
      if (stopped) return;
      if (pauseWhenHidden && document.hidden) return;
      clearTimeout(timer);
      // Em erro: backoff exponencial até 15 s. Jitter evita que milhares de abas
      // sincronizem as requisições (e voltem todas juntas após uma queda).
      const base = failures > 0 ? Math.min(MAX_BACKOFF_MS, intervalMs * 2 ** failures) : intervalMs;
      timer = setTimeout(tick, base * (0.9 + Math.random() * 0.2));
    };

    async function tick() {
      if (stopped) return;
      if (pauseWhenHidden && document.hidden) return;
      clearTimeout(timer);
      ctrl?.abort();
      const mine = new AbortController();
      ctrl = mine;
      const { signal, timedOut, done } = withTimeout(mine, POLL_TIMEOUT_MS);
      try {
        const fresh = editorToken ? "&fresh=1" : "";
        const res = await fetch(`/api/debates/${encodeURIComponent(slug)}/feed?since=${revRef.current}${fresh}`, {
          cache: "no-store",
          signal,
          headers: editorToken ? { "x-editor-token": editorToken } : undefined,
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const feed = (await res.json()) as FeedResponse;
        const dateHeader = res.headers.get("date");
        if (dateHeader) {
          const sample = { server: new Date(dateHeader).getTime(), local: Date.now() };
          // Só atualiza se a diferença relógio-servidor/relógio-local mudou de verdade.
          setServerNow((p) => (p && Math.abs(p.server - p.local - (sample.server - sample.local)) < 2000 ? p : sample));
        }
        if (feed.rev > revRef.current) revRef.current = feed.rev;
        setStore((p) => merge(p, feed));
        failures = 0;
        setLoaded(true);
        setError(null);
      } catch {
        // Abortado por nós (novo poll, aba oculta, unmount): quem abortou cuida do resto.
        if (mine.signal.aborted && !timedOut()) return;
        failures = Math.min(failures + 1, 10);
        setError("Sem conexão com o servidor. Tentando novamente…");
        // Timeout (AbortSignal.timeout) e erros de rede/HTTP caem aqui e reagendam abaixo.
      } finally {
        done();
      }
      if (ctrl === mine) schedule();
    }

    const onVisibility = () => {
      clearTimeout(timer);
      if (document.hidden) {
        ctrl?.abort();
      } else {
        void tick();
      }
    };

    pollRef.current = () => {
      clearTimeout(timer);
      void tick();
    };

    document.addEventListener("visibilitychange", onVisibility);
    void tick(); // histórico completo logo na montagem (since=0)
    return () => {
      stopped = true;
      clearTimeout(timer);
      ctrl?.abort();
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [slug, intervalMs, pauseWhenHidden, editorToken]);

  /** Aplica uma resposta de mutação (sem avançar o ponteiro `since`). */
  const apply = useCallback((partial: Partial<FeedResponse>) => setStore((p) => merge(p, partial)), []);
  const refresh = useCallback(() => pollRef.current(), []);

  // Os memos dependem de cada mapa individualmente: se um poll não traz linhas
  // de um tipo, o mapa mantém a identidade e nada daquele tipo é recalculado.
  const speakerMap = useMemo(
    () => new Map(Object.values(store.map).map((e) => [e.label, e.person])),
    [store.map],
  );
  const mapEntries = useMemo(() => Object.values(store.map), [store.map]);
  const segments = useMemo(
    () => Object.values(store.segments).sort((a, b) => a.start_ms - b.start_ms || a.id - b.id),
    [store.segments],
  );
  const claims = useMemo(
    () => Object.values(store.claims).sort((a, b) => a.start_ms - b.start_ms || a.id - b.id),
    [store.claims],
  );

  return { debate: store.debate, speakerMap, mapEntries, segments, claims, loaded, error, serverNow, apply, refresh };
}
