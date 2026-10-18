"use client";

import { memo } from "react";
import type { Candidate, DebateStatus } from "@debate/shared";
import { debatePayload } from "@/lib/share";
import { STATUS_LABEL, fmtTime } from "@/lib/format";
import { ThemeToggle } from "../ThemeToggle";
import { ShareMenu } from "./ShareMenu";
import { IconShare } from "./ui";
import { MIN_VIEWERS_SHOWN, Viewers } from "./Viewers";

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
        <span>{status === "idle" ? "Em breve" : STATUS_LABEL[status]}</span>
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
