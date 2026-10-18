"use client";

import { useEffect, useState, type CSSProperties } from "react";
import type { ChatMessage } from "./chat";
import { activePix, pixEndsAt, pixTiming, type PixMessage } from "./pix";

/** Folga após o fim do destaque para o timer não cair um tique antes. */
const SLACK_MS = 30;
const NONE: PixMessage[] = [];

function sameIds(a: readonly PixMessage[], b: readonly PixMessage[]): boolean {
  return a.length === b.length && a.every((m, i) => m.id === b[i].id);
}

/**
 * Apoios via Pix ainda em destaque, mais recentes primeiro. Sem tique por segundo: recalcula
 * quando as mensagens mudam e num único timer marcado para a próxima expiração.
 * Desligado (painel oculto), devolve vazio e não agenda nada.
 */
export function useActivePix(messages: readonly ChatMessage[], enabled = true): PixMessage[] {
  const [list, setList] = useState<PixMessage[]>(NONE);

  useEffect(() => {
    if (!enabled) {
      setList(NONE);
      return;
    }
    let t: ReturnType<typeof setTimeout> | undefined;
    const run = () => {
      const now = Date.now();
      const next = activePix(messages, now);
      setList((prev) => (sameIds(prev, next) ? prev : next.length ? next : NONE));
      if (next.length) t = setTimeout(run, Math.min(...next.map(pixEndsAt)) - now + SLACK_MS);
    };
    run();
    return () => clearTimeout(t);
  }, [messages, enabled]);

  return list;
}

/**
 * Variáveis da animação de decaimento (duração = tempo do destaque, delay negativo = já
 * decorrido), calculadas uma vez e refeitas só quando `epoch` muda: recalcular a cada render
 * faria a animação em curso pular. `--pix-left` (0–1) serve à versão estática (movimento reduzido).
 */
export function usePixTiming(m: ChatMessage, epoch: unknown): CSSProperties | undefined {
  const calc = () => {
    if (!m.pix) return undefined;
    const { hold, ago } = pixTiming(m as PixMessage, Date.now());
    return {
      "--pix-hold": `${hold}ms`,
      "--pix-ago": `${-ago}ms`,
      "--pix-left": ((hold - ago) / hold).toFixed(3),
    } as CSSProperties;
  };
  const [st, setSt] = useState(() => ({ epoch, style: calc() }));
  if (st.epoch !== epoch) {
    const next = { epoch, style: calc() };
    setSt(next);
    return next.style;
  }
  return st.style;
}
