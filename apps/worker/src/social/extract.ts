// Extração de afirmações de um post: schema da saída do modelo e mapeamento para afirmações com citação literal.
import pLimit from "p-limit";
import { z } from "zod";
import type { Harm } from "@debate/shared";
import { chatJson } from "../llm.ts";
import { jaccard, tokenize } from "./match.ts";
import { MAX_POST_CLAIMS, postExtractionPrompt, type PostPromptInput } from "./prompts.ts";
import type { ExtractedClaim } from "./types.ts";

const clamp010 = z.preprocess(
  (v) => (typeof v === "string" && v.trim() !== "" ? Number(v.replace(",", ".")) : v),
  z.number().finite().transform((n) => Math.min(10, Math.max(0, n))),
);

export function normalizeHarm(v: unknown): Harm {
  const s = String(v ?? "").normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().trim();
  if (/^(alto|alta|high|grave)/.test(s)) return "alto";
  if (/^(baixo|baixa|low|leve)/.test(s)) return "baixo";
  return "medio";
}

export const postExtractionSchema = z.object({
  claims: z
    .array(
      z.object({
        quote: z.string().default(""),
        claim: z.string().min(5),
        topic: z.string().nullish(),
        checkworthiness: clamp010,
        harm: z.unknown().transform(normalizeHarm),
      }),
    )
    .nullish()
    .transform((v) => v ?? []),
});
export type PostExtraction = z.infer<typeof postExtractionSchema>;

const MAX_QUOTE_CHARS = 600;
const MIN_SENTENCE_SCORE = 0.5;

/** Versão sem acento/caixa/espaços repetidos, com o índice de cada caractere no original. */
function squashWithMap(s: string): { text: string; map: number[] } {
  let text = "";
  const map: number[] = [];
  let lastSpace = true;
  for (let i = 0; i < s.length; i++) {
    const base = s[i]!.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
    for (const ch of base) {
      const isSpace = /[\s ]/.test(ch);
      if (isSpace && lastSpace) continue;
      text += isSpace ? " " : ch;
      map.push(i);
      lastSpace = isSpace;
    }
  }
  return { text, map };
}

/**
 * Devolve um trecho LITERAL de `haystack` que corresponde a `quote`: o próprio trecho se aparece (ignorando caixa, acento e espaços),
 * senão a frase mais parecida (Jaccard ≥ 0,5). null se nada se parece: o modelo inventou a citação.
 */
export function findLiteralQuote(quote: string, haystack: string): string | null {
  const q = quote.trim();
  if (!q || !haystack) return null;
  if (haystack.includes(q)) return q.slice(0, MAX_QUOTE_CHARS);
  const sq = squashWithMap(q).text.trim();
  if (sq) {
    const h = squashWithMap(haystack);
    const at = h.text.indexOf(sq);
    if (at >= 0) {
      const start = h.map[at]!;
      const end = h.map[at + sq.length - 1]! + 1;
      return haystack.slice(start, end).trim().slice(0, MAX_QUOTE_CHARS);
    }
  }
  const qt = tokenize(q);
  let best: { s: string; score: number } | null = null;
  for (const raw of haystack.split(/(?<=[.!?])\s+|\n+/)) {
    const s = raw.trim();
    if (s.length < 10) continue;
    const score = jaccard(qt, tokenize(s));
    if (score >= MIN_SENTENCE_SCORE && (!best || score > best.score)) best = { s, score };
  }
  return best ? best.s.slice(0, MAX_QUOTE_CHARS) : null;
}

/** Saída do modelo → afirmações prontas: citação literal garantida, sem repetição, até `max`, as mais checáveis primeiro. */
export function mapExtraction(out: PostExtraction, text: string, transcript: string | null, max = MAX_POST_CLAIMS): ExtractedClaim[] {
  const hay = [text, transcript ?? ""].filter((s) => s.trim()).join("\n");
  const seen = new Set<string>();
  const res: ExtractedClaim[] = [];
  for (const c of out.claims) {
    const claim = c.claim.trim();
    if (claim.length < 5) continue;
    const quote = findLiteralQuote(c.quote, hay) ?? findLiteralQuote(claim, hay);
    if (!quote) continue;
    const key = quote.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    res.push({ quote, claim, topic: c.topic?.trim() ? c.topic.trim().slice(0, 60) : null, checkworthiness: c.checkworthiness, harm: c.harm });
  }
  return res.sort((a, b) => b.checkworthiness - a.checkworthiness).slice(0, max);
}

// ---------- transcrições longas: blocos, dedupe e corte ----------

/** Palavras por bloco, sobreposição entre blocos vizinhos e afirmações no total (docs/redes.md, 1.3). */
export const CHUNK_WORDS = 1500;
export const CHUNK_OVERLAP_WORDS = 100;
export const MAX_TOTAL_CLAIMS = 15;
export const CHUNK_CONCURRENCY = 2;
/** Duas afirmações com Jaccard (mesma normalização do match.ts) a partir daqui são a mesma. */
export const DEDUPE_JACCARD = 0.6;
/** Resto menor que isto não vira bloco próprio: entra no último. */
const MIN_TAIL_WORDS = 300;
/** Do texto do post (título e descrição), só isto vai junto do primeiro bloco. */
const MAX_TEXT_CHARS_WITH_CHUNKS = 4000;

/**
 * Divide o texto em blocos de ~`size` palavras com `overlap` palavras em comum. Os blocos são fatias do original (a citação continua
 * literal). Texto de até `size + MIN_TAIL_WORDS` palavras fica num bloco só.
 */
export function splitIntoChunks(s: string, size = CHUNK_WORDS, overlap = CHUNK_OVERLAP_WORDS): string[] {
  const trimmed = s.trim();
  if (!trimmed) return [];
  const bounds: { start: number; end: number }[] = [];
  for (const m of trimmed.matchAll(/\S+/g)) bounds.push({ start: m.index!, end: m.index! + m[0].length });
  const n = bounds.length;
  const step = Math.max(1, size - overlap);
  const chunks: string[] = [];
  for (let from = 0; ; from += step) {
    let to = Math.min(from + size, n);
    if (n - to < MIN_TAIL_WORDS) to = n;
    chunks.push(trimmed.slice(bounds[from]!.start, bounds[to - 1]!.end));
    if (to >= n) break;
  }
  return chunks;
}

const HARM_BONUS: Record<Harm, number> = { alto: 1.5, medio: 0.5, baixo: 0 };
/** Quanto vale checar: checabilidade (0–10) mais um bônus pelo dano potencial. */
export const claimPriority = (c: Pick<ExtractedClaim, "checkworthiness" | "harm">): number => c.checkworthiness + HARM_BONUS[c.harm];

const sameClaim = (a: ExtractedClaim, ta: ReadonlySet<string>, b: ExtractedClaim, tb: ReadonlySet<string>): boolean =>
  a.quote.toLowerCase() === b.quote.toLowerCase() || jaccard(ta, tb) >= DEDUPE_JACCARD;

/**
 * Junta as afirmações dos blocos: tira as repetidas (mesma citação, ou afirmação com Jaccard ≥ 0,6; fica a de maior prioridade),
 * ordena por checabilidade e dano e corta em `max`.
 */
export function mergeChunkClaims(lists: ExtractedClaim[][], max = MAX_TOTAL_CLAIMS): ExtractedClaim[] {
  const kept: { c: ExtractedClaim; t: Set<string> }[] = [];
  for (const c of lists.flat()) {
    const t = tokenize(c.claim);
    const dup = kept.findIndex((k) => sameClaim(k.c, k.t, c, t));
    if (dup < 0) kept.push({ c, t });
    else if (claimPriority(c) > claimPriority(kept[dup]!.c)) kept[dup] = { c, t };
  }
  return kept
    .map((k) => k.c)
    .sort((a, b) => claimPriority(b) - claimPriority(a))
    .slice(0, max);
}

export interface ExtractDeps {
  chatJson: typeof chatJson;
}

/**
 * Extrai as afirmações do post. Transcrição curta: uma chamada. Longa: blocos de ~1.500 palavras (100 de sobreposição), dois por vez;
 * a citação de cada afirmação é conferida contra o próprio bloco, e o resultado é deduplicado e cortado em 15.
 */
export async function extractPostClaims(input: PostPromptInput, deps: ExtractDeps = { chatJson }, signal?: AbortSignal): Promise<ExtractedClaim[]> {
  const chunks = input.transcript?.trim() ? splitIntoChunks(input.transcript) : [];
  const call = async (i: PostPromptInput): Promise<ExtractedClaim[]> => {
    const { data } = await deps.chatJson(postExtractionSchema, {
      model: process.env.MODEL_FAST!,
      messages: postExtractionPrompt(i),
      jsonMode: true,
      temperature: 0,
      timeoutMs: 60_000,
      signal,
      label: "extração de post",
    });
    return mapExtraction(data, i.text, i.transcript);
  };
  if (chunks.length <= 1) return mergeChunkClaims([await call(input)]);
  const limit = pLimit(CHUNK_CONCURRENCY);
  // o texto do post (título e descrição) vai só com o primeiro bloco
  const text = input.text.slice(0, MAX_TEXT_CHARS_WITH_CHUNKS);
  const settled = await Promise.allSettled(
    chunks.map((transcript, i) =>
      limit(() => {
        if (signal?.aborted) throw new Error("cancelado");
        return call({ ...input, text: i === 0 ? text : "", transcript });
      }),
    ),
  );
  const failed = settled.find((r): r is PromiseRejectedResult => r.status === "rejected");
  if (failed) throw failed.reason;
  return mergeChunkClaims(settled.map((r) => (r as PromiseFulfilledResult<ExtractedClaim[]>).value));
}
