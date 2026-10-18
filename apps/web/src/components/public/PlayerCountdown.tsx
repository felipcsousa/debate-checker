"use client";

import { useEffect, useState } from "react";
import { brtParts } from "@/lib/live";
import { IconClose } from "./ui";

/**
 * Relógio do cliente corrigido pelo do servidor (`skewMs`), atualizado a cada segundo
 * cheio. null até montar: o HTML vem da CDN e não pode trazer um "agora" congelado
 * (nem divergir na hidratação).
 */
function useNow(skewMs: number, active: boolean): number | null {
  const [now, setNow] = useState<number | null>(null);
  useEffect(() => {
    if (!active) return;
    let t: ReturnType<typeof setTimeout>;
    const tick = () => {
      const n = Date.now() + skewMs;
      setNow(n);
      t = setTimeout(tick, 1000 - (n % 1000) + 15);
    };
    tick();
    const onVis = () => {
      if (!document.hidden) {
        clearTimeout(t);
        tick();
      }
    };
    document.addEventListener("visibilitychange", onVis);
    return () => {
      clearTimeout(t);
      document.removeEventListener("visibilitychange", onVis);
    };
  }, [skewMs, active]);
  return now;
}

const pad = (n: number) => String(n).padStart(2, "0");

function clock(leftS: number): string {
  const d = Math.floor(leftS / 86400);
  const h = Math.floor((leftS % 86400) / 3600);
  const m = Math.floor((leftS % 3600) / 60);
  const s = leftS % 60;
  return `${d > 0 ? `${d}d ` : ""}${pad(h)}:${pad(m)}:${pad(s)}`;
}

/**
 * Selo discreto sobre o vídeo antes do início: "O debate começa em 02:13:45 · Hoje, 20h
 * (Brasília)"; ao zerar, "Começa em breve". Só o selo recebe cliques (o vídeo continua
 * utilizável) e pode ser fechado.
 */
export function PlayerCountdown({ startsAt, skewMs }: { startsAt: string | null; skewMs: number }) {
  const target = startsAt ? Date.parse(startsAt) : NaN;
  const hasTarget = Number.isFinite(target);
  const now = useNow(skewMs, hasTarget);
  const [closed, setClosed] = useState(false);
  if (closed) return null;

  const when = hasTarget ? brtParts(target) : null;
  const today = now != null && when ? brtParts(now).dayKey : null;
  const day =
    when && today != null && when.dayKey === today
      ? "Hoje"
      : when && today != null && when.dayKey === today + 1
        ? "Amanhã"
        : when
          ? `${when.day} de ${when.month}`
          : null;
  const left = hasTarget && now != null ? Math.max(0, Math.ceil((target - now) / 1000)) : null;
  const soon = !hasTarget || left === 0;

  return (
    <div className="pv-cdo">
      <div className="pv-cdo-chip" role="timer" aria-live="off">
        <span className="pv-cdo-dot" aria-hidden="true" />
        {soon ? (
          <b>Começa em breve</b>
        ) : (
          <span>
            O debate começa em{" "}
            <b className="pv-tabular">{left == null ? "--:--:--" : clock(left)}</b>
          </span>
        )}
        {when && (
          <span className="pv-cdo-when">
            {day ? `${day}, ` : ""}
            {when.time} <span>(Brasília)</span>
          </span>
        )}
        <button type="button" className="pv-cdo-x" onClick={() => setClosed(true)} aria-label="Fechar aviso de horário">
          <IconClose size={12} />
        </button>
      </div>
    </div>
  );
}
