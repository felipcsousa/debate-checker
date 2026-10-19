"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useCallback, useEffect, useMemo, useState, type FormEvent, type ReactNode } from "react";
import { makeApi, type EditorApi } from "../EditorAuth";
import { ThemeToggle } from "../ThemeToggle";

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
export function Backoffice({ title, kicker, children }: { title: string; kicker: string; children: (ctx: BackofficeCtx) => ReactNode }) {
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
          <p className="kicker">Redação</p>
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
    <div className="page bo">
      <header className="masthead">
        <div className="masthead-top">
          {/* O /editor (EditorGate) só aceita o token do ambiente e apaga o resto: só o admin recebe o link. */}
          {me.name === "admin" ? (
            <Link className="kicker" href="/editor">
              ← {kicker}
            </Link>
          ) : (
            <span className="kicker">{kicker.replace(/^Painel do editor$/i, "Redação")}</span>
          )}
          <span className="row-gap">
            <span className="bo-me" title={me.role === "chefe" ? "Chefe da redação" : "Editor"}>
              {me.name}
              {me.role === "chefe" && <span className="tag">chefe</span>}
            </span>
            <ThemeToggle />
            <button className="btn small" onClick={logout}>
              Sair
            </button>
          </span>
        </div>
        <h1 className="title">{title}</h1>
        <Nav isChief={me.role === "chefe"} />
      </header>
      {children({ api, me })}
    </div>
  );
}

function Nav({ isChief }: { isChief: boolean }) {
  const path = usePathname();
  const items = [
    { href: "/editor/redacao", label: "Redação" },
    { href: "/editor/redes", label: "Redes e coleta" },
    ...(isChief ? [{ href: "/editor/equipe", label: "Equipe" }] : []),
  ];
  return (
    <nav className="bo-nav" aria-label="Redação">
      {items.map((i) => {
        const on = path === i.href || path.startsWith(`${i.href}/`);
        return (
          <Link key={i.href} href={i.href} aria-current={on ? "page" : undefined} className="bo-nav-link">
            {i.label}
          </Link>
        );
      })}
    </nav>
  );
}
