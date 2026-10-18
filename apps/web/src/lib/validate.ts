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

/** Foto do candidato: só https:// (evita conteúdo misto e esquemas como javascript:/data:). */
function validPhotoUrl(v: string): boolean {
  if (v.length > 500 || !/^https:\/\//i.test(v)) return false;
  try {
    const u = new URL(v);
    return u.protocol === "https:" && u.hostname.length > 0;
  } catch {
    return false;
  }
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

    const rawParty = c?.party;
    if (rawParty != null && typeof rawParty !== "string") return `Candidato ${i + 1}: partido/número deve ser texto.`;
    const party = (rawParty ?? "").trim();
    if (party.length > 20) return `Candidato ${i + 1}: partido/número deve ter até 20 caracteres.`;

    const rawPhoto = c?.photo_url;
    if (rawPhoto != null && typeof rawPhoto !== "string") return `Candidato ${i + 1}: URL da foto deve ser texto.`;
    const photo = (rawPhoto ?? "").trim();
    if (photo && !validPhotoUrl(photo)) return `Candidato ${i + 1}: URL da foto deve começar com https:// e ser um endereço válido.`;

    seen.add(id);
    const cand: Candidate = { id, name, color: color.toLowerCase() };
    if (party) cand.party = party;
    if (photo) cand.photo_url = photo;
    out.push(cand);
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
