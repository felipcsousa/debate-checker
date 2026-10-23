"use client";

import { useEffect, useState } from "react";

/** "Começa em 2 h 14 min" / "Começa em 3 dias". Só depois de montar: o HTML vem da CDN e não pode congelar um "agora". */
function text(leftMs: number): string {
  const min = Math.max(0, Math.floor(leftMs / 60_000));
  if (min < 1) return "Começa em instantes";
  if (min < 60) return `Começa em ${min} min`;
  const h = Math.floor(min / 60);
  if (h < 24) return `Começa em ${h} h ${String(min % 60).padStart(2, "0")} min`;
  const d = Math.floor(h / 24);
  return `Começa em ${d} ${d === 1 ? "dia" : "dias"}`;
}

export function Countdown({ startsAt, className }: { startsAt: number; className?: string }) {
  const [now, setNow] = useState<number | null>(null);
  useEffect(() => {
    const tick = () => setNow(Date.now());
    tick();
    const t = setInterval(tick, 30_000);
    return () => clearInterval(t);
  }, []);
  if (now == null || startsAt - now > 14 * 86_400_000) return null;
  // Depois da hora marcada deixa de contar: o debate pode atrasar, e "começa em instantes" já é o status.
  if (startsAt <= now) return <span className={className}>Começa em instantes</span>;
  return <span className={className}>{text(startsAt - now)}</span>;
}
