"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import type { ReactNode } from "react";
import { ThemeToggle } from "./ThemeToggle";

export interface ShellUser {
  name: string;
  role: "editor" | "chefe";
}

/** Quem entra pelo EditorGate (/editor e /editor/[slug]): ele só aceita o EDITOR_TOKEN do ambiente, que vale como admin/chefe. */
export const ADMIN_USER: ShellUser = { name: "admin", role: "chefe" };

export interface Crumb {
  label: string;
  href?: string;
}

/** Seções fixas do painel; o resto de /editor/<x> é o painel de um debate (seção Debates). */
const SECTIONS = ["/editor/redacao", "/editor/redes", "/editor/equipe"];

function sectionOf(path: string): string {
  return SECTIONS.find((s) => path === s || path.startsWith(`${s}/`)) ?? "/editor";
}

/**
 * Moldura comum de todas as páginas do /editor: barra fixa com as seções, quem está logado e Sair;
 * abaixo, a trilha (Debates › Debate X), o título da página e as ações da página.
 */
export function EditorShell({
  user,
  onLogout,
  title,
  crumbs = [],
  meta,
  actions,
  width = "wide",
  children,
}: {
  user: ShellUser;
  onLogout: () => void;
  title: ReactNode;
  /** Níveis acima da página atual; a própria página não entra. */
  crumbs?: Crumb[];
  /** Ao lado do título: status, contadores. */
  meta?: ReactNode;
  /** À direita do título: botões da página. */
  actions?: ReactNode;
  width?: "wide" | "narrow";
  children: ReactNode;
}) {
  const path = usePathname() ?? "/editor";
  const current = sectionOf(path);
  // O EditorGate apaga tokens que não sejam o do ambiente: só o admin vê Debates.
  const isAdmin = user.name === ADMIN_USER.name;
  const items = [
    ...(isAdmin ? [{ href: "/editor", label: "Debates" }] : []),
    { href: "/editor/redacao", label: "Redação" },
    { href: "/editor/redes", label: "Redes e coleta" },
    ...(user.role === "chefe" ? [{ href: "/editor/equipe", label: "Equipe" }] : []),
  ];

  return (
    <>
      <header className="es-bar">
        <div className="es-bar-inner">
          <Link href={isAdmin ? "/editor" : "/editor/redacao"} className="es-brand">
            Painel do editor
          </Link>
          <nav className="es-nav" aria-label="Seções do painel">
            {items.map((i) => (
              <Link key={i.href} href={i.href} className="es-nav-link" aria-current={i.href === current ? "page" : undefined}>
                {i.label}
              </Link>
            ))}
          </nav>
          <div className="es-user">
            <span className="es-me" title={user.role === "chefe" ? "Chefe da redação" : "Editor"}>
              {user.name}
              {user.role === "chefe" && <span className="tag">chefe</span>}
            </span>
            <ThemeToggle />
            <button className="btn small" onClick={onLogout}>
              Sair
            </button>
          </div>
        </div>
      </header>

      <div className={`page ${width === "narrow" ? "narrow" : ""} es-page`}>
        <div className="es-head">
          <div className="es-head-main">
            {crumbs.length > 0 && (
              <nav aria-label="Trilha" className="es-crumbs">
                <ol>
                  {crumbs.map((c, i) => (
                    <li key={i}>{c.href ? <Link href={c.href}>{c.label}</Link> : c.label}</li>
                  ))}
                </ol>
              </nav>
            )}
            <div className="es-title-row">
              <h1 className="es-title">{title}</h1>
              {meta && <div className="es-meta">{meta}</div>}
            </div>
          </div>
          {actions && <div className="es-actions">{actions}</div>}
        </div>
        {children}
      </div>
    </>
  );
}
