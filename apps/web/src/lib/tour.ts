/** Mini onboarding da página do debate: regras puras (o componente e o DOM ficam em components/public/Tour). */

/** Marca "já viu" no navegador (localStorage). */
export const TOUR_KEY = "dc-tour";
/** Espera depois de montar, para o layout assentar. */
export const TOUR_START_MS = 1500;
/** Cada passo avança sozinho depois disso (4 passos: 24 s no máximo). */
export const TOUR_STEP_MS = 6000;

export type TourStep = { id: "tv" | "feed" | "score" | "crowd"; title: string; text: string };

/** Passos na ordem. O alvo é o elemento com data-tour="<id>"; sem alvo visível, o passo é pulado. */
export const TOUR_STEPS: readonly TourStep[] = [
  { id: "tv", title: "Tela cheia", text: "Assista em modo TV: clique aqui ou aperte F. Para sair, Esc ou o mesmo botão." },
  { id: "feed", title: "Ao vivo", text: "Transcrição e checagens em tempo real, conforme o debate acontece." },
  { id: "score", title: "Placar", text: "Notas de cada candidato e a linha do tempo das checagens." },
  { id: "crowd", title: "Torcida", text: "Diga pra quem você torce e converse no chat. Dá pra ocultar." },
];

/**
 * ?tour=0 nunca mostra; ?tour=1 força (testes, ignora o "já viu"); ?tv=1 abre em modo TV, sem tour;
 * no mais, mostra só se ainda não foi visto.
 */
export function tourMode(search: string, seen: boolean): "off" | "auto" | "force" {
  let q: URLSearchParams;
  try {
    q = new URLSearchParams(search);
  } catch {
    return seen ? "off" : "auto";
  }
  const tour = q.get("tour");
  if (tour === "0") return "off";
  if (tour === "1") return "force";
  if (q.get("tv") === "1") return "off";
  return seen ? "off" : "auto";
}

export function readTourSeen(): boolean {
  try {
    return localStorage.getItem(TOUR_KEY) === "1";
  } catch {
    return false;
  }
}

export function markTourSeen(): void {
  try {
    localStorage.setItem(TOUR_KEY, "1");
  } catch {
    /* sem localStorage: vale só nesta carga */
  }
}

export type Box = { x: number; y: number; w: number; h: number };
export type Placement = { left: number; top: number; side: "below" | "above"; arrowX: number };

const clamp = (v: number, lo: number, hi: number) => Math.min(Math.max(v, lo), Math.max(lo, hi));

/**
 * Posição do balão (coordenadas da janela): abaixo do alvo, ou acima se não couber embaixo,
 * centralizado nele e preso a uma margem (gutter) das bordas. arrowX: onde a setinha aponta, dentro do balão.
 */
export function placeBalloon(target: Box, balloon: { w: number; h: number }, vp: { w: number; h: number }, gutter = 12, gap = 12): Placement {
  const left = clamp(target.x + target.w / 2 - balloon.w / 2, gutter, vp.w - gutter - balloon.w);
  const below = target.y + target.h + gap;
  const spaceBelow = vp.h - gutter - below;
  const spaceAbove = target.y - gap - gutter;
  const side = spaceBelow >= balloon.h || spaceBelow >= spaceAbove ? "below" : "above";
  const rawTop = side === "below" ? below : target.y - gap - balloon.h;
  const top = clamp(rawTop, gutter, vp.h - gutter - balloon.h);
  const arrowX = clamp(target.x + target.w / 2 - left, 18, balloon.w - 18);
  return { left, top, side, arrowX };
}
