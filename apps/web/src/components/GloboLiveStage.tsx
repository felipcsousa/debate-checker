"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import type { SideLive } from "@/lib/side-lives";
import { YouTubePlayer } from "./YouTubePlayer";

const REFRESH_MS = 2 * 60_000;

/**
 * Segunda tela de debate da Globo (o player dela recusa outros domínios): aviso no topo, uma live comentada do
 * YouTube no lugar do vídeo e a fileira das outras para trocar. A lista vem de api/debates/[slug]/lives e é
 * atualizada a cada 2 minutos; a primeira já entra no palco (sem autoplay). Sem lives, fica a arte do debate.
 * Só companhia: a checagem segue o áudio da fonte do debate, não a live escolhida.
 */
export function GloboLiveStage({
  slug,
  art,
  watchUrl,
  switcher,
}: {
  slug: string;
  art: ReactNode;
  watchUrl: string | null;
  switcher: ReactNode;
}) {
  const [lives, setLives] = useState<SideLive[]>([]);
  const [picked, setPicked] = useState<string | null>(null);
  const stageRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let cancelled = false;
    const load = () =>
      fetch(`/api/debates/${encodeURIComponent(slug)}/lives`)
        .then((r) => (r.ok ? r.json() : null))
        .then((d: { lives?: SideLive[] } | null) => {
          if (!cancelled && Array.isArray(d?.lives)) setLives(d.lives);
        })
        .catch(() => {
          /* mantém a lista anterior */
        });
    load();
    const t = setInterval(load, REFRESH_MS);
    return () => {
      cancelled = true;
      clearInterval(t);
    };
  }, [slug]);

  // A escolhida continua no palco mesmo se sair da lista (o canal pode ter trocado de vídeo); sem escolha, a primeira.
  const current = lives.find((l) => l.videoId === picked) ?? (picked ? null : lives[0] ?? null);
  const pick = (l: SideLive) => {
    setPicked(l.videoId);
    const box = stageRef.current;
    if (box && box.getBoundingClientRect().top < 0) box.scrollIntoView({ block: "start", behavior: "smooth" });
  };

  return (
    <div className="glive">
      <div className="glive-notice" role="note">
        <span className="glive-notice-dot" aria-hidden="true" />
        <p>
          <b>A Globo não libera a transmissão oficial fora dos sites dela.</b> A checagem em tempo real segue
          normalmente aqui, com o áudio oficial do debate.
        </p>
        {watchUrl && (
          <a className="glive-notice-link" href={watchUrl} target="_blank" rel="noopener noreferrer">
            Ver no g1 <span aria-hidden="true">↗</span>
          </a>
        )}
      </div>

      <div ref={stageRef} className="glive-stage">
        {current ? <YouTubePlayer key={current.videoId} videoId={current.videoId} /> : art}
      </div>

      {current && (
        <div className="glive-now">
          <span className="glive-live">Ao vivo</span>
          <span className="glive-now-text">
            <b>{current.name}</b>
            {current.title && <span> · {current.title}</span>}
          </span>
        </div>
      )}

      {lives.length > 0 && (
        <div className="glive-rail-wrap">
          <p className="glive-rail-head">
            Lives comentadas <span>· de terceiros, para assistir enquanto checamos</span>
          </p>
          <ul className="glive-rail">
            {lives.map((l) => {
              const on = current?.videoId === l.videoId;
              return (
                <li key={l.videoId}>
                  <button type="button" className="glive-card" aria-pressed={on} onClick={() => pick(l)} title={l.title ?? l.name}>
                    <span className="glive-thumb">
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img src={`https://i.ytimg.com/vi/${l.videoId}/mqdefault_live.jpg`} alt="" loading="lazy" />
                      <span className="glive-thumb-tag">{on ? "Assistindo" : "Ao vivo"}</span>
                    </span>
                    <span className="glive-card-name">{l.name}</span>
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
      )}
      {switcher}
    </div>
  );
}
