// Cliente da OpenRouter Decisions API (modelos de decisão, ex.: Jev): em vez de gerar texto, o modelo
// responde perguntas estruturadas (hoje só "choice") com probabilidades. Genérico para reuso (Score, Noul...).

import { z } from "zod";
import { errMsg, log, sleep } from "./log.ts";

const endpoint = () => process.env.OPENROUTER_DECISIONS_URL ?? "https://openrouter.ai/api/alpha/decisions";

export const DEFAULT_DECISION_MODEL = "typesafe/jev-1.14";
export const decisionModel = () => process.env.MODEL_DECISION || DEFAULT_DECISION_MODEL;
/** Acima de ~32 KB o Jev entra em modo mais lento e menos preciso. */
export const MAX_STATE_CHARS = 20_000;

export interface ChoiceQuestion {
  type: "choice";
  instructions: string;
  /** chave = opção devolvida em `choice`; valor = descrição da opção */
  criteria: Record<string, string>;
}
export type DecisionQuestions = Record<string, ChoiceQuestion>;

const answerSchema = z.object({
  type: z.string(),
  choice: z.string().optional(),
  probabilities: z.record(z.string(), z.number()).optional(),
  confidence: z.number().min(0).max(1).optional(),
});
export const decisionResponseSchema = z.object({
  answers: z.record(z.string(), answerSchema),
  usage: z.object({ input_tokens: z.number().optional(), cost: z.number().optional() }).partial().optional(),
});
export type DecisionAnswer = z.infer<typeof answerSchema>;
export type DecisionResponse = z.infer<typeof decisionResponseSchema>;

export interface DecideOptions {
  model?: string;
  timeoutMs?: number;
  /** retentativas além da 1ª chamada (padrão 1) */
  retries?: number;
  label?: string;
}

class DecisionHttpError extends Error {
  constructor(public status: number, msg: string) {
    super(msg);
  }
}

/** Limita o tamanho total do `state`, cortando os itens mais longos (o mais importante costuma ser o último). */
export function capState(state: string[], maxChars = MAX_STATE_CHARS): string[] {
  let total = state.reduce((n, s) => n + s.length, 0);
  if (total <= maxChars) return state;
  const out = [...state];
  // corta primeiro o item mais longo, até caber
  while (total > maxChars) {
    let k = 0;
    for (let i = 1; i < out.length; i++) if (out[i]!.length > out[k]!.length) k = i;
    const cut = Math.min(out[k]!.length - 200, total - maxChars + 1);
    if (cut <= 0) break;
    out[k] = out[k]!.slice(0, out[k]!.length - cut) + "…";
    total -= cut - 1;
  }
  return out;
}

async function decideOnce(state: string[], questions: DecisionQuestions, o: DecideOptions): Promise<DecisionResponse> {
  const key = process.env.OPENROUTER_API_KEY;
  if (!key) throw new Error("OPENROUTER_API_KEY não definida");
  const res = await fetch(endpoint(), {
    method: "POST",
    headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
    body: JSON.stringify({ model: o.model ?? decisionModel(), state: capState(state), questions }),
    signal: AbortSignal.timeout(o.timeoutMs ?? 15_000),
  });
  const text = await res.text();
  if (!res.ok) throw new DecisionHttpError(res.status, `Decisions HTTP ${res.status}: ${text.slice(0, 300)}`);
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    throw new Error(`Decisions: resposta não é JSON: ${text.slice(0, 200)}`);
  }
  const parsed = decisionResponseSchema.safeParse(json);
  if (!parsed.success) throw new Error(`Decisions: resposta fora do formato: ${parsed.error.message.slice(0, 300)}`);
  return parsed.data;
}

/** Faz as perguntas sobre o `state` (lista de textos em pt-BR). Lança em erro de HTTP, timeout ou formato. */
export async function decide(state: string[], questions: DecisionQuestions, o: DecideOptions = {}): Promise<DecisionResponse> {
  const maxAttempts = (o.retries ?? 1) + 1;
  let lastErr: unknown;
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    try {
      return await decideOnce(state, questions, o);
    } catch (e) {
      lastErr = e;
      const retry = !(e instanceof DecisionHttpError) || e.status === 429 || e.status >= 500 || e.status === 408;
      if (!retry || attempt >= maxAttempts - 1) break;
      log("decision", `${o.label ?? "decide"}: ${errMsg(e)} — retentando em 1s`);
      await sleep(1000);
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error(String(lastErr));
}
