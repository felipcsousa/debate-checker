"use client";

import { useCallback, useEffect, useMemo, useState, type FormEvent, type ReactNode } from "react";
import { makeApi, type EditorApi } from "../EditorAuth";
import { EditorShell, type Crumb } from "../EditorShell";

const KEY = "debate_editor_token";

export interface Me {
  name: string;
  role: "editor" | "chefe";
}
export interface BackofficeCtx {
  api: EditorApi;
  me: Me;
}

function readToken(): string {
  try {
    return localStorage.getItem(KEY) ?? "";
  } catch {
    return "";
  }
}

/**
 * Entrada da redação. Usa o mesmo token e a mesma chave do EditorGate, mas valida em /api/redacao/me,
 * que também aceita o token pessoal de cada editor (o /api/debates do EditorGate só conhece o EDITOR_TOKEN).
 */
export function Backoffice({
  title,
  crumbs,
  actions,
  children,
}: {
  title: string;
  crumbs?: Crumb[];
  actions?: ReactNode;
  children: (ctx: BackofficeCtx) => ReactNode;
}) {
  const [ready, setReady] = useState(false);
  const [token, setToken] = useState("");
  const [me, setMe] = useState<Me | null>(null);
  const [input, setInput] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const logout = useCallback(() => {
    try {
      localStorage.removeItem(KEY);
    } catch {
      /* ignore */
    }
    setToken("");
    setMe(null);
  }, []);

  useEffect(() => {
    const t = readToken();
    if (!t) {
      setReady(true);
      return;
    }
    makeApi(t, () => {})("/api/redacao/me").then((r) => {
      if (r.ok) {
        setToken(t);
        setMe(r.data as unknown as Me);
      } else if (r.status === 401) {
        logout();
        setError("Token inválido ou desativado. Entre novamente.");
      } else {
        setError(r.data.error ?? "Não foi possível validar o token.");
      }
      setReady(true);
    });
  }, [logout]);

  const unauthorized = useCallback(() => {
    logout();
    setError("Token inválido ou desativado. Entre novamente.");
  }, [logout]);
  const api = useMemo(() => makeApi(token, unauthorized), [token, unauthorized]);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const t = input.trim();
    const r = await makeApi(t, () => {})("/api/redacao/me");
    setBusy(false);
    if (!r.ok) {
      setError(r.status === 401 ? "Token incorreto." : r.data.error ?? "Não foi possível validar o token.");
      return;
    }
    try {
      localStorage.setItem(KEY, t);
    } catch {
      /* vale só nesta página */
    }
    setToken(t);
    setMe(r.data as unknown as Me);
    setInput("");
  }

  if (!ready) return null;
  if (!token || !me) {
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

  return (
    <EditorShell user={me} onLogout={logout} title={title} crumbs={crumbs} actions={actions}>
      <div className="bo">{children({ api, me })}</div>
    </EditorShell>
  );
}
