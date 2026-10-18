"use client";

import { useEffect, useState } from "react";
import type { DebateStatus } from "@debate/shared";
import { audienceDisplay, PRESENCE_INTERVAL_MS, VISITOR_ID_RE } from "./audience";

const VISITOR_KEY = "dc-visitor";
let memoryVisitor: string | undefined;

function visitorId(): string {
  try {
    const saved = localStorage.getItem(VISITOR_KEY);
    if (saved && VISITOR_ID_RE.test(saved)) return saved;
    const id = (memoryVisitor ??= crypto.randomUUID());
    localStorage.setItem(VISITOR_KEY, id);
    return id;
  } catch {
    return (memoryVisitor ??= crypto.randomUUID());
  }
}

export function useAudience(slug: string, status: DebateStatus, startsAt: string | null) {
  const [sample, setSample] = useState<{ slug: string; count: number; skew: number; at: number } | null>(null);
  const [now, setNow] = useState<number | null>(null);
  const active = status === "idle" || status === "live";

  useEffect(() => {
    if (!active) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let controller: AbortController | undefined;
    const id = visitorId();
    async function heartbeat() {
      if (stopped || document.hidden) return;
      controller?.abort();
      const mine = new AbortController();
      controller = mine;
      const timeout = setTimeout(() => mine.abort(), 8000);
      try {
        const res = await fetch(`/api/debates/${encodeURIComponent(slug)}/presence`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ visitorId: id }),
          cache: "no-store",
          signal: mine.signal,
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = await res.json();
        if (!stopped && !mine.signal.aborted && Number.isInteger(data.count) && data.count >= 0 && Number.isFinite(data.now)) {
          setSample({ slug, count: data.count, skew: data.now - Date.now(), at: Date.now() });
        }
      } catch {
        // Uma falha na presença não interrompe o player nem o feed do debate.
      } finally {
        clearTimeout(timeout);
        if (!stopped && !document.hidden && controller === mine) {
          timer = setTimeout(heartbeat, PRESENCE_INTERVAL_MS * (0.9 + Math.random() * 0.2));
        }
      }
    }
    const onVisibility = () => {
      clearTimeout(timer);
      if (document.hidden) controller?.abort();
      else void heartbeat();
    };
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
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("pagehide", onPageHide);
    void heartbeat();
    return () => {
      stopped = true;
      clearTimeout(timer);
      controller?.abort();
      document.removeEventListener("visibilitychange", onVisibility);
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
