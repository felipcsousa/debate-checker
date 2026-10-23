"use client";

import { useEffect, useImperativeHandle, useRef, useState, type Ref } from "react";
import type { PlayerHandle } from "./player";
import "@/styles/player.css";

/** Player oficial da Globo (g1/Globoplay): getCurrentTime e isPlaying devolvem Promise. */
interface WMPlayer {
  attachTo(el: HTMLElement): void;
  playVideo(): unknown;
  seek(seconds: number): unknown;
  getCurrentTime(): Promise<number> | number;
  destroy(): void;
  readyPromise?: Promise<unknown>;
}
interface WMApi {
  Player: new (opts: Record<string, unknown>) => WMPlayer;
}
declare global {
  interface Window {
    WM?: WMApi;
  }
}

const SDK_URL = "https://s3.glbimg.com/v1/AUTH_e1b09a2d222b4900a437a46914be81e5/api/stable/web/api.min.js";
/** Sem ficar pronto em tanto tempo, desiste (o VideoPlayer cai para o YouTube ou a segunda tela). */
const READY_TIMEOUT_MS = 20_000;
/** Intervalo de leitura da posição: getCurrentTime é assíncrono, então o valor fica em cache. */
const POLL_MS = 500;

let apiPromise: Promise<WMApi> | null = null;
function loadWM(): Promise<WMApi> {
  if (window.WM?.Player) return Promise.resolve(window.WM);
  if (!apiPromise) {
    apiPromise = new Promise<WMApi>((resolve, reject) => {
      const s = document.createElement("script");
      s.src = SDK_URL;
      s.async = true;
      s.onload = () => {
        if (window.WM?.Player) resolve(window.WM);
        else {
          apiPromise = null;
          s.remove();
          reject(new Error("API da Globo sem WM.Player"));
        }
      };
      s.onerror = () => {
        apiPromise = null;
        s.remove();
        reject(new Error("API da Globo indisponível"));
      };
      document.head.appendChild(s);
    });
  }
  return apiPromise;
}

export function GloboPlayer({
  videoId,
  ref,
  onFail,
}: {
  videoId: string;
  ref?: Ref<PlayerHandle>;
  /** Chamado quando o player não carrega ou dá erro antes de tocar. */
  onFail?: () => void;
}) {
  const hostRef = useRef<HTMLDivElement>(null);
  // Só é preenchido quando o player fica pronto (seek antes disso não vale).
  const playerRef = useRef<WMPlayer | null>(null);
  const pendingSeek = useRef<number | null>(null);
  // Última posição lida pelo polling (null até a primeira leitura).
  const timeRef = useRef<number | null>(null);
  const onFailRef = useRef(onFail);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    onFailRef.current = onFail;
  }, [onFail]);

  useImperativeHandle(
    ref,
    () => ({
      seekTo(seconds: number) {
        const p = playerRef.current;
        const s = Math.max(0, seconds);
        if (!p) {
          // Clique antes de ficar pronto: enfileira (vale o último) e aplica depois.
          pendingSeek.current = s;
          return;
        }
        try {
          p.seek(s);
          p.playVideo();
          timeRef.current = s;
        } catch {
          /* ignore */
        }
      },
      getCurrentTime() {
        return playerRef.current ? timeRef.current : null;
      },
      // Sem ponta ao vivo conhecida: o botão "ao vivo" e a calibração do editor não se aplicam.
      getDuration() {
        return null;
      },
      isLive() {
        return false;
      },
    }),
    [],
  );

  useEffect(() => {
    const host = hostRef.current;
    if (!host || !videoId) return;
    let cancelled = false;
    let instance: WMPlayer | null = null;
    let ready = false;
    let played = false;
    let poll: ReturnType<typeof setInterval> | null = null;
    let timeout: ReturnType<typeof setTimeout> | null = null;
    pendingSeek.current = null;
    timeRef.current = null;
    setFailed(false);

    const fail = () => {
      if (cancelled) return;
      cancelled = true;
      setFailed(true);
      cleanup();
      onFailRef.current?.();
    };
    const cleanup = () => {
      if (poll) clearInterval(poll);
      if (timeout) clearTimeout(timeout);
      poll = timeout = null;
      try {
        instance?.destroy();
      } catch {
        /* ignore */
      }
      instance = null;
      playerRef.current = null;
      host.replaceChildren();
    };
    const markReady = () => {
      if (cancelled || ready || !instance) return;
      ready = true;
      if (timeout) clearTimeout(timeout);
      timeout = null;
      const p = instance;
      playerRef.current = p;
      poll = setInterval(() => {
        try {
          Promise.resolve(p.getCurrentTime())
            .then((t) => {
              if (!cancelled && typeof t === "number" && Number.isFinite(t)) timeRef.current = t;
            })
            .catch(() => {});
        } catch {
          /* ignore */
        }
      }, POLL_MS);
      const pending = pendingSeek.current;
      pendingSeek.current = null;
      if (pending != null) {
        try {
          p.seek(pending);
          p.playVideo();
          timeRef.current = pending;
        } catch {
          /* ignore */
        }
      }
    };

    // O prazo começa antes de baixar o SDK: download parado também aciona o onFail.
    timeout = setTimeout(() => {
      if (!ready) fail();
    }, READY_TIMEOUT_MS);
    loadWM()
      .then((WM) => {
        if (cancelled) return;
        // O SDK monta o próprio iframe dentro do elemento; um filho criado à mão não confunde o React.
        const el = document.createElement("div");
        host.appendChild(el);
        instance = new WM.Player({
          videosIDs: videoId,
          width: "100%",
          height: "100%",
          autoPlay: false,
          onReady: markReady,
          onPlay: () => {
            played = true;
          },
          // Erro depois de já ter tocado (ex.: anúncio, rede) não derruba o player.
          onError: () => {
            if (!played) fail();
          },
        });
        instance.attachTo(el);
        instance.readyPromise?.then(markReady, () => {});
      })
      .catch(() => fail());
    return () => {
      cancelled = true;
      cleanup();
      pendingSeek.current = null;
      timeRef.current = null;
    };
  }, [videoId]);

  return (
    <div className="player-frame">
      <div ref={hostRef} className="player-host player-host-globo" />
      {failed && (
        <div className="player-empty">
          Não foi possível carregar o player da Globo. Verifique sua conexão ou assista diretamente no g1.
        </div>
      )}
    </div>
  );
}
