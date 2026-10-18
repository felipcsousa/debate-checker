"use client";

import { useEffect } from "react";
import type { DebateStatus } from "@debate/shared";

/** Intervalo do evento "assistindo". Abaixo dos 30 min em que o GA4 encerra a sessão e tira a pessoa do tempo real. */
export const GA_HEARTBEAT_MS = 5 * 60_000;

type Gtag = (command: "event", name: string, params: Record<string, string | number>) => void;

/**
 * Quem só assiste não clica em nada, e sem eventos o GA4 parte a sessão e some com a pessoa do tempo real
 * depois de 30 min. Enquanto a aba está visível e o debate não acabou, manda "assistindo" a cada 5 min.
 * Vai direto para o Google: não toca no nosso servidor.
 */
export function useGaHeartbeat(slug: string, status: DebateStatus) {
  const active = status === "idle" || status === "live";

  useEffect(() => {
    if (!active) return;
    const fase = status === "live" ? "ao_vivo" : "pre_debate";
    const timer = setInterval(() => {
      if (document.visibilityState !== "visible") return;
      const gtag = (window as unknown as { gtag?: Gtag }).gtag;
      gtag?.("event", "assistindo", { debate: slug, fase, minutos: GA_HEARTBEAT_MS / 60_000 });
    }, GA_HEARTBEAT_MS);
    return () => clearInterval(timer);
  }, [active, slug, status]);
}
