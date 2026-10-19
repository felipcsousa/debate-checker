// Corte de coleta: o coletor só grava posts publicados nas últimas N horas (72 h por padrão). Funções puras.
export const DEFAULT_BACKFILL_HOURS = 72;

export const backfillCutoff = (hours: number, now = Date.now()): Date => new Date(now - hours * 3_600_000);

/** O post é anterior ao corte? Sem data, não dá para saber: entra. */
export function isBeforeCutoff(postedAt: string | Date | null | undefined, cutoff: Date): boolean {
  if (!postedAt) return false;
  const t = new Date(postedAt).getTime();
  return Number.isFinite(t) && t < cutoff.getTime();
}
