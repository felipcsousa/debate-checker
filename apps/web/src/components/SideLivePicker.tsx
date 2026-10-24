"use client";

import { useEffect, useState } from "react";
import type { SideLive } from "@/lib/side-lives";

const REFRESH_MS = 2 * 60_000;

/**
 * Lista das lives comentadas no ar agora (api/debates/[slug]/lives), para o leitor assistir uma no lugar da arte
 * da segunda tela. Atualiza a cada 2 minutos: os canais trocam o jornal pela cobertura do debate. Sem lives, some.
 */
export function SideLivePicker({
  slug,
  selected,
  onSelect,
}: {
  slug: string;
  selected: string | null;
  onSelect: (live: SideLive) => void;
}) {
  const [lives, setLives] = useState<SideLive[]>([]);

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

  if (lives.length === 0) return null;
  return (
    <div className="player-lives">
      <p className="player-lives-head">
        Lives comentadas no YouTube <span>· só para assistir; a checagem segue o sinal da Globo</span>
      </p>
      <div className="player-lives-list">
        {lives.map((l) => (
          <button
            key={l.videoId}
            type="button"
            className="player-lives-btn"
            aria-pressed={selected === l.videoId}
            onClick={() => onSelect(l)}
          >
            <i aria-hidden="true" />
            {l.name}
          </button>
        ))}
      </div>
    </div>
  );
}
