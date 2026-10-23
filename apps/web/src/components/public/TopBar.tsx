"use client";

import { memo, useCallback, useEffect, useId, useRef, useState } from "react";
import type { Candidate, DebateStatus } from "@debate/shared";
import { debatePayload } from "@/lib/share";
import { STATUS_LABEL, fmtTime } from "@/lib/format";
import { ThemeToggle } from "../ThemeToggle";
import { ShareMenu } from "./ShareMenu";
import { IconContract, IconExpand, IconMenu, IconShare } from "./ui";
import { Viewers } from "./Viewers";

/** Seções do site (mesmos destinos do cabeçalho do site; a página do debate é um app de altura da janela e não usa o SiteHeader). */
const SECTIONS: ReadonlyArray<{ label: string; href: string }> = [
  { label: "Debates", href: "/" },
  { label: "Checagens", href: "/checagens" },
  { label: "Candidatos", href: "/candidatos" },
  { label: "Metodologia", href: "/metodologia" },
];

/**
 * Menu "Seções": botão com popover de links. Esc e clique fora fecham; Esc devolve o foco ao botão.
 * Aparece onde as quatro seções não cabem em linha (ver chrome.css).
 */
function SectionsMenu() {
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLSpanElement>(null);
  const btn = useRef<HTMLButtonElement>(null);
  const id = useId();
  const close = useCallback(() => setOpen(false), []);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      // preventDefault: o Esc do Modo TV (useTvMode) respeita e não sai da tela cheia por causa do menu.
      e.preventDefault();
      setOpen(false);
      btn.current?.focus();
    };
    const onDown = (e: PointerEvent) => {
      if (wrap.current && !wrap.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("pointerdown", onDown);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("pointerdown", onDown);
    };
  }, [open]);

  return (
    <span className="pv-sections-menu" ref={wrap}>
      <button
        ref={btn}
        type="button"
        className="pv-iconbtn pv-sections-btn"
        aria-expanded={open}
        aria-controls={id}
        aria-label="Seções do site"
        title="Seções do site"
        onClick={() => setOpen((o) => !o)}
      >
        <IconMenu size={17} />
        <span className="pv-sections-label">Seções</span>
      </button>
      {open && (
        <nav id={id} className="pv-sections-pop" aria-label="Seções do site">
          {SECTIONS.map((n) => (
            <a key={n.href} href={n.href} onClick={close} aria-current={n.href === "/" ? "true" : undefined}>
              {n.label}
            </a>
          ))}
        </nav>
      )}
    </span>
  );
}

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
      <nav className="pv-sections" aria-label="Seções do site">
        {SECTIONS.map((n) => (
          <a key={n.href} href={n.href} aria-current={n.href === "/" ? "true" : undefined}>
            {n.label}
          </a>
        ))}
      </nav>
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
      <SectionsMenu />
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
