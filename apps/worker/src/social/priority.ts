// Prioridade de uma checagem: checabilidade × dano × alcance, de 0 a 100 (docs/redes.md, 1.3). Funções puras.
import type { Harm, PostMetrics } from "@debate/shared";

export const HARM_FACTOR: Record<Harm, number> = { baixo: 0.6, medio: 0.85, alto: 1 };

const HARM_ORDER: readonly Harm[] = ["baixo", "medio", "alto"];

/** O maior dano na ordem baixo < médio < alto; valor ausente ou desconhecido cede ao outro. */
export function maxHarm(a: Harm | null | undefined, b: Harm | null | undefined): Harm | null {
  const ia = a ? HARM_ORDER.indexOf(a) : -1;
  const ib = b ? HARM_ORDER.indexOf(b) : -1;
  const i = Math.max(ia, ib);
  return i < 0 ? null : HARM_ORDER[i]!;
}

/** 0,5 (sem alcance) a 1 (10 milhões ou mais). */
export function reachFactor(reach: number): number {
  const r = Math.max(0, Number.isFinite(reach) ? reach : 0);
  return 0.5 + 0.5 * Math.min(1, Math.log10(1 + r) / 7);
}

/** Alcance de um post: visualizações, ou os seguidores da conta quando a rede não informa visualizações. */
export function postReach(metrics: PostMetrics | null | undefined, followers: number | null | undefined): number {
  const views = metrics?.views;
  if (typeof views === "number" && views > 0) return views;
  return typeof followers === "number" && followers > 0 ? followers : 0;
}

export function computePriority(checkworthiness: number, harm: Harm, reach: number): number {
  const c = Math.min(10, Math.max(0, Number.isFinite(checkworthiness) ? checkworthiness : 0));
  const p = 100 * (c / 10) * (HARM_FACTOR[harm] ?? HARM_FACTOR.medio) * reachFactor(reach);
  return Math.round(Math.min(100, Math.max(0, p)) * 100) / 100;
}

/** Uma checagem com várias ocorrências usa o maior alcance entre elas. */
export function maxReach(reaches: readonly number[]): number {
  return reaches.reduce((a, b) => Math.max(a, b), 0);
}
