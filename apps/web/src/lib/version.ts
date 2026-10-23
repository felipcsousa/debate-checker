/**
 * Versão da análise mostrada na página do debate (puro, sem React).
 *
 * A v2 é o padrão. O HTML do debate é compartilhado/cacheado na CDN, então a versão do primeiro render só pode
 * depender dos dados do servidor (`v1_history`, `v2_published`), nunca de `window`; o `?v=` é lido depois de montar
 * e entra aqui como `asked`.
 *
 * - debate novo (`v1_history` false): só existe a v2, sem seletor. Se ela não estiver disponível, cai para a v1, sem seletor.
 * - debate com histórico v1 (`v1_history` true): com a v2 publicada há seletor e "O que mudou", e o padrão é a v2.
 * - prévia do editor (v2 ainda não publicada, mas já carregada com o token): há seletor, para comparar.
 */
import type { Debate } from "@debate/shared";

export type Version = "1" | "2";

type VersionInfo = Pick<Debate, "v1_history"> & Partial<Pick<Debate, "v2_published">>;

/** A v2 está disponível? Publicada para todos, ou carregada na prévia do editor (`v2Ready`). */
function hasV2(d: VersionInfo, v2Ready: boolean): boolean {
  return d.v2_published === true || v2Ready;
}

/** Versão do primeiro render (igual no servidor e no cliente): a v2 quando publicada, senão a v1. */
export function initialVersion(d: VersionInfo): Version {
  return d.v2_published === true ? "2" : "1";
}

/**
 * O que o visitante pode ver: `v2` (a revisada existe) e `selector` (mostra o seletor v1/v2 e o "O que mudou").
 * `v2Ready`: a v2 já foi carregada fora da publicação (só a prévia do editor).
 */
export function versionsAvailable(d: VersionInfo, v2Ready: boolean): { v2: boolean; selector: boolean } {
  const v2 = hasV2(d, v2Ready);
  return { v2, selector: v2 && (d.v1_history === true || d.v2_published !== true) };
}

/**
 * Versão em uso. `asked` é a escolha do visitante (?v= ou seletor), null enquanto não escolheu.
 * Sem seletor, a escolha não vale: a v2 quando existe, senão a v1.
 */
export function resolveVersion(d: VersionInfo, asked: Version | null, v2Ready: boolean): Version {
  const a = versionsAvailable(d, v2Ready);
  if (!a.v2) return "1";
  if (!a.selector) return "2";
  return asked ?? initialVersion(d);
}
