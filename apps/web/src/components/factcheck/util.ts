import type { Candidate } from "@debate/shared";
import type { PublicPerson } from "@/lib/factchecks-public";

const TZ = "America/Sao_Paulo";
const FALLBACK_COLOR = "#66645b";

/** Pessoa pública no formato do Avatar do site (cor neutra quando a pessoa não tem cor cadastrada). */
export function personAsCandidate(p: PublicPerson): Candidate {
  const c: Candidate = { id: p.id, name: p.name, color: p.color && /^#[0-9a-fA-F]{6}$/.test(p.color) ? p.color : FALLBACK_COLOR };
  if (p.party) c.party = p.party;
  if (p.photo_url) c.photo_url = p.photo_url;
  return c;
}

/** "19 de outubro de 2026" (Brasília). */
export function fmtDate(iso: string): string {
  return new Intl.DateTimeFormat("pt-BR", { timeZone: TZ, day: "numeric", month: "long", year: "numeric" }).format(new Date(iso));
}

/** "19/10/2026" (Brasília). */
export function fmtShortDate(iso: string): string {
  return new Intl.DateTimeFormat("pt-BR", { timeZone: TZ, day: "2-digit", month: "2-digit", year: "numeric" }).format(new Date(iso));
}

/** "19 de outubro de 2026, às 14h30" (Brasília). */
export function fmtDateTime(iso: string): string {
  const d = new Date(iso);
  const p = new Intl.DateTimeFormat("pt-BR", { timeZone: TZ, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(d);
  const h = Number(p.find((x) => x.type === "hour")?.value ?? 0);
  const m = p.find((x) => x.type === "minute")?.value ?? "00";
  return `${fmtDate(iso)}, às ${m === "00" ? `${h}h` : `${h}h${m}`}`;
}

/** Texto em parágrafos (linha em branco separa). */
export function paragraphs(text: string): string[] {
  return text
    .split(/\n{2,}/)
    .map((t) => t.trim())
    .filter(Boolean);
}
