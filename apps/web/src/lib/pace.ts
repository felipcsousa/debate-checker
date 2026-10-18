import type { Claim } from "@debate/shared";

/** Quantas checagens recentes entram na mediana. */
export const PACE_WINDOW = 10;
/** Menos que isto e a mediana ainda não diz nada. */
export const PACE_MIN = 3;

/**
 * Mediana (ms) do tempo entre a fala estar disponível e o veredito, nas últimas PACE_WINDOW
 * checagens prontas (mais recentes = maior start_ms). Usa só o que já veio no feed (`check_ms`
 * é gravado pelo worker junto com o veredito): zero consulta extra. Ignora ocultas, duplicatas
 * e checagens sem medição (antigas ou editadas à mão). null com menos de PACE_MIN amostras.
 */
export function checkPace(claims: Claim[]): number | null {
  const recent = claims
    .filter((c) => c.status === "done" && c.verdict != null && c.duplicate_of == null && c.check_ms != null && Number.isFinite(c.check_ms) && c.check_ms >= 0)
    .sort((a, b) => b.start_ms - a.start_ms || b.id - a.id)
    .slice(0, PACE_WINDOW)
    .map((c) => c.check_ms as number)
    .sort((a, b) => a - b);
  if (recent.length < PACE_MIN) return null;
  const mid = recent.length >> 1;
  return recent.length % 2 ? recent[mid] : (recent[mid - 1] + recent[mid]) / 2;
}

/** "~45 s" abaixo de 1 min; senão "~1 min 40 s" / "~2 min". Arredonda para 5 s. */
export function fmtPace(ms: number): string {
  const total = Math.max(5, Math.round(ms / 5000) * 5);
  if (total < 60) return `~${total} s`;
  const m = Math.floor(total / 60);
  const s = total % 60;
  return s ? `~${m} min ${s} s` : `~${m} min`;
}
