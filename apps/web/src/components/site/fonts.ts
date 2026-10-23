import localFont from "next/font/local";

// Fontes hospedadas junto do app (OFL; sem depender de rede no build ou no navegador).
// Libre Franklin: interface, títulos e números (tabulares). Source Serif 4: o que foi dito (falas, citações, afirmações).
export const serif = localFont({
  src: "../../app/fonts/source-serif-4-latin-wght-normal.woff2",
  weight: "200 900",
  variable: "--font-serif",
  display: "swap",
  fallback: ["Georgia", "Times New Roman", "serif"],
  adjustFontFallback: "Times New Roman",
});
export const sans = localFont({
  src: "../../app/fonts/libre-franklin-latin-wght-normal.woff2",
  weight: "100 900",
  variable: "--font-sans",
  display: "swap",
  fallback: ["Helvetica Neue", "Arial", "system-ui", "sans-serif"],
});
