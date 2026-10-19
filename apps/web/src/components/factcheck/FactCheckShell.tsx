import Link from "next/link";
import type { ReactNode } from "react";
import { ThemeToggle } from "@/components/ThemeToggle";
import { Toast } from "@/components/public/Toast";
import "@/styles/public/home.css";
import "@/styles/public/factcheck.css";

/** Moldura das páginas públicas de checagens: topo, rodapé e o aviso flutuante de "Link copiado". */
export function FactCheckShell({ children }: { children: ReactNode }) {
  return (
    <div className="pv hm fc">
      <header className="pv-top hm-top">
        <a className="pv-brand" href="/" aria-label="Checagem ao vivo: início">
          <span className="pv-brand-mark" aria-hidden="true">
            <i />
          </span>
          <span className="pv-brand-text">Checagem ao vivo</span>
        </a>
        <span className="pv-grow" />
        <nav className="hm-nav fc-nav" aria-label="Seções">
          <Link href="/checagens">Checagens</Link>
          <Link href="/metodologia">Metodologia</Link>
        </nav>
        <ThemeToggle className="pv-iconbtn pv-theme" />
      </header>

      <main className="fc-main">{children}</main>

      <footer className="hm-foot">
        <div className="hm-wrap">
          <p className="hm-foot-ai" role="note">
            <span className="hm-ai-mark" aria-hidden="true">
              IA
            </span>
            <span>A inteligência artificial apoia a apuração, mas cada checagem publicada aqui é decidida e aprovada por pessoas da redação, em duas etapas.</span>
          </p>
          <p className="fc-foot-links">
            <Link href="/checagens">Checagens</Link>
            <Link href="/metodologia">Metodologia</Link>
            <a href="/">Debates ao vivo</a>
          </p>
        </div>
      </footer>
      <Toast />
    </div>
  );
}
