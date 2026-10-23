import { isRunning, type Candidate, type DebateStatus } from "@debate/shared";
import { hourLabel, parseTitle } from "@/lib/debate-labels";
import type { HomeRow } from "@/lib/feed";

const TZ = "America/Sao_Paulo";

/** Um debate na home: vindo do banco ou anunciado sem página ainda. */
export interface Entry {
  key: string;
  /** null = debate anunciado que ainda não tem página */
  href: string | null;
  slug: string | null;
  broadcaster: string;
  matchup: string;
  round: string | null;
  candidates: Candidate[];
  /** dia no fuso de Brasília, AAAA-MM-DD */
  day: string | null;
  /** "20h", ou null quando o horário não foi anunciado */
  time: string | null;
  startsAt: number | null;
  status: DebateStatus | "announced";
  note: string | null;
}

/** AAAA-MM-DD no fuso de Brasília. */
export function dayKey(d: Date): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
}

export function fromRow(r: HomeRow): Entry {
  const t = parseTitle(r.title);
  return {
    key: r.slug,
    href: `/d/${r.slug}`,
    slug: r.slug,
    ...t,
    candidates: Array.isArray(r.candidates) ? r.candidates : [],
    day: r.starts_at ? dayKey(r.starts_at) : null,
    time: r.starts_at ? hourLabel(r.starts_at) : null,
    startsAt: r.starts_at ? r.starts_at.getTime() : null,
    status: r.status,
    note: null,
  };
}

export function relativeDay(day: string, today: string): string | null {
  const diff = Math.round((Date.parse(day) - Date.parse(today)) / 86_400_000);
  if (diff === 0) return "Hoje";
  if (diff === 1) return "Amanhã";
  return null;
}

/** "23/10" */
export function shortDate(day: string): string {
  const [, m, d] = day.split("-");
  return `${Number(d)}/${m}`;
}

/** "sex" / "dom" (dia da semana abreviado de um AAAA-MM-DD). */
export function weekdayShort(day: string): string {
  return new Intl.DateTimeFormat("pt-BR", { timeZone: "UTC", weekday: "short" })
    .format(new Date(`${day}T12:00:00Z`))
    .replace(".", "");
}

/** "Sexta-feira, 23 de outubro" */
export function longDate(day: string): string {
  const full = new Intl.DateTimeFormat("pt-BR", { timeZone: "UTC", weekday: "long", day: "numeric", month: "long" }).format(new Date(`${day}T12:00:00Z`));
  return full.charAt(0).toUpperCase() + full.slice(1);
}

/** Quando acontece, em uma linha: "Hoje, às 21h (Brasília)" / "Data a confirmar". */
export function whenText(e: Entry, today: string): string {
  if (!e.day) return "Data a confirmar";
  const rel = relativeDay(e.day, today);
  const date = rel ? `${rel}, ${longDate(e.day).split(",")[0]!.toLowerCase()}` : longDate(e.day);
  return e.time ? `${date}, às ${e.time} (Brasília)` : `${date} · horário a confirmar`;
}

/** Rótulo curto de status, o mesmo do telão e da agenda. */
export function statusLabel(e: Entry): string {
  if (isRunning(e.status)) return "Ao vivo";
  switch (e.status) {
    case "ended":
      return "Encerrado";
    case "announced":
      return "Página em preparação";
    default:
      return e.startsAt != null && e.startsAt <= Date.now() ? "Começa em instantes" : "Em breve";
  }
}
