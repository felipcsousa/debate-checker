"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { buildSpeakerMaps, type Debate, type FeedResponse } from "@debate/shared";
import { initialFeedState, mergeFeed, type FeedState } from "./feed-merge";
import type { LiveResponse } from "./feed";
import { startPoller, type PollContext, type PollResult } from "./poller";

export interface UseFeedOptions {
  intervalMs?: number;
  /** Para de consultar quando a aba fica oculta (padrão: true). */
  pauseWhenHidden?: boolean;
  /** Painel do editor: lê com `?fresh=1` + x-editor-token (sem cache no servidor). */
  editorToken?: string;
}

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
  const [store, setStore] = useState<FeedState>(() => initialFeedState(initialDebate));
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [serverNow, setServerNow] = useState<{ server: number; local: number } | null>(null);
  const revRef = useRef(0);
  const pollRef = useRef<() => void>(() => {});

  useEffect(() => {
    // Efeito novo (slug, token ou intervalo mudou): pede a base de novo. A troca para o feed do editor (prévia
    // da v2) precisa disso para vir com turnos e revisões antigos; o merge por rev torna a repetição inofensiva.
    revRef.current = 0;
    // Visitante público: ainda não temos a base completa (montagem ou ficou para trás).
    let needSnapshot = !editorToken;
    // O último snapshot já trazia a v2 (debate publicado)? Se a v2 for publicada depois, o /live só cobre a janela
    // recente: refaz o snapshot (o da CDN já leva turnos e revisões) em vez de consultar /v2 a cada visitante.
    let snapshotHasV2 = false;
    let v2Retries = 0;
    const base = `/api/debates/${encodeURIComponent(slug)}`;
    // Feed público fora de /api: a Cloudflare da Guará não cacheia nada sob /api.
    const pub = `/f/${encodeURIComponent(slug)}`;

    /** GET JSON; o prazo (poller) corre por pedido, e o abort do poller cancela o fetch. */
    async function get<T>(signal: AbortSignal, ctx: PollContext, path: string, mode: "public" | "reload" | "editor"): Promise<T> {
      ctx.renewTimeout();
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
    }

    function accept(feed: FeedResponse) {
      if (feed.rev > revRef.current) revRef.current = feed.rev;
      setStore((p) => mergeFeed(p, feed, { editorFeed: !!editorToken }));
    }

    async function tick(signal: AbortSignal, ctx: PollContext): Promise<PollResult> {
      if (editorToken) {
        accept(await get<FeedResponse>(signal, ctx, `/feed?since=${revRef.current}&fresh=1`, "editor"));
        setLoaded(true);
      } else {
        if (needSnapshot) {
          // Base completa. O rev local passa a ser o do snapshot (pode ser <= ao real, o que
          // é seguro: o /live seguinte preenche o resto).
          const snap = await get<FeedResponse>(signal, ctx, `${pub}/snapshot.js`, "public");
          accept(snap);
          snapshotHasV2 = snap.debate?.v2_published === true;
          needSnapshot = false;
          setLoaded(true);
        }
        const live = await get<LiveResponse>(signal, ctx, `${pub}/live.js`, "public");
        const behind = revRef.current < live.window_from;
        // v2 publicada no meio da sessão: o snapshot tem a base (turnos e revisões antigos). Se o da CDN ainda for
        // o de antes da publicação, tenta de novo nos próximos polls, mas não para sempre.
        const v2Published = live.debate?.v2_published === true && !snapshotHasV2 && v2Retries < 12;
        if (behind || v2Published) {
          // O /live não cobre o que perdemos: não avança o rev com ele, refaz o snapshot.
          needSnapshot = true;
          const snap = await get<FeedResponse>(signal, ctx, `${pub}/snapshot.js`, "reload");
          accept(snap);
          if (snap.debate?.v2_published === true) snapshotHasV2 = true;
          else if (v2Published) v2Retries++;
          needSnapshot = false;
          // Se ainda assim estiver abaixo (snapshot velho na CDN), o próximo poll tenta de novo.
          if (revRef.current < live.window_from) needSnapshot = true;
          else accept(live);
        } else {
          accept(live);
        }
      }
      setLoaded(true);
      setError(null);
      return { ok: true };
    }

    // Em erro (rede, HTTP ou timeout de 8 s) o poller faz backoff exponencial até 15 s.
    const poller = startPoller({
      tick,
      intervalMs,
      pauseWhenHidden,
      onFailure: () => setError("Sem conexão com o servidor. Tentando novamente…"),
    });
    pollRef.current = poller.kick;
    return () => poller.stop();
  }, [slug, intervalMs, pauseWhenHidden, editorToken]);

  /** Aplica uma resposta de mutação (sem avançar o ponteiro `since`). */
  const apply = useCallback((partial: Partial<FeedResponse>) => setStore((p) => mergeFeed(p, partial)), []);
  const refresh = useCallback(() => pollRef.current(), []);

  // Os memos dependem de cada mapa individualmente: se um poll não traz linhas
  // de um tipo, o mapa mantém a identidade e nada daquele tipo é recalculado.
  const mapEntries = useMemo(() => Object.values(store.map), [store.map]);
  const speakerMaps = useMemo(() => buildSpeakerMaps(mapEntries), [mapEntries]);
  const segments = useMemo(
    () => Object.values(store.segments).sort((a, b) => a.start_ms - b.start_ms || a.id - b.id),
    [store.segments],
  );
  const claims = useMemo(
    () => Object.values(store.claims).sort((a, b) => a.start_ms - b.start_ms || a.id - b.id),
    [store.claims],
  );
  // v2: turno `obsolete` sai da lista (a linha fica no mapa só para a rev dele vencer um turno antigo que chegue depois).
  const turns = useMemo(
    () => Object.values(store.turns).filter((t) => t.status !== "obsolete").sort((a, b) => a.start_ms - b.start_ms || a.id - b.id),
    [store.turns],
  );
  const claimReviews = useMemo(() => Object.values(store.reviews).sort((a, b) => a.claim_id - b.claim_id), [store.reviews]);

  return { debate: store.debate, debateFull: store.full, speakerMaps, mapEntries, segments, claims, turns, claimReviews, loaded, error, serverNow, apply, refresh };
}
