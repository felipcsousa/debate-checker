import type { Viewport } from "next";
import localFont from "next/font/local";
import type { ReactNode } from "react";
import "../../public.css";

// Fontes hospedadas junto do app (OFL; sem depender de rede no build ou no navegador).
// Source Serif 4: títulos, manchete e citações. Libre Franklin: interface e números (tabulares).
const serif = localFont({
  src: "../../fonts/source-serif-4-latin-wght-normal.woff2",
  weight: "200 900",
  variable: "--font-serif",
  display: "swap",
  fallback: ["Georgia", "Times New Roman", "serif"],
  adjustFontFallback: "Times New Roman",
});
const sans = localFont({
  src: "../../fonts/libre-franklin-latin-wght-normal.woff2",
  weight: "100 900",
  variable: "--font-sans",
  display: "swap",
  fallback: ["Helvetica Neue", "Arial", "system-ui", "sans-serif"],
});

// Claro por padrão (papel de jornal); escuro quando o sistema pede.
export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  colorScheme: "light dark",
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#ffffff" },
    { media: "(prefers-color-scheme: dark)", color: "#131312" },
  ],
};

export default function DebateLayout({ children }: { children: ReactNode }) {
  return <div className={`${serif.variable} ${sans.variable} pv-fonts`}>{children}</div>;
}
