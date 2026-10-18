import localFont from "next/font/local";

// Fontes hospedadas junto do app (OFL; sem depender de rede no build ou no navegador).
// Source Serif 4: títulos, manchete e citações. Libre Franklin: interface e números (tabulares).
export const serif = localFont({
  src: "./fonts/source-serif-4-latin-wght-normal.woff2",
  weight: "200 900",
  variable: "--font-serif",
  display: "swap",
  fallback: ["Georgia", "Times New Roman", "serif"],
  adjustFontFallback: "Times New Roman",
});
export const sans = localFont({
  src: "./fonts/libre-franklin-latin-wght-normal.woff2",
  weight: "100 900",
  variable: "--font-sans",
  display: "swap",
  fallback: ["Helvetica Neue", "Arial", "system-ui", "sans-serif"],
});

/** Classes que expõem --font-serif e --font-sans para as páginas públicas (.pv). */
export const PUBLIC_FONTS = `${serif.variable} ${sans.variable} pv-fonts`;
