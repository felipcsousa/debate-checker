"use client";

import { memo, useEffect, useState } from "react";
import type { Candidate, DebateStatus } from "@debate/shared";
import { Avatar, IconLive, IconPin, candVars } from "./ui";

/** Atraso (s) em relação à ponta ao vivo a partir do qual oferecemos "Voltar ao vivo". */
const BEHIND_S = 25;

function BackToLive({ getLag, onGoLive }: { getLag: () => number | null; onGoLive: () => void }) {
  const [behind, setBehind] = useState(false);
  useEffect(() => {
    const tick = () => {
      if (document.hidden) return;
      const lag = getLag();
      setBehind(lag != null && lag > BEHIND_S);
    };
    tick();
    const id = setInterval(tick, 1500);
    return () => clearInterval(id);
  }, [getLag]);
  if (!behind) return null;
  return (
    <button type="button" className="pv-golive" onClick={() => (onGoLive(), setBehind(false))}>
      <IconLive size={14} />
      Voltar ao vivo
    </button>
  );
}

/**
 * Faixa "falando agora" logo abaixo do vídeo: quem tem a palavra e as últimas palavras
 * transcritas (texto parcial do trecho atual). No celular gruda no topo.
 */
export const NowBar = memo(function NowBar({
  status,
  liveText,
  liveCand,
  liveName,
  inBreak,
  lastCand,
  lastName,
  lastText,
  getLag,
  onGoLive,
  pinned,
  onTogglePin,
}: {
  status: DebateStatus;
  liveText: string;
  liveCand: Candidate | null;
  liveName: string | null;
  inBreak: boolean;
  /** último trecho já transcrito (quando não há texto parcial) */
  lastCand: Candidate | null;
  lastName: string | null;
  lastText: string;
  getLag: () => number | null;
  onGoLive: () => void;
  pinned: boolean;
  onTogglePin: () => void;
}) {
  const live = status === "live";
  let eyebrow: string;
  let who: Candidate | null = null;
  let name: string | null = null;
  let text = "";
  let tone: "speaking" | "recent" | "idle" | "break" = "idle";

  if (live && inBreak && !liveCand) {
    eyebrow = "Intervalo comercial";
    text = "A transcrição volta quando o debate recomeçar.";
    tone = "break";
  } else if (live && liveText) {
    eyebrow = "Falando agora";
    who = liveCand;
    name = liveName;
    text = liveText.length > 260 ? `…${liveText.slice(-260)}` : liveText;
    tone = "speaking";
  } else if (live && lastText) {
    eyebrow = "Último trecho";
    who = lastCand;
    name = lastName;
    text = lastText.length > 220 ? `…${lastText.slice(-220)}` : lastText;
    tone = "recent";
  } else {
    eyebrow = live ? "Ao vivo" : status === "stopping" ? "Encerrando" : status === "ended" ? "Debate encerrado" : "Aguardando";
    text = live
      ? "A transcrição do trecho atual aparece aqui, em tempo real."
      : status === "ended"
        ? "Toque em qualquer horário ou na linha do tempo para rever o trecho."
        : status === "stopping"
          ? "Encerrando a transmissão…"
          : "Aguardando o início do debate.";
  }

  return (
    <div className={`pv-now is-${tone} ${who ? "pv-cv has-cand" : ""}`} style={who ? candVars(who) : undefined}>
      <div className="pv-now-head">
        {tone === "speaking" && (
          <span className="pv-eq" aria-hidden="true">
            <i />
            <i />
            <i />
            <i />
          </span>
        )}
        <span className="pv-now-eyebrow">{eyebrow}</span>
        {name && (
          <span className="pv-now-who">
            {who && <Avatar candidate={who} size={20} />}
            <b>{name}</b>
            {who?.party && <small>{who.party}</small>}
          </span>
        )}
        <span className="pv-grow" />
        {live && <BackToLive getLag={getLag} onGoLive={onGoLive} />}
        <button
          type="button"
          className={`pv-pinbtn ${pinned ? "is-on" : ""}`}
          aria-pressed={pinned}
          onClick={onTogglePin}
          title={pinned ? "Soltar o vídeo (rola com a página)" : "Fixar o vídeo no topo"}
        >
          <IconPin size={14} />
          <span>{pinned ? "Vídeo fixo" : "Fixar vídeo"}</span>
        </button>
      </div>
      <p className="pv-now-text">
        <span>
          {text}
          {tone === "speaking" && <i className="pv-caret" aria-hidden="true" />}
        </span>
      </p>
    </div>
  );
});
