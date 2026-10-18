"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { visitorId } from "./visitor";
import type { ChatMessage } from "./chat";

export type { ChatMessage };
/* Só o tipo vem de lib/chat.ts (importa o Redis: valores de lá não podem entrar no bundle do cliente). */
export const NICK_MIN = 2;
export const NICK_MAX = 20;
export const TEXT_MAX = 200;

export type ChatStatus = "loading" | "ready" | "unavailable";
export type SendResult =
  | { ok: true }
  | { ok: false; reason: "nick" | "text" | "blocked" | "closed" | "rate" | "unavailable"; error: string; retryAfterS?: number };

const POLL_MS = 3_000;
const RETRY_MS = 30_000;
/** Ausente por mais que isto (aba oculta/painel fechado): relê do zero em vez de emendar. */
const STALE_MS = 60_000;
/** Chat encerrado: só confere de vez em quando. */
const ENDED_MS = 60_000;
const KEEP = 200;
const EDITOR_KEY = "debate_editor_token";

/** Mesmas regras do servidor (o servidor é quem decide; isto só evita ida e volta). */
export function cleanNick(s: string): string {
  return s.trim().replace(/\s+/g, " ");
}
export function nickValid(s: string): boolean {
  return s.length >= NICK_MIN && s.length <= NICK_MAX && /^[\p{L}\p{N} _.\-]+$/u.test(s);
}
export function cleanText(s: string): string {
  // eslint-disable-next-line no-control-regex
  return s.replace(/[\u0000-\u001f\u007f\u200b-\u200d\u2060\ufeff]/g, " ").trim().replace(/\s+/g, " ");
}

function isMsg(m: unknown): m is ChatMessage {
  if (!m || typeof m !== "object") return false;
  const o = m as Record<string, unknown>;
  if (!(Number.isInteger(o.id) && typeof o.nick === "string" && typeof o.text === "string" && typeof o.at === "number")) return false;
  // pix malformado não derruba a mensagem: só perde o destaque.
  if (o.pix !== undefined) {
    const p = o.pix as Record<string, unknown> | null;
    if (!p || typeof p !== "object" || !Number.isInteger(p.amount) || (p.amount as number) < 0 || typeof p.currency !== "string") delete o.pix;
  }
  return true;
}

function merge(prev: ChatMessage[], incoming: ChatMessage[], deleted: ReadonlySet<number>): ChatMessage[] {
  if (!incoming.length && !deleted.size) return prev;
  const byId = new Map<number, ChatMessage>();
  for (const m of prev) byId.set(m.id, m);
  for (const m of incoming) byId.set(m.id, m);
  let changed = incoming.length > 0;
  for (const id of deleted) if (byId.delete(id)) changed = true;
  if (!changed) return prev;
  return [...byId.values()].sort((a, b) => a.id - b.id).slice(-KEEP);
}

/**
 * Mini chat do debate (contrato 2). Polling a cada ~3 s com `after`, só com `active`
 * (módulo ligado e à vista) e aba visível.
 */
export function useChat(slug: string, active: boolean) {
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [open, setOpen] = useState<boolean | null>(null);
  const [status, setStatus] = useState<ChatStatus>("loading");
  const [mineIds, setMineIds] = useState<ReadonlySet<number>>(() => new Set());
  const [editorToken, setEditorToken] = useState("");
  const lastId = useRef(0);
  const lastOk = useRef(0);
  const openRef = useRef<boolean | null>(null);
  const url = `/api/debates/${encodeURIComponent(slug)}/chat`;

  useEffect(() => {
    try {
      setEditorToken(localStorage.getItem(EDITOR_KEY) ?? "");
    } catch {
      /* sem armazenamento */
    }
  }, []);

  useEffect(() => {
    if (!active) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let controller: AbortController | undefined;
    async function poll() {
      if (stopped || document.hidden) return;
      controller?.abort();
      const mine = new AbortController();
      controller = mine;
      const timeout = setTimeout(() => mine.abort(), 8000);
      // Muito tempo fora: o servidor só devolve as 50 últimas, então emendar deixaria um buraco.
      const fresh = lastOk.current > 0 && Date.now() - lastOk.current > STALE_MS;
      const after = fresh ? 0 : lastId.current;
      let next = POLL_MS;
      try {
        const res = await fetch(`${url}?after=${after}`, { cache: "no-store", signal: mine.signal });
        if (res.ok) {
          const data = (await res.json()) as { messages?: unknown; deleted?: unknown; open?: unknown };
          if (!Array.isArray(data.messages)) throw new Error("resposta inválida");
          if (stopped) return;
          const incoming = data.messages.filter(isMsg);
          const deleted = new Set(Array.isArray(data.deleted) ? data.deleted.filter((n): n is number => Number.isInteger(n)) : []);
          // Leitura do zero: lastId vale só o que chegou agora (ou 0).
          let top = fresh ? 0 : lastId.current;
          for (const m of incoming) top = Math.max(top, m.id);
          lastId.current = top;
          setMessages((prev) => merge(fresh ? [] : prev, incoming, deleted));
          if (typeof data.open === "boolean") {
            openRef.current = data.open;
            setOpen(data.open);
          }
          setStatus("ready");
          lastOk.current = Date.now();
          if (openRef.current === false) next = ENDED_MS;
        } else {
          // 404/5xx: indisponível; demais (400/403/429...): só sai do "loading".
          if (!stopped) setStatus((s) => (res.status === 404 || res.status >= 500 || s === "loading" ? "unavailable" : s));
          next = RETRY_MS;
        }
      } catch {
        if (!stopped && !mine.signal.aborted) {
          setStatus((s) => (s === "loading" ? "unavailable" : s));
          next = RETRY_MS;
        }
      } finally {
        clearTimeout(timeout);
        if (!stopped && !document.hidden && controller === mine) timer = setTimeout(poll, next);
      }
    }
    const onVisibility = () => {
      clearTimeout(timer);
      if (document.hidden) controller?.abort();
      else void poll();
    };
    document.addEventListener("visibilitychange", onVisibility);
    void poll();
    return () => {
      stopped = true;
      clearTimeout(timer);
      controller?.abort();
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [url, active]);

  const send = useCallback(
    async (nick: string, text: string): Promise<SendResult> => {
      try {
        const res = await fetch(url, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ visitorId: visitorId(), nick, text }),
          cache: "no-store",
        });
        const data = (await res.json().catch(() => null)) as { message?: unknown; error?: unknown; reason?: unknown; retryAfterS?: unknown } | null;
        if (res.ok && data && isMsg(data.message)) {
          const m = data.message;
          // lastId não avança aqui: mensagens de outros com id menor ainda podem chegar no polling.
          setMessages((prev) => merge(prev, [m], new Set()));
          setMineIds((prev) => new Set(prev).add(m.id));
          return { ok: true };
        }
        const error = typeof data?.error === "string" && data.error ? data.error : "";
        if (res.status === 400) {
          const reason = data?.reason === "nick" || data?.reason === "blocked" ? data.reason : "text";
          const fallback = reason === "nick" ? "Apelido inválido." : reason === "blocked" ? "Mensagem bloqueada pelo filtro." : "Mensagem inválida.";
          return { ok: false, reason, error: error || fallback };
        }
        if (res.status === 409) {
          openRef.current = false;
          setOpen(false);
          return { ok: false, reason: "closed", error: "O chat fechou: o debate acabou." };
        }
        if (res.status === 429) {
          const s = typeof data?.retryAfterS === "number" && data.retryAfterS > 0 ? Math.ceil(data.retryAfterS) : 3;
          return { ok: false, reason: "rate", error: `Calma: espere ${s} s para mandar de novo.`, retryAfterS: s };
        }
        return { ok: false, reason: "unavailable", error: "Chat indisponível agora. Tente de novo." };
      } catch {
        return { ok: false, reason: "unavailable", error: "Sem conexão. A mensagem não foi enviada." };
      }
    },
    [url],
  );

  /** Só editores (token salvo pelo painel). */
  const remove = useCallback(
    async (id: number): Promise<boolean> => {
      if (!editorToken) return false;
      try {
        const res = await fetch(`${url}?id=${id}`, { method: "DELETE", headers: { "x-editor-token": editorToken }, cache: "no-store" });
        if (!res.ok) return false;
        setMessages((prev) => prev.filter((m) => m.id !== id));
        return true;
      } catch {
        return false;
      }
    },
    [url, editorToken],
  );

  return { messages, open, status, mineIds, canModerate: editorToken !== "", send, remove };
}
