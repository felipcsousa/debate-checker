import type { ReactNode } from "react";
import { sans, serif } from "@/components/site/fonts";
// Ordem da cascata: não reordenar (site.css é o cabeçalho/rodapé comuns; responsive.css sobrepõe as seções; tv.css, o Modo TV, vai por último).
import "@/styles/public/tokens.css";
import "@/styles/public/base.css";
import "@/styles/public/site.css";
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

/**
 * Páginas públicas (home e debate): fontes e folhas de estilo. O invólucro só expõe --font-serif e
 * --font-sans (display: contents); cada página abre a raiz .pv. As fontes vêm de components/site/fonts.ts
 * (o 404 de app/not-found.tsx usa as mesmas, fora deste layout).
 */
export default function PublicLayout({ children }: { children: ReactNode }) {
  return <div className={`${serif.variable} ${sans.variable} pv-fonts`}>{children}</div>;
}
