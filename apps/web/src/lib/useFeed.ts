"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Claim, Debate, FeedResponse, Segment, SpeakerMapEntry } from "@debate/shared";
import type { LiveResponse } from "./feed";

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

/** Sinal interno: a requisição foi abortada por nós (novo poll, aba oculta, unmount). */
const ABORTED = Symbol("aborted");

/**
 * Estado do debate a partir do feed.
 *
 * Visitante público: /snapshot na montagem (estado completo) e depois /live a cada
 * `intervalMs`. As duas URLs são fixas (iguais para todos), então a CDN as serve sem tocar
 * o Node. Se o rev local ficar abaixo de `window_from` do /live (aba em segundo plano,
 * rede parada), o /live não cobre o buraco e o cliente refaz o /snapshot.
 *
 * Editor (`editorToken`): continua em `/feed?since=<rev>&fresh=1` com token, sem cache.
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
    // Visitante público: ainda não temos a base completa (montagem ou ficou para trás).
    let needSnapshot = !editorToken;
    const base = `/api/debates/${encodeURIComponent(slug)}`;
    // Feed público fora de /api: a Cloudflare da Guará não cacheia nada sob /api.
    const pub = `/f/${encodeURIComponent(slug)}`;

    const schedule = () => {
      if (stopped) return;
      if (pauseWhenHidden && document.hidden) return;
      clearTimeout(timer);
      // Em erro: backoff exponencial até 15 s. Jitter evita que milhares de abas
      // sincronizem as requisições (e voltem todas juntas após uma queda).
      const wait = failures > 0 ? Math.min(MAX_BACKOFF_MS, intervalMs * 2 ** failures) : intervalMs;
      timer = setTimeout(tick, wait * (0.9 + Math.random() * 0.2));
    };

    /** GET JSON com timeout próprio; lança ABORTED se fomos nós que abortamos. */
    async function get<T>(mine: AbortController, path: string, mode: "public" | "reload" | "editor"): Promise<T> {
      const { signal, timedOut, done } = withTimeout(mine, POLL_TIMEOUT_MS);
      try {
        // Rotas públicas sempre revalidam com a CDN ("no-cache" → ETag/304): a Cloudflare da Guará
        // reescreve o max-age para 4 h, e o cache padrão do navegador congelaria o feed.
        // "reload" ignora o cache do navegador (refazer snapshot por ficar para trás);
        // o editor precisa sempre do dado fresco.
        const init: RequestInit =
          mode === "editor"
            ? { cache: "no-store", signal, headers: editorToken ? { "x-editor-token": editorToken } : undefined }
            : { cache: mode === "reload" ? "reload" : "no-cache", signal };
        const res = await fetch(path.startsWith("/f/") ? path : `${base}${path}`, init);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = (await res.json()) as T;
        const dateHeader = res.headers.get("date");
        // Resposta servida pela CDN carrega `Age`: o Date dela pode ser o da geração, não o de agora.
        const cached = Number(res.headers.get("age") ?? 0) > 0;
        if (dateHeader && !cached) {
          const sample = { server: new Date(dateHeader).getTime(), local: Date.now() };
          // Só atualiza se a diferença relógio-servidor/relógio-local mudou de verdade.
          setServerNow((p) => (p && Math.abs(p.server - p.local - (sample.server - sample.local)) < 2000 ? p : sample));
        }
        return data;
      } catch (e) {
        if (mine.signal.aborted && !timedOut()) throw ABORTED;
        throw e;
      } finally {
        done();
      }
    }

    function accept(feed: FeedResponse) {
      if (feed.rev > revRef.current) revRef.current = feed.rev;
      setStore((p) => merge(p, feed));
    }

    async function tick() {
      if (stopped) return;
      if (pauseWhenHidden && document.hidden) return;
      clearTimeout(timer);
      ctrl?.abort();
      const mine = new AbortController();
      ctrl = mine;
      try {
        if (editorToken) {
          accept(await get<FeedResponse>(mine, `/feed?since=${revRef.current}&fresh=1`, "editor"));
          setLoaded(true);
        } else {
          if (needSnapshot) {
            // Base completa. O rev local passa a ser o do snapshot (pode ser <= ao real, o que
            // é seguro: o /live seguinte preenche o resto).
            accept(await get<FeedResponse>(mine, `${pub}/snapshot.js`, "public"));
            needSnapshot = false;
            setLoaded(true);
          }
          const live = await get<LiveResponse>(mine, `${pub}/live.js`, "public");
          if (revRef.current < live.window_from) {
            // O /live não cobre o que perdemos: não avança o rev com ele, refaz o snapshot.
            needSnapshot = true;
            accept(await get<FeedResponse>(mine, `${pub}/snapshot.js`, "reload"));
            needSnapshot = false;
            // Se ainda assim estiver abaixo (snapshot velho na CDN), o próximo poll tenta de novo.
            if (revRef.current < live.window_from) needSnapshot = true;
          } else {
            accept(live);
          }
        }
        failures = 0;
        setLoaded(true);
        setError(null);
      } catch (e) {
        // Abortado por nós (novo poll, aba oculta, unmount): quem abortou cuida do resto.
        if (e === ABORTED) return;
        failures = Math.min(failures + 1, 10);
        setError("Sem conexão com o servidor. Tentando novamente…");
        // Timeout (AbortSignal.timeout) e erros de rede/HTTP caem aqui e reagendam abaixo.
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
    void tick(); // base completa logo na montagem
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
  /** rótulos cujo mapa foi definido pelo editor (vence a atribuição por segmento da IA) */
  const editorLabels = useMemo(
    () => new Set(Object.values(store.map).filter((e) => e.source === "editor").map((e) => e.label)),
    [store.map],
  );
  const segments = useMemo(
    () => Object.values(store.segments).sort((a, b) => a.start_ms - b.start_ms || a.id - b.id),
    [store.segments],
  );
  const claims = useMemo(
    () => Object.values(store.claims).sort((a, b) => a.start_ms - b.start_ms || a.id - b.id),
    [store.claims],
  );

  return { debate: store.debate, speakerMap, editorLabels, mapEntries, segments, claims, loaded, error, serverNow, apply, refresh };
}
