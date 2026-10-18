import type { Verdict } from "@debate/shared";

/** Ícone do selo de veredito para as imagens (OG e stories); traço branco sobre a cor do veredito. */
export function Glyph({ verdict, size = 34 }: { verdict: Verdict; size?: number }) {
  const p = { width: size, height: size, viewBox: "0 0 24 24", fill: "none", stroke: "#fff", strokeWidth: 3.2, strokeLinecap: "round" as const, strokeLinejoin: "round" as const };
  if (verdict === "verdadeiro") return <svg {...p}><path d="M5 12.5l4.5 4.5L19 7.5" /></svg>;
  if (verdict === "falso") return <svg {...p}><path d="M6 6l12 12M18 6L6 18" /></svg>;
  if (verdict === "impreciso") return <svg {...p}><path d="M5 9.5c3-3 5 3 7 0s4-3 7 0M5 16c3-3 5 3 7 0s4-3 7 0" /></svg>;
  if (verdict === "enganoso") return <svg {...p}><path d="M12 5v9M12 19v.01" /></svg>;
  return <svg {...p}><path d="M9 9a3 3 0 1 1 4.5 2.6c-1 .6-1.5 1.2-1.5 2.4M12 19v.01" /></svg>;
}
