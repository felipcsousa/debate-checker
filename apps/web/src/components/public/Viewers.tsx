"use client";

import { memo, useEffect, useRef, useState } from "react";
import { IconEye } from "./ui";

/** Abaixo disso o número não impressiona nem informa: o selo fica escondido. */
export const MIN_VIEWERS_SHOWN = 1000;

/** 48312 → "48.312" (sem Intl: servidor e navegador geram o mesmo texto). */
export function fmtInt(n: number): string {
  return String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ".");
}

/**
 * Número real de pessoas assistindo à transmissão no YouTube (o worker atualiza a cada
 * ~2 min). Entre dois valores reais, o número desliza suavemente; nunca inventa nada.
 */
export const Viewers = memo(function Viewers({ count }: { count: number }) {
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
    <span className="pv-viewers" title="Pessoas assistindo à transmissão no YouTube agora">
      <IconEye size={14} />
      <b className="pv-tabular">{fmtInt(shown)}</b>
      <span className="pv-viewers-word">assistindo</span>
      <span className="sr-only"> pessoas assistindo agora</span>
    </span>
  );
});
