// Memória de checagens: candidatas por similaridade lexical (Jaccard de tokens) e confirmação por modelo rápido.
// Funções puras, exceto `confirmMatch` (chama o modelo, injetável nos testes). docs/redes.md, 1.3.
import { z } from "zod";
import { chatJson } from "../llm.ts";
import { matchPrompt } from "./prompts.ts";

export const MATCH_MIN_SCORE = 0.2;
export const MATCH_TOP_N = 8;
/** Janela das checagens e das afirmações de debate consideradas. */
export const MATCH_WINDOW_DAYS = 180;

const STOPWORDS = new Set(
  ("a o as os um uma uns umas de do da dos das em no na nos nas por pelo pela pelos pelas para pra com sem sob sobre entre ate desde " +
    "e ou mas que se como quando onde porque pois nem ja ainda mais menos muito muita muitos muitas pouco tambem so apenas " +
    "ao aos aquele aquela aquilo este esta isto esse essa isso seu sua seus suas meu minha nosso nossa ele ela eles elas eu nos voce " +
    "ser foi era sao eh ter tem tinha tinham teve haver ha havia fazer fez faz vai vao ir esta estao estava estar sera serao " +
    "ano anos disse diz afirmou afirma segundo candidato candidata governo ").split(/\s+/).filter(Boolean),
);

/** Minúsculas, sem acento, sem stopwords; números preservados ("1.500" e "3,5" viram um número só). */
export function tokenize(s: string): Set<string> {
  const norm = s
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/(\d)\.(?=\d{3}(?!\d))/g, "$1")
    .replace(/(\d),(\d)/g, "$1.$2");
  const out = new Set<string>();
  for (const t of norm.match(/\d+(?:\.\d+)?|[a-z]+/g) ?? []) {
    if (/^\d/.test(t)) out.add(t);
    else if (t.length > 1 && !STOPWORDS.has(t)) out.add(t);
  }
  return out;
}

export function jaccard(a: ReadonlySet<string>, b: ReadonlySet<string>): number {
  if (!a.size || !b.size) return 0;
  let inter = 0;
  for (const x of a) if (b.has(x)) inter++;
  return inter / (a.size + b.size - inter);
}

export interface PoolItem {
  kind: "fact_check" | "debate_claim";
  id: number;
  text: string;
  tokens: Set<string>;
}

export function poolItem(kind: PoolItem["kind"], id: number, text: string): PoolItem {
  return { kind, id, text, tokens: tokenize(text) };
}

export interface Candidate {
  item: PoolItem;
  score: number;
}

/** As `limit` mais parecidas (score > 0), da maior para a menor; empate vai para a mais recente (id maior). */
export function rankCandidates(claim: string, pool: readonly PoolItem[], limit = MATCH_TOP_N): Candidate[] {
  const t = tokenize(claim);
  return pool
    .map((item) => ({ item, score: jaccard(t, item.tokens) }))
    .filter((c) => c.score > 0)
    .sort((a, b) => b.score - a.score || b.item.id - a.item.id)
    .slice(0, limit);
}

/** Só vão ao modelo as candidatas acima do mínimo; se não sobra nenhuma, não há chamada. */
export function worthConfirming(cands: readonly Candidate[]): Candidate[] {
  return cands.filter((c) => c.score > MATCH_MIN_SCORE);
}

const matchSchema = z.object({
  match: z.preprocess((v) => {
    if (v === null || v === undefined || v === "" || (typeof v === "string" && /^(null|nenhum[a]?|none)$/i.test(v.trim()))) return null;
    if (typeof v === "string") return Number(v.replace(/[[\]#\s]/g, ""));
    return v;
  }, z.number().int().nullable()),
  reason: z.string().nullish(),
});

export interface MatchDeps {
  chatJson: typeof chatJson;
}

/** Pergunta ao modelo rápido se alguma candidata é o mesmo fato. Devolve a candidata ou null. */
export async function confirmMatch(claim: string, cands: readonly Candidate[], deps: MatchDeps = { chatJson }): Promise<Candidate | null> {
  const list = worthConfirming(cands);
  if (!list.length) return null;
  const { data } = await deps.chatJson(matchSchema, {
    model: process.env.MODEL_FAST!,
    messages: matchPrompt(claim, list.map((c, i) => ({ n: i + 1, text: c.item.text }))),
    jsonMode: true,
    temperature: 0,
    timeoutMs: 45_000,
    label: "memória de checagens",
  });
  if (data.match === null || !Number.isInteger(data.match) || data.match < 1 || data.match > list.length) return null;
  return list[data.match - 1]!;
}

export type MatchDecision =
  | { type: "fact_check"; id: number; score: number }
  | { type: "debate_claim"; id: number; score: number }
  | { type: "new" };

/** Candidatas por similaridade → confirmação pelo modelo → o que fazer com a afirmação nova. */
export async function decideMatch(claim: string, pool: readonly PoolItem[], deps: MatchDeps = { chatJson }): Promise<MatchDecision> {
  const hit = await confirmMatch(claim, rankCandidates(claim, pool), deps);
  if (!hit) return { type: "new" };
  return { type: hit.item.kind, id: hit.item.id, score: Math.min(0.99, hit.score) };
}
