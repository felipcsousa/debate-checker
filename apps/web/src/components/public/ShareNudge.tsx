"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { Candidate } from "@debate/shared";
import { canNativeShare, copyShare, debatePayload, shareOrCopy, shareToNetwork } from "@/lib/share";
import { IconClose, IconLink, IconShare, IconWhatsApp } from "./ui";

/** Tempo com a aba visível até o lembrete aparecer (com ?nudge=1, ~3 s para teste). */
const SHOW_AFTER_MS = 10 * 60_000;
const SHOW_AFTER_TEST_MS = 3_000;
/** Some sozinho depois disso (pausa com mouse/foco em cima). */
const AUTO_CLOSE_MS = 25_000;
/** Duração da transição de saída (casa com nudge.css). */
const LEAVE_MS = 260;

function seenKey(slug: string) {
  return `dc-nudge:${slug}`;
}
function wasSeen(slug: string): boolean {
  try {
    return window.localStorage.getItem(seenKey(slug)) === "1";
  } catch {
    return false;
  }
}
function markSeen(slug: string) {
  try {
    window.localStorage.setItem(seenKey(slug), "1");
  } catch {
    /* sem armazenamento: vale só nesta visita */
  }
}

/**
 * Lembrete discreto de compartilhar, no rodapé da página pública. Conta só o tempo com a aba
 * visível; ao chegar em 10 min mostra o cartão uma vez por debate por navegador (localStorage).
 * Nunca aparece no modo TV. Nada é renderizado até o cliente montar (sem hydration mismatch).
 */
export function ShareNudge({ slug, title, candidates, tv }: { slug: string; title: string; candidates: Candidate[]; tv: boolean }) {
  const [open, setOpen] = useState(false); // no DOM
  const [shown, setShown] = useState(false); // classe de entrada (transição)
  const [paused, setPaused] = useState(false);
  const [native, setNative] = useState(false);
  const tvRef = useRef(tv);
  tvRef.current = tv;
  const leaveTimer = useRef<ReturnType<typeof setTimeout>>(undefined);

  const dismiss = useCallback(() => {
    setShown(false);
    clearTimeout(leaveTimer.current);
    leaveTimer.current = setTimeout(() => setOpen(false), LEAVE_MS);
  }, []);

  // Acumula o tempo visível; ao chegar no limite, mostra (uma vez).
  useEffect(() => {
    let test = false;
    try {
      test = new URLSearchParams(window.location.search).get("nudge") === "1";
    } catch {
      /* sem query */
    }
    if (!test && wasSeen(slug)) return;
    const target = test ? SHOW_AFTER_TEST_MS : SHOW_AFTER_MS;
    let acc = 0;
    let last = Date.now();
    let raf = 0;
    const id = window.setInterval(() => {
      const now = Date.now();
      // aba oculta ou modo TV: não conta
      if (document.visibilityState === "visible" && !tvRef.current) acc += now - last;
      last = now;
      if (acc < target) return;
      window.clearInterval(id);
      markSeen(slug);
      setNative(canNativeShare());
      setOpen(true);
      // dois quadros: o elemento entra no DOM no estado "fora" e só então transiciona
      raf = requestAnimationFrame(() => {
        raf = requestAnimationFrame(() => setShown(true));
      });
    }, 500);
    return () => {
      window.clearInterval(id);
      cancelAnimationFrame(raf);
    };
  }, [slug]);

  // Entrou no modo TV com o cartão aberto: some na hora.
  useEffect(() => {
    if (!tv || !open) return;
    clearTimeout(leaveTimer.current);
    setShown(false);
    setOpen(false);
  }, [tv, open]);

  // Esc fecha.
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !e.defaultPrevented) dismiss();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open, dismiss]);

  // Fecha sozinho em 25 s; o tempo restante é guardado quando pausa (hover/foco).
  const remaining = useRef(AUTO_CLOSE_MS);
  useEffect(() => {
    if (!open) {
      remaining.current = AUTO_CLOSE_MS;
      return;
    }
    if (!shown || paused) return;
    const start = Date.now();
    const id = window.setTimeout(dismiss, remaining.current);
    return () => {
      window.clearTimeout(id);
      remaining.current = Math.max(1_500, remaining.current - (Date.now() - start));
    };
  }, [open, shown, paused, dismiss]);

  useEffect(() => () => clearTimeout(leaveTimer.current), []);

  if (!open || tv) return null;

  const onShare = () => {
    try {
      void shareOrCopy(debatePayload(title, candidates));
    } catch {
      /* compartilhar nunca pode derrubar a página */
    }
    dismiss();
  };
  const onWhatsApp = () => {
    shareToNetwork("whatsapp", debatePayload(title, candidates));
    dismiss();
  };
  const onCopy = () => {
    void copyShare(debatePayload(title, candidates));
    dismiss();
  };

  return (
    <div
      className={`pv-nudge${shown ? " is-in" : ""}`}
      role="region"
      aria-label="Convite para compartilhar"
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      onFocus={() => setPaused(true)}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setPaused(false);
      }}
    >
      <span className="pv-nudge-timer" style={{ ["--nudge-ms" as string]: `${AUTO_CLOSE_MS}ms`, animationPlayState: paused ? "paused" : undefined }} aria-hidden="true" />
      <div className="pv-nudge-text">
        <strong className="pv-nudge-title">Tá curtindo?</strong>
        <span className="pv-nudge-msg pv-nudge-long">
          {native
            ? "Chame a galera pra acompanhar com checagem ao vivo: manda no Instagram, WhatsApp ou grupo da família."
            : "Chame a galera pra acompanhar com checagem ao vivo: mande no WhatsApp ou cole o link no story do Instagram."}
        </span>
        <span className="pv-nudge-msg pv-nudge-short">Manda pra galera.</span>
      </div>
      <div className="pv-nudge-actions">
        {native ? (
          <button type="button" className="pv-nudge-btn is-main" onClick={onShare}>
            <IconShare size={15} />
            <span>Compartilhar</span>
          </button>
        ) : (
          <>
            <button type="button" className="pv-nudge-btn is-main" onClick={onWhatsApp}>
              <IconWhatsApp size={15} />
              <span>WhatsApp</span>
            </button>
            <button type="button" className="pv-nudge-btn" aria-label="Copiar link" onClick={onCopy}>
              <IconLink size={15} />
              <span>Copiar link</span>
            </button>
          </>
        )}
      </div>
      <button type="button" className="pv-nudge-x" aria-label="Fechar lembrete" title="Fechar (Esc)" onClick={dismiss}>
        <IconClose size={15} />
      </button>
    </div>
  );
}
