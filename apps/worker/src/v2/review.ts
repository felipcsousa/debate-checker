// Análise v2: revisão das checagens da v1. Regras em código (sem modelo) + revisão pelo modelo (docs/analise-v2.md, 1.4).
// Tudo aqui é puro, exceto `reviewWithModel` (chama o OpenRouter).

import type { Source, Verdict } from "@debate/shared";
import { CHECK_PROVIDERS, CHECK_RETRY_PROVIDERS, reconcileSources } from "../analysis.ts";
import { chatJson } from "../llm.ts";
import { reviewPrompt, type SiblingClaim } from "./prompts.ts";
import { reviewSchema, type ReviewOutput, type ReviewPart } from "./schemas.ts";

export const NO_SOURCE_REASON = "veredito sem fonte que o sustente";
/** Afirmações irmãs: janela (antes da afirmação) e quantidade máxima mostrada ao modelo. */
export const SIBLING_WINDOW_MS = 3 * 60_000;
export const SIBLING_MAX = 12;
export const REVIEW_CONCURRENCY = 4;

/** Uma checagem da v1, como o script a lê do banco. */
export interface ReviewClaim {
  id: number;
  segment_id: number;
  start_ms: number;
  claim: string;
  quote: string;
  duplicate_of: number | null;
  status: string;
  verdict: Verdict | null;
  explanation: string | null;
  sources: Source[];
  confidence: number | null;
  edited_by_editor: boolean;
}

/** O que vai em `claim_reviews` (menos os ids). */
export interface ReviewData {
  verdict: Verdict;
  explanation: string;
  sources: Source[];
  confidence: number | null;
  parts: ReviewPart[];
  /** veredito diferente do da v1 */
  changed: boolean;
  /** por que mudou (1 frase); null se não mudou */
  reason: string | null;
}

// ---------- regras em código ----------

/** "falso" e "enganoso" precisam de fonte; sem ela o veredito vira "sem_dados". */
export function applyNoSourceRule<T extends { verdict: Verdict; explanation: string; sources: Source[]; confidence: number | null }>(
  r: T,
): T & { applied: boolean } {
  if ((r.verdict !== "falso" && r.verdict !== "enganoso") || r.sources.length) return { ...r, applied: false };
  return {
    ...r,
    verdict: "sem_dados",
    explanation: `Não foi possível confirmar fontes confiáveis para esta afirmação. ${r.explanation}`.trim(),
    confidence: Math.min(r.confidence ?? 0.3, 0.3),
    applied: true,
  };
}

/**
 * Veredito da afirmação a partir dos fatos atômicos:
 * todos iguais → esse veredito (todos verdadeiros → verdadeiro; todos falsos → falso);
 * fatos "sem dados" não contam (não dá para dizer que estão errados); se só há deles → sem_dados;
 * mistura dos demais (verdadeiros com falsos, imprecisos ou enganosos) → impreciso;
 * mas se o modelo disse "enganoso" e há fato verdadeiro, mantém enganoso (fatos corretos que omitem contexto);
 * e se os fatos centrais (`central`) são todos falsos (ou todos enganosos), esse é o veredito: detalhes verdadeiros
 * de contexto (quem falou, o tema, a data) não tornam "impreciso" um número ou um superlativo errado.
 * Antes de tudo: se algum fato central é "sem dados" e nenhum central é falso ou enganoso, o veredito é sem_dados
 * (fatos de contexto verdadeiros, como "o documento existe", não confirmam o que a afirmação diz de fato).
 * Sem fatos, vale o veredito do modelo.
 */
export function aggregateParts(parts: readonly { verdict: Verdict; central?: boolean }[], modelVerdict: Verdict): Verdict {
  if (!parts.length) return modelVerdict;
  const central = parts.filter((p) => p.central);
  if (central.some((p) => p.verdict === "sem_dados") && !central.some((p) => p.verdict === "falso" || p.verdict === "enganoso")) return "sem_dados";
  const decided = parts.filter((p) => p.verdict !== "sem_dados");
  if (!decided.length) return "sem_dados";
  const kinds = new Set(decided.map((p) => p.verdict));
  if (modelVerdict === "enganoso" && kinds.has("verdadeiro")) return "enganoso";
  if (kinds.size === 1) return decided[0]!.verdict;
  const core = new Set(decided.filter((p) => p.central).map((p) => p.verdict));
  if (core.size === 1 && (core.has("falso") || core.has("enganoso"))) return [...core][0]!;
  return "impreciso";
}

/** Revisão que só copia a v1 (editor vence). */
export function copyV1(c: ReviewClaim): ReviewData {
  return { verdict: c.verdict!, explanation: c.explanation ?? "", sources: c.sources, confidence: c.confidence, parts: [], changed: false, reason: null };
}

/** Regra "sem fonte" sobre a v1, sem modelo: devolve a revisão se a regra se aplica, senão null. */
export function ruleOnlyReview(c: ReviewClaim): ReviewData | null {
  const r = applyNoSourceRule({ verdict: c.verdict!, explanation: c.explanation ?? "", sources: c.sources, confidence: c.confidence });
  if (!r.applied) return null;
  return { verdict: r.verdict, explanation: r.explanation, sources: c.sources, confidence: r.confidence, parts: [], changed: r.verdict !== c.verdict, reason: NO_SOURCE_REASON };
}

/** Duplicata: copia a revisão da original; `changed` e `reason` são refeitos contra o veredito v1 da própria duplicata. */
export function copyForDuplicate(orig: ReviewData, c: ReviewClaim): ReviewData {
  const changed = orig.verdict !== c.verdict;
  return { ...orig, changed, reason: changed ? (orig.reason ?? `Veredito revisado de "${c.verdict}" para "${orig.verdict}".`) : null };
}

/** Frase neutra que explica um veredito geral decidido pelo código a partir dos fatos (e não pelo modelo). */
export function aggregateNote(verdict: Verdict): string {
  if (verdict === "verdadeiro") return "Como todos os fatos da afirmação são verdadeiros, o veredito geral é verdadeiro.";
  if (verdict === "impreciso") return "Como a afirmação reúne fatos com vereditos diferentes, o veredito geral é impreciso.";
  if (verdict === "falso") return "Como o fato central da afirmação é falso, o veredito geral é falso.";
  if (verdict === "sem_dados") return "Como o fato central não pôde ser confirmado em fonte confiável, o veredito geral é sem dados.";
  return `Pela avaliação dos fatos da afirmação, o veredito geral é ${verdict.replace("_", " ")}.`;
}
/** A revisão leva as afirmações vizinhas no prompt e demora mais que a checagem ao vivo (110 s); fora do ar, pode esperar. */
export const REVIEW_TIMEOUT_MS = 180_000;
/** Quando o código muda o veredito do modelo, a confiança não passa disto. */
export const AGGREGATED_MAX_CONFIDENCE = 0.7;

/**
 * Junta a saída do modelo com a v1: agrega os fatos, aplica a regra sem fonte e decide `changed` e `reason`.
 * `found` são as fontes que a busca da REVISÃO devolveu: só elas sustentam "falso"/"enganoso"; sem nenhuma, a regra
 * sem fonte vale mesmo que a v1 tivesse fontes (que, nesse caso, ficam registradas na revisão).
 */
export function finalizeReview(c: ReviewClaim, out: ReviewOutput, found: Source[]): ReviewData {
  const aggregated = aggregateParts(out.parts, out.verdict);
  const overridden = aggregated !== out.verdict;
  let explanation = out.explanation.trim();
  let confidence = out.confidence ?? null;
  if (overridden) {
    explanation = `${explanation} ${aggregateNote(aggregated)}`;
    confidence = Math.min(confidence ?? AGGREGATED_MAX_CONFIDENCE, AGGREGATED_MAX_CONFIDENCE);
  }
  const r = applyNoSourceRule({ verdict: aggregated, explanation, sources: found, confidence });
  const sources = found.length ? found : c.sources;
  const changed = r.verdict !== c.verdict;
  let reason: string | null = null;
  if (changed) {
    if (r.applied) reason = NO_SOURCE_REASON;
    else if (out.reason && !overridden) reason = out.reason;
    else reason = `Veredito revisado de "${c.verdict}" para "${r.verdict}"${out.parts.length > 1 ? " depois de dividir a afirmação em fatos" : ""}.`;
  }
  return { verdict: r.verdict, explanation: r.explanation, sources, confidence: r.confidence, parts: out.parts, changed, reason };
}

// ---------- plano ----------

export type ReviewKind = "editor" | "rule" | "duplicate" | "model";
export interface ReviewPlan {
  claim: ReviewClaim;
  kind: ReviewKind;
  /** só em "duplicate": id da original RAIZ da cadeia de duplicatas (de onde a revisão é copiada) */
  root?: number;
}

/** Só checagem concluída (status done) e com veredito é revisada. */
export const reviewable = (c: ReviewClaim): boolean => c.status === "done" && c.verdict !== null;

/** Original raiz de uma cadeia de duplicatas (a → b → c devolve c); null se não é duplicata, se a cadeia sai do conjunto ou se há ciclo. */
export function duplicateRoot(c: ReviewClaim, byId: ReadonlyMap<number, ReviewClaim>): number | null {
  if (c.duplicate_of === null) return null;
  const seen = new Set<number>([c.id]);
  let cur: ReviewClaim = c;
  while (cur.duplicate_of !== null) {
    const next = byId.get(cur.duplicate_of);
    if (!next || seen.has(next.id)) return null; // original fora do conjunto ou ciclo
    seen.add(next.id);
    cur = next;
  }
  return cur.id;
}

/**
 * Decide como cada checagem será revisada. Precedência: editor (copia a v1) > regra sem fonte (sobre a v1) >
 * duplicata (copia a revisão da original RAIZ, se revisável e sem ciclo) > modelo.
 */
export function planReviews(claims: readonly ReviewClaim[]): ReviewPlan[] {
  const rev = claims.filter(reviewable);
  const byId = new Map(rev.map((c) => [c.id, c]));
  return rev.map((claim): ReviewPlan => {
    if (claim.edited_by_editor) return { claim, kind: "editor" };
    if (ruleOnlyReview(claim)) return { claim, kind: "rule" };
    const root = duplicateRoot(claim, byId);
    if (root !== null) return { claim, kind: "duplicate", root };
    return { claim, kind: "model" };
  });
}

/**
 * A revisão gravada ainda vale? Não vale quando a v1 mudou depois dela:
 * - editor: a revisão tem que ser a cópia exata da v1 atual;
 * - regra sem fonte: tem que ser o resultado da regra sobre a v1 atual;
 * - demais: `changed` tem que concordar com o veredito v1 atual (changed ⇔ verdict ≠ v1).
 */
export function isStaleReview(p: ReviewPlan, r: Pick<ReviewData, "verdict" | "explanation" | "changed">): boolean {
  const c = p.claim;
  if (p.kind === "editor") return r.changed || r.verdict !== c.verdict || r.explanation !== (c.explanation ?? "");
  if (p.kind === "rule") return r.verdict !== ruleOnlyReview(c)!.verdict;
  return r.changed !== (r.verdict !== c.verdict);
}

// ---------- coerência entre irmãs ----------

const norm = (s: string) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

export interface CoherenceItem {
  id: number;
  segment_id: number;
  claim: string;
  duplicate_of: number | null;
  /** veredito final (o da revisão) */
  verdict: Verdict;
}

/** Pares da mesma fala com texto idêntico (normalizado), duplicata um do outro ou duplicatas da mesma original, mas com vereditos diferentes. */
export function findIncoherences(items: readonly CoherenceItem[]): [CoherenceItem, CoherenceItem][] {
  const out: [CoherenceItem, CoherenceItem][] = [];
  for (let i = 0; i < items.length; i++) {
    for (let j = i + 1; j < items.length; j++) {
      const a = items[i]!;
      const b = items[j]!;
      if (a.segment_id !== b.segment_id || a.verdict === b.verdict) continue;
      if (norm(a.claim) === norm(b.claim) || a.duplicate_of === b.id || b.duplicate_of === a.id || (a.duplicate_of !== null && a.duplicate_of === b.duplicate_of)) out.push([a, b]);
    }
  }
  return out;
}

/**
 * Afirmações irmãs: as da mesma fala (segment_id) e as de falas vizinhas até 3 min antes, só as concluídas,
 * as da mesma fala primeiro, depois as mais próximas no tempo. No máximo SIBLING_MAX.
 */
export function siblingsFor(c: ReviewClaim, all: readonly ReviewClaim[]): ReviewClaim[] {
  return all
    .filter((o) => o.id !== c.id && reviewable(o))
    .filter((o) => o.segment_id === c.segment_id || (o.start_ms <= c.start_ms && o.start_ms >= c.start_ms - SIBLING_WINDOW_MS))
    .sort((a, b) => Number(b.segment_id === c.segment_id) - Number(a.segment_id === c.segment_id) || Math.abs(a.start_ms - c.start_ms) - Math.abs(b.start_ms - c.start_ms))
    .slice(0, SIBLING_MAX)
    .sort((a, b) => a.start_ms - b.start_ms || a.id - b.id);
}

// ---------- modelo ----------

export function reviewModel(): string {
  const m = process.env.MODEL_FACTCHECK;
  if (!m) throw new Error("MODEL_FACTCHECK não definida");
  return m;
}

/** Revisa uma checagem com o modelo (busca na web). `who` e os irmãos já vêm com os nomes resolvidos. */
export async function reviewWithModel(
  c: ReviewClaim,
  who: string,
  siblings: { claim: ReviewClaim; who: string }[],
  signal?: AbortSignal,
  limits: { timeoutMs?: number; retries?: number } = {},
): Promise<ReviewData> {
  const sib: SiblingClaim[] = siblings.map(({ claim, who }) => ({ id: claim.id, who, claim: claim.claim, verdict: claim.verdict!, explanation: claim.explanation }));
  const { data, citations } = await chatJson(reviewSchema, {
    model: reviewModel(),
    provider: CHECK_PROVIDERS,
    retryWith: { provider: CHECK_RETRY_PROVIDERS },
    messages: reviewPrompt(who, { claim: c.claim, quote: c.quote, verdict: c.verdict!, explanation: c.explanation, sources: c.sources }, sib),
    webSearch: { maxResults: 5, engine: process.env.WEB_SEARCH_ENGINE || undefined },
    temperature: 0.1,
    timeoutMs: limits.timeoutMs ?? REVIEW_TIMEOUT_MS,
    retries: limits.retries ?? 2,
    signal,
    label: `revisão #${c.id}`,
  });
  // só fontes que a busca realmente devolveu (finalizeReview guarda as da v1 se não vier nenhuma, mas não as conta para falso/enganoso)
  return finalizeReview(c, data, reconcileSources(data.sources, citations));
}
