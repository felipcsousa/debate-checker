"use client";

import { useEffect, useImperativeHandle, useRef, useState, type Ref } from "react";
import "@/styles/player.css";

export interface PlayerHandle {
  seekTo(seconds: number): void;
  /** null enquanto o player não está pronto. */
  getCurrentTime(): number | null;
  /** Em live, a ponta ao vivo em segundos desde o início da transmissão (0 até o vídeo carregar). */
  getDuration(): number | null;
  isLive(): boolean;
}

interface YTPlayer {
  seekTo(s: number, allowSeekAhead: boolean): void;
  playVideo(): void;
  getCurrentTime(): number;
  getDuration(): number;
  getVideoData?(): { isLive?: boolean };
  destroy(): void;
}
interface YTApi {
  Player: new (el: HTMLElement, opts: Record<string, unknown>) => YTPlayer;
}
declare global {
  interface Window {
    YT?: YTApi;
    onYouTubeIframeAPIReady?: () => void;
  }
}

let apiPromise: Promise<YTApi> | null = null;
function loadYT(): Promise<YTApi> {
  if (window.YT?.Player) return Promise.resolve(window.YT);
  if (!apiPromise) {
    apiPromise = new Promise<YTApi>((resolve, reject) => {
      const prev = window.onYouTubeIframeAPIReady;
      window.onYouTubeIframeAPIReady = () => {
        prev?.();
        resolve(window.YT as YTApi);
      };
      const s = document.createElement("script");
      s.src = "https://www.youtube.com/iframe_api";
      s.async = true;
      s.onerror = () => {
        apiPromise = null;
        reject(new Error("YouTube API indisponível"));
      };
      document.head.appendChild(s);
    });
  }
  return apiPromise;
}

export function YouTubePlayer({ videoId, ref }: { videoId: string | null; ref?: Ref<PlayerHandle> }) {
  const hostRef = useRef<HTMLDivElement>(null);
  // Só é preenchido no onReady: antes disso os métodos do YT.Player ainda não existem.
  const playerRef = useRef<YTPlayer | null>(null);
  const pendingSeek = useRef<number | null>(null);
  const [failed, setFailed] = useState(false);

  useImperativeHandle(
    ref,
    () => ({
      seekTo(seconds: number) {
        const p = playerRef.current;
        if (!p) {
          // Clique antes do onReady: enfileira (vale o último) e aplica quando ficar pronto.
          pendingSeek.current = seconds;
          return;
        }
        p.seekTo(Math.max(0, seconds), true);
        p.playVideo();
      },
      getCurrentTime() {
        const p = playerRef.current;
        return p ? p.getCurrentTime() : null;
      },
      getDuration() {
        const p = playerRef.current;
        return p ? p.getDuration() : null;
      },
      isLive() {
        return playerRef.current?.getVideoData?.().isLive === true;
      },
    }),
    [],
  );

  useEffect(() => {
    const host = hostRef.current;
    if (!host || !videoId) return;
    let cancelled = false;
    let instance: YTPlayer | null = null;
    pendingSeek.current = null;
    setFailed(false);
    loadYT()
      .then((YT) => {
        if (cancelled) return;
        // O YT substitui o elemento por um iframe: usamos um filho criado à mão
        // para não confundir o React.
        const el = document.createElement("div");
        host.appendChild(el);
        instance = new YT.Player(el, {
          videoId,
          host: "https://www.youtube-nocookie.com",
          width: "100%",
          height: "100%",
          playerVars: { rel: 0, playsinline: 1, modestbranding: 1, origin: window.location.origin },
          events: {
            onReady: () => {
              if (cancelled || !instance) return;
              playerRef.current = instance;
              const pending = pendingSeek.current;
              pendingSeek.current = null;
              if (pending != null) {
                instance.seekTo(Math.max(0, pending), true);
                instance.playVideo();
              }
            },
          },
        });
      })
      .catch(() => !cancelled && setFailed(true));
    return () => {
      cancelled = true;
      try {
        instance?.destroy();
      } catch {
        /* ignore */
      }
      playerRef.current = null;
      pendingSeek.current = null;
      host.replaceChildren();
    };
  }, [videoId]);

  return (
    <div className="player-frame">
      {videoId ? (
        <div ref={hostRef} className="player-host" />
      ) : (
        <div className="player-empty">O vídeo deste debate ainda não foi configurado.</div>
      )}
      {failed && (
        <div className="player-empty">
          Não foi possível carregar o player do YouTube. Verifique sua conexão ou assista diretamente no YouTube.
        </div>
      )}
    </div>
  );
}
