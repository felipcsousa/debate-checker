import localFont from "next/font/local";
import type { ReactNode } from "react";
// Ordem da cascata: não reordenar (responsive.css sobrepõe as seções; tv.css, o Modo TV, vai por último).
import "@/styles/public/tokens.css";
import "@/styles/public/base.css";
import "@/styles/public/scoreboard.css";
import "@/styles/public/stage.css";
import "@/styles/public/feed.css";
import "@/styles/public/cards.css";
import "@/styles/public/spotlight-summary.css";
import "@/styles/public/timeline.css";
import "@/styles/public/metrics.css";
import "@/styles/public/chrome.css";
import "@/styles/public/crowd.css";
import "@/styles/public/tour.css";
import "@/styles/public/nudge.css";
import "@/styles/public/responsive.css";
import "@/styles/public/tv.css";

// Fontes hospedadas junto do app (OFL; sem depender de rede no build ou no navegador).
// Source Serif 4: títulos, manchete e citações. Libre Franklin: interface e números (tabulares).
const serif = localFont({
  src: "../fonts/source-serif-4-latin-wght-normal.woff2",
  weight: "200 900",
  variable: "--font-serif",
  display: "swap",
  fallback: ["Georgia", "Times New Roman", "serif"],
  adjustFontFallback: "Times New Roman",
});
const sans = localFont({
  src: "../fonts/libre-franklin-latin-wght-normal.woff2",
  weight: "100 900",
  variable: "--font-sans",
  display: "swap",
  fallback: ["Helvetica Neue", "Arial", "system-ui", "sans-serif"],
});

/**
 * Páginas públicas (home e debate): fontes e folhas de estilo. O invólucro só expõe --font-serif e
 * --font-sans (display: contents); cada página abre a raiz .pv. Não é a raiz .pv porque o 404 de
 * /d/<slug> (app/not-found.tsx, com o estilo do editor) também é renderizado dentro deste layout.
 */
export default function PublicLayout({ children }: { children: ReactNode }) {
  return <div className={`${serif.variable} ${sans.variable} pv-fonts`}>{children}</div>;
}
