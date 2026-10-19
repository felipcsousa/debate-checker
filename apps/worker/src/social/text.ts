import { createHash } from "node:crypto";

/** sha256 de texto + transcrição: muda quando o post é editado (ou quando a transcrição chega). */
export function contentHash(text: string, transcript: string | null | undefined): string {
  return createHash("sha256").update(text).update("\u0000").update(transcript ?? "").digest("hex");
}

const NAMED: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", hellip: "…", ndash: "–", mdash: "—", laquo: "«", raquo: "»" };

export function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] === "#") {
      const code = e[1]!.toLowerCase() === "x" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : m;
    }
    return NAMED[e.toLowerCase()] ?? m;
  });
}

/** HTML de mensagem → texto simples (<br> vira quebra de linha). */
export function htmlToText(html: string): string {
  return decodeEntities(
    html
      .replace(/<br\s*\/?>/gi, "\n")
      .replace(/<\/(p|div)>/gi, "\n")
      .replace(/<[^>]+>/g, ""),
  )
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** Número com sufixo ("1.58M", "12,3K", "12 345") → inteiro; null se não for número. */
export function parseCount(s: string | null | undefined): number | null {
  if (!s) return null;
  const m = /^\s*([\d\s.,]+?)\s*([kKmMbB])?\s*$/.exec(s);
  if (!m) return null;
  const suffix = m[2]?.toLowerCase();
  let num = m[1]!.replace(/\s/g, "");
  if (suffix) num = num.replace(",", ".");
  else num = num.replace(/[.,](?=\d{3}(\D|$))/g, "");
  const n = Number(num);
  if (!Number.isFinite(n)) return null;
  return Math.round(n * (suffix === "k" ? 1e3 : suffix === "m" ? 1e6 : suffix === "b" ? 1e9 : 1));
}

export function sleepMs(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}
