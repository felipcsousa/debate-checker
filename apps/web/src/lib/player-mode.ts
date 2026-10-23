import type { Debate } from "@debate/shared";

/** O que a página realmente mostra: o player da Globo, o do YouTube ou o modo segunda tela (sem vídeo). */
export type EffectivePlayer = "globo" | "youtube" | "none";

type PlayerFields = Pick<Debate, "globo_id" | "youtube_id" | "player_mode">;

/**
 * Escolhe o player. "none" força a segunda tela; "youtube" pula a Globo; "globo" e "auto" usam a Globo
 * quando há globo_id (e ela não falhou), senão o YouTube, senão a segunda tela.
 */
export function pickPlayer(d: PlayerFields, globoFailed: boolean): EffectivePlayer {
  if (d.player_mode === "none") return "none";
  if (d.player_mode !== "youtube" && d.globo_id && !globoFailed) return "globo";
  if (d.youtube_id) return "youtube";
  return "none";
}

/** Página do g1 (https) que pode ir num iframe no lugar do SDK da Globo, que recusa outros domínios. */
export function isG1Page(url: string | null): url is string {
  if (!url) return false;
  try {
    const u = new URL(url);
    return u.protocol === "https:" && u.hostname.toLowerCase() === "g1.globo.com";
  } catch {
    return false;
  }
}

/** Rótulo do botão "Assistir…" pelo domínio do link. */
export function watchLabel(url: string): string {
  let host = "";
  try {
    host = new URL(url).hostname.toLowerCase();
  } catch {
    /* link inválido: rótulo genérico */
  }
  const is = (d: string) => host === d || host.endsWith(`.${d}`);
  if (host === "g1.globo.com") return "Assistir no g1";
  if (host === "globoplay.globo.com") return "Assistir no Globoplay";
  if (is("youtube.com") || is("youtu.be")) return "Assistir no YouTube";
  return "Assistir a transmissão";
}
