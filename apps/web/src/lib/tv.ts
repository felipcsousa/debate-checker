/** Modo TV da página do debate: regras puras (o estado e a tela cheia ficam em useTvMode). */

/** Abaixo disso o Modo TV não existe (celular): o botão some e ?tv=1 é ignorado. */
export const TV_MIN_WIDTH = 720;

/** Só o necessário do evento de teclado, para testar sem DOM. */
export type TvKeyEvent = {
  key: string;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
  repeat?: boolean;
  defaultPrevented?: boolean;
  target: unknown;
};

/** Campos em que digitar "f" não pode alternar o modo. */
function isTypingTarget(t: unknown): boolean {
  const el = t as { tagName?: string; isContentEditable?: boolean } | null;
  if (!el || typeof el.tagName !== "string") return false;
  const tag = el.tagName.toUpperCase();
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || el.isContentEditable === true;
}

/**
 * "f"/"F" alterna o Modo TV. Ignora atalhos do navegador (Ctrl/Cmd/Alt + F), repetição de tecla
 * e digitação em campos. Shift é permitido: "F" maiúsculo (Caps Lock ou Shift) também vale.
 */
export function isTvHotkey(e: TvKeyEvent): boolean {
  if (e.key !== "f" && e.key !== "F") return false;
  if (e.ctrlKey || e.metaKey || e.altKey || e.repeat || e.defaultPrevented) return false;
  return !isTypingTarget(e.target);
}

/** ?tv=1 liga o layout de TV ao abrir a página (sem tela cheia: o navegador exige um gesto). */
export function tvFromSearch(search: string): boolean {
  try {
    return new URLSearchParams(search).get("tv") === "1";
  } catch {
    return false;
  }
}
