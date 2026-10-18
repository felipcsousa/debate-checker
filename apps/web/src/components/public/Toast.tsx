"use client";

import { useEffect, useRef, useState } from "react";
import { TOAST_EVENT } from "@/lib/share";

/** Aviso curto ("Link copiado") no rodapé da tela; anunciado a leitores de tela. */
export function Toast() {
  const [msg, setMsg] = useState<{ text: string; n: number } | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => {
    const on = (e: Event) => {
      const text = (e as CustomEvent<string>).detail;
      if (!text) return;
      setMsg((m) => ({ text, n: (m?.n ?? 0) + 1 }));
      clearTimeout(timer.current);
      timer.current = setTimeout(() => setMsg(null), 2400);
    };
    window.addEventListener(TOAST_EVENT, on);
    return () => {
      window.removeEventListener(TOAST_EVENT, on);
      clearTimeout(timer.current);
    };
  }, []);
  return (
    <div className="pv-toast-wrap" role="status" aria-live="polite">
      {msg && (
        <p key={msg.n} className="pv-toast">
          {msg.text}
        </p>
      )}
    </div>
  );
}
