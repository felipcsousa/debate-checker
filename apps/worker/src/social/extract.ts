// Extração de afirmações de um post: schema da saída do modelo e mapeamento para afirmações com citação literal.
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

export interface ExtractDeps {
  chatJson: typeof chatJson;
}

export async function extractPostClaims(input: PostPromptInput, deps: ExtractDeps = { chatJson }, signal?: AbortSignal): Promise<ExtractedClaim[]> {
  const { data } = await deps.chatJson(postExtractionSchema, {
    model: process.env.MODEL_FAST!,
    messages: postExtractionPrompt(input),
    jsonMode: true,
    temperature: 0,
    timeoutMs: 60_000,
    signal,
    label: "extração de post",
  });
  return mapExtraction(data, input.text, input.transcript);
}
