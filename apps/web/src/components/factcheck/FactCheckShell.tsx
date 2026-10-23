import type { ReactNode } from "react";
import { SiteFooter } from "@/components/site/SiteFooter";
import { SiteHeader, type SiteSection } from "@/components/site/SiteHeader";
import { Toast } from "@/components/public/Toast";
import "@/styles/public/home.css";
import "@/styles/public/factcheck.css";

const REDACAO_AI_NOTE = "A inteligência artificial apoia a apuração, mas cada checagem publicada aqui é decidida e aprovada por pessoas da redação, em duas etapas.";

/** Moldura das páginas públicas de checagens: cabeçalho e rodapé do site e o aviso flutuante de "Link copiado". */
export function FactCheckShell({ children, current = "checagens" }: { children: ReactNode; current?: SiteSection }) {
  return (
    <div className="pv hm fc">
      <SiteHeader current={current} />
      <main className="fc-main">{children}</main>
      <SiteFooter aiNote={REDACAO_AI_NOTE} />
      <Toast />
    </div>
  );
}
