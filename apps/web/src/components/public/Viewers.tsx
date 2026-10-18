"use client";

import { memo, useEffect, useRef, useState } from "react";
import { IconEye } from "./ui";

/** 48312 → "48.312" (sem Intl: servidor e navegador geram o mesmo texto). */
export function fmtInt(n: number): string {
  return String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ".");
}

/**
 * Audiência da página. Anima as mudanças do contador sem interferir na sua origem.
 */
export const Viewers = memo(function Viewers({ count, waiting }: { count: number; waiting: boolean }) {
  const [shown, setShown] = useState(count);
  const from = useRef(count);
  useEffect(() => {
    const start = from.current;
    if (start === count) return;
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (reduce || document.hidden) {
      from.current = count;
      setShown(count);
      return;
    }
    const t0 = performance.now();
    const dur = 900;
    let raf = 0;
    const step = (t: number) => {
      const k = Math.min(1, (t - t0) / dur);
      const e = 1 - Math.pow(1 - k, 3);
      const v = Math.round(start + (count - start) * e);
      from.current = v;
      setShown(v);
      if (k < 1) raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [count]);

  return (
    <span className="pv-viewers" title={waiting ? "Pessoas aguardando o debate neste site" : "Pessoas acompanhando o debate neste site agora"}>
      <IconEye size={14} />
      <b className="pv-tabular">{fmtInt(shown)}</b>
      <span className="pv-viewers-word" aria-hidden="true">{waiting ? "aguardando" : "assistindo"}</span>
      <span className="sr-only"> pessoas {waiting ? "aguardando o debate" : "acompanhando agora"} neste site</span>
    </span>
  );
});
