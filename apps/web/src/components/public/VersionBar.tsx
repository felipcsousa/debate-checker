"use client";

import { memo } from "react";
import type { Version } from "@/lib/version";
import { IconInfo } from "./ui";

export type { Version } from "@/lib/version";

/**
 * Faixa sob o placar nos debates com histórico v1 (e na prévia do editor): alterna entre "Revisada (v2)", o padrão,
 * e "Ao vivo (v1)" e abre "O que mudou". A escolha vai para a URL (?v=2), então o link leva quem abrir para a mesma versão.
 */
export const VersionBar = memo(function VersionBar({
  version,
  onChange,
  onChanges,
  loading,
  failed,
}: {
  version: Version;
  onChange: (v: Version) => void;
  onChanges: () => void;
  /** a v2 está sendo baixada */
  loading: boolean;
  /** a v2 não carregou: o placar segue na versão ao vivo */
  failed: boolean;
}) {
  return (
    <div className="pv-ver">
      <div className="pv-ver-row">
        <span className="pv-ver-label" id="pv-ver-label">
          Análise
        </span>
        <div className="pv-seg" role="group" aria-labelledby="pv-ver-label">
          <button type="button" aria-pressed={version === "2"} onClick={() => onChange("2")}>
            Revisada (v2)
          </button>
          <button type="button" aria-pressed={version === "1"} onClick={() => onChange("1")}>
            Ao vivo (v1)
          </button>
        </div>
        <button type="button" className="pv-link pv-ver-changes" onClick={onChanges}>
          <IconInfo size={14} />
          O que mudou
        </button>
      </div>
      {version === "2" && (loading || failed) && (
        <p className="pv-ver-note" role="status">
          {failed ? "Não foi possível carregar a versão revisada agora. O placar continua na versão ao vivo (v1)." : "Carregando a versão revisada…"}
        </p>
      )}
    </div>
  );
});
