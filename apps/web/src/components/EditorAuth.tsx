"use client";

import { useCallback, useEffect, useState, type ReactNode } from "react";

const KEY = "debate_editor_token";

function readToken(): string {
  try {
    return localStorage.getItem(KEY) ?? "";
  } catch {
    return "";
  }
}

export interface ApiResult<T = Record<string, unknown>> {
  ok: boolean;
  status: number;
  data: T & { error?: string };
}

export type EditorApi = <T = Record<string, unknown>>(path: string, init?: { method?: string; body?: unknown }) => Promise<ApiResult<T>>;

export function makeApi(token: string, onUnauthorized: () => void): EditorApi {
  return async (path, init = {}) => {
    try {
      const res = await fetch(path, {
        method: init.method ?? "GET",
        headers: { "x-editor-token": token, ...(init.body !== undefined ? { "Content-Type": "application/json" } : {}) },
        body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
        cache: "no-store",
      });
      const data = await res.json().catch(() => ({}));
      if (res.status === 401) onUnauthorized();
      return { ok: res.ok, status: res.status, data } as never;
    } catch {
      return { ok: false, status: 0, data: { error: "Sem conexão com o servidor." } } as never;
    }
  };
}

/** Pede o token do editor uma vez e o guarda no localStorage. */
export function EditorGate({ children }: { children: (api: EditorApi, logout: () => void, token: string) => ReactNode }) {
  const [ready, setReady] = useState(false);
  const [token, setToken] = useState("");
  const [input, setInput] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setToken(readToken());
    setReady(true);
  }, []);

  const logout = useCallback(() => {
    try {
      localStorage.removeItem(KEY);
    } catch {
      /* ignore */
    }
    setToken("");
  }, []);

  const unauthorized = useCallback(() => {
    logout();
    setError("Token inválido ou expirado. Entre novamente.");
  }, [logout]);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const api = makeApi(input.trim(), () => {});
    const r = await api("/api/debates");
    setBusy(false);
    if (!r.ok) {
      setError(r.status === 401 ? "Token incorreto." : r.data.error ?? "Não foi possível validar o token.");
      return;
    }
    try {
      localStorage.setItem(KEY, input.trim());
    } catch {
      /* sem localStorage: vale só para esta sessão de página */
    }
    setToken(input.trim());
  }

  if (!ready) return null;
  if (!token) {
    return (
      <div className="page narrow">
        <header className="masthead">
          <p className="kicker">Painel do editor</p>
          <h1 className="title">Acesso restrito</h1>
        </header>
        <form onSubmit={submit} className="form gate">
          <label className="field">
            <span>Token do editor</span>
            <input type="password" autoComplete="off" value={input} onChange={(e) => setInput(e.target.value)} autoFocus required />
          </label>
          {error && (
            <p className="form-error" role="alert">
              {error}
            </p>
          )}
          <button className="btn primary" disabled={busy || !input.trim()}>
            {busy ? "Verificando…" : "Entrar"}
          </button>
        </form>
      </div>
    );
  }
  return <>{children(makeApi(token, unauthorized), logout, token)}</>;
}
