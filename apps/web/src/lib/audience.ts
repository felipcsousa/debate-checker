import type { DebateStatus } from "@debate/shared";

export const REAL_AUDIENCE_THRESHOLD = 1500;
export const PRESENCE_INTERVAL_MS = 30_000;
export const PRESENCE_TTL_S = 90;
export const VISITOR_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/** Curva compartilhada por todos os visitantes: recarregar a página não reinicia o número. */
export function simulatedAudience(now: number, startsAt: number): number {
  if (!Number.isFinite(startsAt)) return 1420;
  // Cresce de 280 a 1.420 nas seis horas anteriores, acelerando perto do início.
  const elapsed = Math.floor(now / 15_000) * 15_000 - startsAt;
  const progress = Math.max(0, Math.min(1, 1 + elapsed / (6 * 60 * 60_000)));
  const waiting = 280 + Math.floor(1140 * progress ** 1.6);
  // Durante a transmissão continua subindo devagar, sempre abaixo do corte real.
  return elapsed < 0 ? waiting : Math.min(1499, 1420 + Math.floor(elapsed / 90_000));
}

export function audienceDisplay(status: DebateStatus, startsAt: string | null, now: number, real: number | null) {
  if (status === "ended" || status === "stopping") return null;
  const start = startsAt ? Date.parse(startsAt) : NaN;
  if (status === "idle" && !Number.isFinite(start)) return null;
  const waiting = status === "idle" && now < start;
  const useReal = !waiting && real != null && Number.isFinite(real) && real >= REAL_AUDIENCE_THRESHOLD;
  return {
    count: useReal ? Math.floor(real) : simulatedAudience(now, start),
    waiting,
  };
}
