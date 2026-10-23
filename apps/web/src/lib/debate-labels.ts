// Rótulos de debate compartilhados pela home e pelo placeholder do player.
// Fuso sempre explícito: o HTML do servidor (UTC) tem de bater com o do cliente.

const TZ = "America/Sao_Paulo";

/** "21h" / "21h30" no horário de Brasília. */
export function hourLabel(d: Date): string {
  const p = new Intl.DateTimeFormat("pt-BR", { timeZone: TZ, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(d);
  const h = Number(p.find((x) => x.type === "hour")?.value ?? 0);
  const m = p.find((x) => x.type === "minute")?.value ?? "00";
  return m === "00" ? `${h}h` : `${h}h${m}`;
}

/** "23/10" no horário de Brasília. */
export function dayMonthLabel(d: Date): string {
  return new Intl.DateTimeFormat("pt-BR", { timeZone: TZ, day: "2-digit", month: "2-digit" }).format(d);
}

/** "Debate Band — Lula × Flávio Bolsonaro (2º turno)" → emissora, confronto e turno. */
export function parseTitle(title: string): { broadcaster: string; matchup: string; round: string | null } {
  const m = title.match(/^(?:Debate\s+)?(.+?)\s+[—–-]\s+(.+?)(?:\s*\(([^)]+)\))?$/);
  if (!m) return { broadcaster: "Debate", matchup: title, round: null };
  return { broadcaster: m[1]!, matchup: m[2]!, round: m[3] ?? null };
}
