import { MEDIATOR, OTHER, type Candidate } from "@debate/shared";

export const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,62}$/;
const YT_ID_RE = /^[A-Za-z0-9_-]{11}$/;
const COLOR_RE = /^#[0-9a-fA-F]{6}$/;
const CAND_ID_RE = /^[a-z0-9][a-z0-9_-]{0,31}$/;

export const FALLBACK_COLORS = ["#2b6cb0", "#7b3fa0", "#2f7d6d"];

/** Aceita um ID de 11 caracteres ou uma URL do YouTube; devolve o ID ou null. */
export function parseYoutubeId(input: string): string | null {
  const s = input.trim();
  if (YT_ID_RE.test(s)) return s;
  try {
    const u = new URL(s);
    if (u.hostname === "youtu.be") {
      const id = u.pathname.slice(1).split("/")[0];
      return YT_ID_RE.test(id) ? id : null;
    }
    if (u.hostname.endsWith("youtube.com") || u.hostname.endsWith("youtube-nocookie.com")) {
      const v = u.searchParams.get("v");
      if (v && YT_ID_RE.test(v)) return v;
      const m = u.pathname.match(/\/(?:live|embed|shorts)\/([A-Za-z0-9_-]{11})/);
      if (m) return m[1];
    }
  } catch {
    /* não é URL */
  }
  return null;
}

export function parseCandidates(input: unknown): Candidate[] | string {
  if (!Array.isArray(input)) return "candidates deve ser uma lista.";
  if (input.length < 1 || input.length > 3) return "Informe de 1 a 3 candidatos.";
  const out: Candidate[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < input.length; i++) {
    const c = input[i] as Record<string, unknown> | null;
    const id = typeof c?.id === "string" ? c.id.trim() : "";
    const name = typeof c?.name === "string" ? c.name.trim() : "";
    let color = typeof c?.color === "string" ? c.color.trim() : "";
    if (!CAND_ID_RE.test(id)) return `Candidato ${i + 1}: id inválido (use letras minúsculas, números, - ou _).`;
    if (id === MEDIATOR || id === OTHER) return `Candidato ${i + 1}: id "${id}" é reservado.`;
    if (seen.has(id)) return `Candidato ${i + 1}: id repetido.`;
    if (!name || name.length > 60) return `Candidato ${i + 1}: nome obrigatório (até 60 caracteres).`;
    if (!color) color = FALLBACK_COLORS[i % FALLBACK_COLORS.length];
    if (!COLOR_RE.test(color)) return `Candidato ${i + 1}: cor deve ser #rrggbb.`;
    seen.add(id);
    out.push({ id, name, color: color.toLowerCase() });
  }
  return out;
}

export function optString(v: unknown, max = 2000): string | null | undefined | "invalid" {
  if (v === undefined) return undefined;
  if (v === null) return null;
  if (typeof v !== "string") return "invalid";
  const t = v.trim();
  if (t.length > max) return "invalid";
  return t === "" ? null : t;
}

export function validPerson(person: string, candidates: Candidate[]): boolean {
  return person === MEDIATOR || person === OTHER || candidates.some((c) => c.id === person);
}
