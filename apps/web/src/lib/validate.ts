import { BREAK, JOURNALIST, MEDIATOR, OTHER, VOTER, type Candidate } from "@debate/shared";
import { validPhotoUrl } from "./photo";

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

const GLOBO_ID_RE = /^\d{5,12}$/;

/**
 * Aceita o ID numérico do vídeo/live da Globo (5 a 12 dígitos), "globo:<id>", uma URL do Globoplay
 * (/v/<id>/ ou a página ao vivo …/ao-vivo/<id>/) ou de vídeo do g1 (termina em -<id>.ghtml); devolve o ID ou null.
 */
export function parseGloboId(input: string): string | null {
  const s = input.trim();
  if (GLOBO_ID_RE.test(s)) return s;
  const pref = s.match(/^globo:(\d{5,12})$/i);
  if (pref) return pref[1];
  try {
    const u = new URL(s);
    if (u.protocol !== "https:" && u.protocol !== "http:") return null;
    const host = u.hostname.toLowerCase();
    if (host !== "globo.com" && !host.endsWith(".globo.com")) return null;
    const play = u.pathname.match(/\/(?:v|ao-vivo)\/(\d{5,12})(?:\/|$)/);
    if (play) return play[1];
    const g1 = u.pathname.match(/-(\d{5,12})\.ghtml$/);
    if (g1) return g1[1];
  } catch {
    /* não é URL */
  }
  return null;
}

/** Link "Assistir em…" (segunda tela): só https e sem espaços (evita javascript:/data: e conteúdo misto). */
export function validWatchUrl(url: string): boolean {
  if (url.length > 500 || !/^https:\/\/[^\s]+$/i.test(url)) return false;
  try {
    return new URL(url).protocol === "https:";
  } catch {
    return false;
  }
}

/** Foto do candidato: só https:// (evita conteúdo misto e esquemas como javascript:/data:). */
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
    if (id === MEDIATOR || id === OTHER || id === BREAK || id === JOURNALIST || id === VOTER) return `Candidato ${i + 1}: id "${id}" é reservado.`;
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
    if (photo && !validPhotoUrl(photo)) return `Candidato ${i + 1}: URL da foto deve começar com https:// (ou ser um caminho do site, como /candidates/foto.jpg).`;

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
  return person === MEDIATOR || person === JOURNALIST || person === VOTER || person === OTHER || person === BREAK || candidates.some((c) => c.id === person);
}
