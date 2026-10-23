"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { SupportState } from "./support";
import { startPoller, type PollResult } from "./poller";
import { visitorId } from "./visitor";

/** Opção "Ainda não decidi" (igual a lib/support.ts, que importa o Redis e não entra no cliente). */
export const UNDECIDED = "undecided";

export type { SupportState };

/** loading: primeira leitura; unavailable: rota ausente/Redis fora (404/503) — o módulo fica discreto. */
export type SupportStatus = "loading" | "ready" | "unavailable";

const POLL_MS = 15_000;
const RETRY_MS = 60_000;
const NOTICE_MS = 6_000;
/** Torcida encerrada: só confere de vez em quando. */
const ENDED_MS = 60_000;

function parse(data: unknown): SupportState | null {
  if (!data || typeof data !== "object") return null;
  const d = data as Record<string, unknown>;
  if (!d.counts || typeof d.counts !== "object") return null;
  const counts: Record<string, number> = {};
  let sum = 0;
  for (const [k, v] of Object.entries(d.counts as Record<string, unknown>)) {
    if (typeof v === "number" && Number.isFinite(v) && v >= 0) {
      counts[k] = Math.floor(v);
      sum += counts[k];
    }
  }
  const total = typeof d.total === "number" && Number.isFinite(d.total) && d.total >= 0 ? Math.floor(d.total) : sum;
  return { counts, total, mine: typeof d.mine === "string" ? d.mine : null };
}

/** Aplica o voto localmente (resposta otimista): tira do lado antigo, soma no novo. */
function applyVote(prev: SupportState, choice: string | null): SupportState {
  const counts = { ...prev.counts };
  let total = prev.total;
  if (prev.mine) {
    counts[prev.mine] = Math.max(0, (counts[prev.mine] ?? 0) - 1);
    total = Math.max(0, total - 1);
  }
  if (choice) {
    counts[choice] = (counts[choice] ?? 0) + 1;
    total += 1;
  }
  return { counts, total, mine: choice };
}

function voteError(status: number): string {
  if (status === 409) return "A torcida fechou: o debate acabou.";
  if (status === 429) return "Muitas trocas seguidas. Tente de novo em um minuto.";
  if (status === 400) return "Não deu para registrar esse voto.";
  return "Torcida indisponível agora. Tente de novo em instantes.";
}

/**
 * Torcida do debate (contrato 1 de docs/torcida-chat-plan.md). Só consulta o servidor com
 * `active` (módulo ligado e à vista) e com a aba visível, a cada ~15 s.
 */
export function useSupport(slug: string, active: boolean, ended = false) {
  const [state, setState] = useState<SupportState | null>(null);
  const [status, setStatus] = useState<SupportStatus>("loading");
  const [notice, setNotice] = useState<string | null>(null);
  const [closed, setClosed] = useState(false);
  const stateRef = useRef<SupportState | null>(null);
  // Cada voto incrementa `seq`: leituras iniciadas antes dele (ou durante um POST) são descartadas.
  const seq = useRef(0);
  const inflight = useRef(0);
  // Sobe no início e no fim de cada `vote`: poll que começou antes de uma mudança não aplica `mine` antigo.
  const epoch = useRef(0);
  const endedRef = useRef(false);
  endedRef.current = ended;
  const url = `/api/debates/${encodeURIComponent(slug)}/support`;

  const commit = useCallback((s: SupportState) => {
    stateRef.current = s;
    setState(s);
  }, []);

  useEffect(() => {
    if (!active) return;
    async function tick(signal: AbortSignal): Promise<PollResult> {
      const started = seq.current;
      const startedEpoch = epoch.current;
      const res = await fetch(`${url}?visitorId=${encodeURIComponent(visitorId())}`, { cache: "no-store", signal });
      if (!res.ok) {
        // 404/5xx: indisponível; demais (400/403/429...): só sai do "loading".
        if (!signal.aborted) setStatus((s) => (res.status === 404 || res.status >= 500 || s === "loading" ? "unavailable" : s));
        return { ok: false };
      }
      const parsed = parse(await res.json());
      if (!parsed) throw new Error("resposta inválida");
      if (signal.aborted) return { ok: false };
      if (started === seq.current && startedEpoch === epoch.current && inflight.current === 0) {
        commit(parsed);
        setStatus("ready");
      }
      return { ok: true, next: endedRef.current ? ENDED_MS : undefined };
    }
    const poller = startPoller({
      tick,
      intervalMs: POLL_MS,
      retryMs: RETRY_MS,
      // Rede, resposta ruim ou timeout de 8 s: mantém o último estado; sem nenhum, o módulo fica "indisponível".
      onFailure: () => setStatus((s) => (s === "loading" ? "unavailable" : s)),
    });
    return () => poller.stop();
  }, [url, active, commit]);

  useEffect(() => {
    if (!notice) return;
    const t = setTimeout(() => setNotice(null), NOTICE_MS);
    return () => clearTimeout(t);
  }, [notice]);

  /** Vota (ou retira com `null`). Atualiza na hora e desfaz se o servidor recusar. */
  const vote = useCallback(
    async (choice: string | null) => {
      const prev = stateRef.current;
      if (!prev || closed || prev.mine === choice) return;
      const mySeq = ++seq.current;
      epoch.current++;
      inflight.current++;
      commit(applyVote(prev, choice));
      setNotice(null);
      try {
        const res = await fetch(url, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ visitorId: visitorId(), choice }),
          cache: "no-store",
        });
        const data: unknown = await res.json().catch(() => null);
        if (mySeq !== seq.current) return; // um voto mais novo já está a caminho
        if (res.ok) {
          const parsed = parse(data);
          if (parsed) commit(parsed);
          setStatus("ready");
          return;
        }
        commit(prev);
        if (res.status === 409) {
          endedRef.current = true;
          setClosed(true);
        }
        setNotice(voteError(res.status));
      } catch {
        if (mySeq !== seq.current) return;
        commit(prev);
        setNotice("Sem conexão. Seu voto não foi registrado.");
      } finally {
        inflight.current--;
        epoch.current++;
      }
    },
    [url, closed, commit],
  );

  return { state, status, notice, closed, vote };
}
