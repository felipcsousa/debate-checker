"use client";

import { memo } from "react";
import type { Candidate, DebateStatus } from "@debate/shared";
import { shareDebate } from "@/lib/share";
import { fmtTime } from "@/lib/format";
import { ThemeToggle } from "../ThemeToggle";
import { IconShare } from "./ui";
import { MIN_VIEWERS_SHOWN, Viewers } from "./Viewers";

const STATUS_TEXT: Record<DebateStatus, string> = {
  idle: "Em breve",
  live: "Ao vivo",
  stopping: "Encerrando",
  ended: "Encerrado",
};

function ShareButton({ title, candidates }: { title: string; candidates: Candidate[] }) {
  return (
    <button
      type="button"
      className="pv-iconbtn pv-share"
      aria-label="Compartilhar esta página"
      title="Compartilhar"
      onClick={() => void shareDebate(title, candidates)}
    >
      <IconShare size={17} />
    </button>
  );
}

export const TopBar = memo(function TopBar({
  title,
  candidates,
  status,
  elapsedS,
  showClock,
  viewers,
}: {
  title: string;
  candidates: Candidate[];
  status: DebateStatus;
  elapsedS: number;
  showClock: boolean;
  /** pessoas assistindo agora (valor real do YouTube) ou null */
  viewers: number | null;
}) {
  return (
    <header className="pv-top">
      <a className="pv-brand" href="/" aria-label="Checagem ao vivo: ver todos os debates">
        <span className="pv-brand-mark" aria-hidden="true">
          <i />
        </span>
        <span className="pv-brand-text">Checagem ao vivo</span>
      </a>
      <h1 className="pv-title">{title}</h1>
      <span className="pv-grow" />
      <span className={`pv-status is-${status}`}>
        {status === "live" && <span className="pv-live-dot" aria-hidden="true" />}
        <span>{STATUS_TEXT[status]}</span>
        {showClock && elapsedS > 0 && (
          <span className="pv-status-clock" title="Tempo de debate">
            {fmtTime(elapsedS)}
          </span>
        )}
      </span>
      {status === "live" && viewers != null && viewers >= MIN_VIEWERS_SHOWN && <Viewers count={viewers} />}
      <ShareButton title={title} candidates={candidates} />
      <ThemeToggle className="pv-iconbtn pv-theme" />
    </header>
  );
});
