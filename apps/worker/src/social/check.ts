// Checagem por IA de uma checagem editorial (docs/redes.md, 1.4): o checador da v1 (busca web, fontes reais, "sem fonte → sem_dados")
// e, em seguida, a revisão v2 por fatos atômicos. O resultado é um rascunho em ai_*, nunca a publicação.
import pLimit from "p-limit";
import { z } from "zod";
import { applySourceRule, CHECK_PROVIDERS, CHECK_RETRY_PROVIDERS, CHECK_TIMEOUT_MS, factSchema } from "../analysis.ts";
import { chatJson } from "../llm.ts";
import { errMsg, log } from "../log.ts";
import { factcheckPrompt, headlinePrompt } from "../prompts.ts";
import { withRetry } from "../retry.ts";
import { reviewWithModel, type ReviewClaim } from "../v2/review.ts";
import { llmConfigError } from "./process.ts";
import * as store from "./store.ts";

export const CHECK_CONCURRENCY = 2;
/** Prazo de cada tentativa (checagem ou revisão) e número de tentativas (1 retentativa). */
export const ATTEMPT_DEADLINE_MS = 150_000;
export const ATTEMPTS = 2;

/** Título curto: prazo de uma única tentativa, para não atrasar a checagem. */
export const HEADLINE_TIMEOUT_MS = 30_000;
export const HEADLINE_MAX = 140;

/** Corta em `max` na última fronteira de palavra e fecha com "…" (o total fica dentro de `max`). */
export function cutHeadline(text: string, max: number = HEADLINE_MAX): string {
  if (text.length <= max) return text;
  const head = text.slice(0, max - 1);
  const at = head.lastIndexOf(" ");
  const words = at > 0 ? head.slice(0, at) : head; // uma palavra só, sem espaço: corte seco
  return words.replace(/[\s,;:.\-–—]+$/, "") + "…";
}

const headlineSchema = z.object({ headline: z.string().trim().min(1) });

export interface HeadlineInput {
  who: string;
  claim: string;
  verdict: string;
  explanation: string;
}

/** Título sugerido (MODEL_FAST, sem busca na web), cortado em HEADLINE_MAX. Lança em qualquer falha. */
export async function headlineWithModel(input: HeadlineInput, signal?: AbortSignal): Promise<string> {
  const { data } = await chatJson(headlineSchema, {
    model: process.env.MODEL_FAST!,
    messages: headlinePrompt(input.who, input.claim, input.verdict, input.explanation),
    webSearch: false,
    temperature: 0.1,
    timeoutMs: HEADLINE_TIMEOUT_MS,
    retries: 0,
    signal,
    label: "título da checagem",
  });
  return cutHeadline(data.headline);
}

export interface CheckDeps {
  chatJson: typeof chatJson;
  reviewWithModel: typeof reviewWithModel;
  headline: typeof headlineWithModel;
}
const realDeps: CheckDeps = { chatJson, reviewWithModel, headline: headlineWithModel };

/** Onde a fala aconteceu, no prompt da v1 (que diz "em debate"). */
export const POST_CONTEXT = "em publicação nas redes sociais";

/** Executa `fn` com prazo próprio por tentativa e uma retentativa imediata (nenhuma se o processo está encerrando). */
export function withAttempts<T>(fn: (signal: AbortSignal) => Promise<T>, label: string, parent?: AbortSignal): Promise<T> {
  return withRetry(() => fn(parent ? AbortSignal.any([parent, AbortSignal.timeout(ATTEMPT_DEADLINE_MS)]) : AbortSignal.timeout(ATTEMPT_DEADLINE_MS)), {
    label,
    delaysMs: Array<number>(ATTEMPTS - 1).fill(0),
    isRetryable: () => true,
    shouldAbort: () => !!parent?.aborted,
  });
}

export interface CheckInput {
  id: number;
  claim: string;
  who: string;
  quote: string;
}

/** Checagem da v1 + revisão v2 + título. Falha da checagem lança; falha só da revisão mantém o resultado da v1, com uma nota; falha do título deixa-o null, com uma nota. */
export async function runAiCheck(input: CheckInput, deps: CheckDeps = realDeps, parent?: AbortSignal): Promise<{ result: store.AiResult; note: string | null }> {
  const { result, note } = await checkAndReview(input, deps, parent);
  // o título parte do veredito final (o da revisão pode ter mudado); vale também para "sem_dados"
  let headline: string | null = null;
  let headlineNote: string | null = null;
  try {
    const signal = parent ? AbortSignal.any([parent, AbortSignal.timeout(HEADLINE_TIMEOUT_MS)]) : AbortSignal.timeout(HEADLINE_TIMEOUT_MS);
    const h = (await deps.headline({ who: input.who, claim: input.claim, verdict: result.verdict, explanation: result.explanation }, signal)).trim();
    if (!h) throw new Error("resposta vazia");
    headline = cutHeadline(h);
  } catch (e) {
    if (parent?.aborted) throw e;
    headlineNote = `Título não gerado (${errMsg(e)}).`;
  }
  return { result: { ...result, headline }, note: [note, headlineNote].filter(Boolean).join(" ") || null };
}

async function checkAndReview(input: CheckInput, deps: CheckDeps, parent?: AbortSignal): Promise<{ result: Omit<store.AiResult, "headline">; note: string | null }> {
  const first = await withAttempts(async (signal) => {
    const { data, citations } = await deps.chatJson(factSchema, {
      model: process.env.MODEL_FACTCHECK!,
      provider: CHECK_PROVIDERS,
      retryWith: { provider: CHECK_RETRY_PROVIDERS },
      messages: factcheckPrompt(input.who, input.claim, input.quote, POST_CONTEXT),
      webSearch: { maxResults: 5, engine: process.env.WEB_SEARCH_ENGINE || undefined },
      temperature: 0.1,
      timeoutMs: CHECK_TIMEOUT_MS,
      retries: 0,
      signal,
      label: `checagem de redes #${input.id}`,
    });
    return applySourceRule(data, citations);
  }, `checagem #${input.id}`, parent);

  const v1: ReviewClaim = {
    id: input.id,
    segment_id: 0,
    start_ms: 0,
    claim: input.claim,
    quote: input.quote,
    duplicate_of: null,
    status: "done",
    verdict: first.verdict,
    explanation: first.explanation,
    sources: first.sources,
    confidence: first.confidence,
    edited_by_editor: false,
  };
  try {
    const review = await withAttempts(
      (signal) => deps.reviewWithModel(v1, input.who, [], signal, { timeoutMs: ATTEMPT_DEADLINE_MS, retries: 0 }),
      `revisão #${input.id}`,
      parent,
    );
    return {
      result: { verdict: review.verdict, explanation: review.explanation, sources: review.sources, confidence: review.confidence, parts: review.parts },
      note: review.changed ? `Revisão v2 mudou o veredito de "${first.verdict}" para "${review.verdict}"${review.reason ? `: ${review.reason}` : "."}` : null,
    };
  } catch (e) {
    if (parent?.aborted) throw e;
    return {
      result: { verdict: first.verdict, explanation: first.explanation, sources: first.sources, confidence: first.confidence, parts: [] },
      note: `Revisão v2 indisponível (${errMsg(e)}); vale o resultado da primeira checagem.`,
    };
  }
}

/** Pega uma checagem pendente, roda a IA e grava o rascunho (`ai_*`); falha vira `ai_status = 'error'` com `ai_error` e evento. */
export async function checkOne(fc: store.PendingCheck, deps: CheckDeps = realDeps, signal?: AbortSignal): Promise<void> {
  try {
    const cfg = llmConfigError(process.env, ["OPENROUTER_API_KEY", "MODEL_FACTCHECK"], 'peça "rechecar com IA"');
    if (cfg) throw new Error(cfg);
    const ctx = await store.checkContext(fc.id);
    const t0 = Date.now();
    const { result, note } = await runAiCheck({ id: fc.id, claim: fc.claim, who: ctx.who, quote: ctx.quote }, deps, signal);
    const ok = await store.saveCheck(fc.id, result, note);
    log("redes", `checagem ${fc.id}: ${result.verdict} (${result.sources.length} fonte(s), ${Math.round((Date.now() - t0) / 1000)}s)${ok ? "" : " [ignorado: mudou no meio]"}`);
  } catch (e) {
    if (signal?.aborted) {
      log("redes", `checagem ${fc.id}: interrompida pelo encerramento; continua pendente`);
      return;
    }
    log("redes", `checagem ${fc.id}: erro: ${errMsg(e)}`);
    await store.failCheck(fc.id, errMsg(e)).catch((e2) => log("redes", `checagem ${fc.id}: não consegui gravar o erro: ${errMsg(e2)}`));
  }
}

/** Uma varredura das checagens pendentes (maior prioridade primeiro). Devolve quantas rodou. */
export async function runCheckQueueOnce(concurrency = CHECK_CONCURRENCY, deps: CheckDeps = realDeps, signal?: AbortSignal): Promise<number> {
  if (signal?.aborted) return 0;
  const pending = await store.listPendingChecks(concurrency * 3);
  const limit = pLimit(concurrency);
  await Promise.all(pending.map((fc) => limit(() => (signal?.aborted ? Promise.resolve() : checkOne(fc, deps, signal)))));
  return pending.length;
}
