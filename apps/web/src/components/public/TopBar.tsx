"use client";

import { memo } from "react";
import type { Candidate, DebateStatus } from "@debate/shared";
import { debatePayload } from "@/lib/share";
import { STATUS_LABEL, fmtTime } from "@/lib/format";
import { ThemeToggle } from "../ThemeToggle";
import { ShareMenu } from "./ShareMenu";
import { IconContract, IconExpand, IconShare } from "./ui";
import { Viewers } from "./Viewers";

function ShareButton({ title, candidates }: { title: string; candidates: Candidate[] }) {
  return (
    <ShareMenu
      getPayload={() => debatePayload(title, candidates)}
      className="pv-iconbtn pv-share"
      ariaLabel="Compartilhar esta página"
      title="Compartilhar"
    >
      <IconShare size={17} />
      <span className="pv-share-label">Compartilhar</span>
    </ShareMenu>
  );
}

export const TopBar = memo(function TopBar({
  title,
  candidates,
  status,
  elapsedS,
  showClock,
  viewers,
  tv,
  onToggleTv,
}: {
  title: string;
  candidates: Candidate[];
  status: DebateStatus;
  elapsedS: number;
  showClock: boolean;
  viewers: { count: number; waiting: boolean } | null;
  /** Modo TV ligado */
  tv: boolean;
  onToggleTv: () => void;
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
      {status !== "idle" && (
        <span className={`pv-status is-${status}`}>
          {status === "live" && <span className="pv-live-dot" aria-hidden="true" />}
          <span>{STATUS_LABEL[status]}</span>
          {showClock && elapsedS > 0 && (
            <span className="pv-status-clock" title="Tempo de debate">
              {fmtTime(elapsedS)}
            </span>
          )}
        </span>
      )}
      {viewers && <Viewers count={viewers.count} waiting={viewers.waiting} />}
      <ShareButton title={title} candidates={candidates} />
      <ThemeToggle className="pv-iconbtn pv-theme" />
      <button
        type="button"
        className="pv-iconbtn pv-tvbtn"
        data-tour="tv"
        aria-pressed={tv}
        aria-label="Tela cheia"
        title={tv ? "Sair da tela cheia (Esc)" : "Tela cheia (F)"}
        onClick={onToggleTv}
      >
        {tv ? <IconContract size={17} /> : <IconExpand size={17} />}
      </button>
    </header>
  );
});
