/**
 * Foto de candidato: https:// absoluto ou caminho do próprio site (ex.: /candidates/lula.jpg,
 * servido de apps/web/public). Nada de //host, .. ou esquemas como javascript:/data:.
 */
export function validPhotoUrl(v: string): boolean {
  if (v.length > 500) return false;
  if (/^\/(?!\/)[A-Za-z0-9._\-/]+$/.test(v)) return !v.includes("..");
  if (!/^https:\/\//i.test(v)) return false;
  try {
    const u = new URL(v);
    return u.protocol === "https:" && u.hostname.length > 0;
  } catch {
    return false;
  }
}
