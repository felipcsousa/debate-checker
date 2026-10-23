"use client";

import { useEffect, useState } from "react";
import type { DebateStatus } from "@debate/shared";
import { audienceDisplay, PRESENCE_INTERVAL_MS } from "./audience";
import { startPoller, type PollResult } from "./poller";
import { visitorId } from "./visitor";

export function useAudience(slug: string, status: DebateStatus, startsAt: string | null) {
  const [sample, setSample] = useState<{ slug: string; count: number; skew: number; at: number } | null>(null);
  const [now, setNow] = useState<number | null>(null);
  const active = status === "idle" || status === "live";

  useEffect(() => {
    if (!active) return;
    const id = visitorId();
    async function heartbeat(signal: AbortSignal): Promise<PollResult> {
      const res = await fetch(`/api/debates/${encodeURIComponent(slug)}/presence`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ visitorId: id }),
        cache: "no-store",
        signal,
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      if (!signal.aborted && Number.isInteger(data.count) && data.count >= 0 && Number.isFinite(data.now)) {
        setSample({ slug, count: data.count, skew: data.now - Date.now(), at: Date.now() });
      }
      return { ok: true };
    }
    // Uma falha na presença não interrompe o player nem o feed do debate: segue no mesmo ritmo, sem avisar ninguém.
    const poller = startPoller({ tick: heartbeat, intervalMs: PRESENCE_INTERVAL_MS, retryMs: PRESENCE_INTERVAL_MS });
    // Ao fechar a aba, avisa o servidor para tirar a presença na hora (best effort).
    const onPageHide = () => {
      // keepalive sobrevive ao fechamento da aba; se falhar, a presença expira sozinha em 90 s.
      fetch(`/api/debates/${encodeURIComponent(slug)}/presence`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ visitorId: id, leave: true }),
        keepalive: true,
      }).catch(() => {});
    };
    window.addEventListener("pagehide", onPageHide);
    return () => {
      poller.stop();
      window.removeEventListener("pagehide", onPageHide);
    };
  }, [slug, active]);

  const current = sample?.slug === slug ? sample : null;
  const skew = current?.skew ?? 0;
  useEffect(() => {
    if (!active) return;
    const tick = () => setNow(Date.now() + skew);
    tick();
    const timer = setInterval(tick, 1000);
    return () => clearInterval(timer);
  }, [active, skew]);

  // Nunca mantém uma contagem real velha se os heartbeats pararem de responder.
  const real = current && Date.now() - current.at < 90_000 ? current.count : null;
  return now == null ? null : audienceDisplay(status, startsAt, now, real);
}
