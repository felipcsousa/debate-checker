// Checagem por IA de uma checagem editorial (docs/redes.md, 1.4): o checador da v1 (busca web, fontes reais, "sem fonte → sem_dados")
// e, em seguida, a revisão v2 por fatos atômicos. O resultado é um rascunho em ai_*, nunca a publicação.
import pLimit from "p-limit";
import type { Source, Verdict } from "@debate/shared";
import { CHECK_PROVIDERS, CHECK_RETRY_PROVIDERS, CHECK_TIMEOUT_MS, factSchema, reconcileSources } from "../analysis.ts";
import { chatJson, type UrlCitation } from "../llm.ts";
import { errMsg, log } from "../log.ts";
import { factcheckPrompt } from "../prompts.ts";
import { reviewWithModel, type ReviewClaim } from "../v2/review.ts";
import { llmConfigError } from "./process.ts";
import * as store from "./store.ts";

export const CHECK_CONCURRENCY = 2;
/** Prazo de cada tentativa (checagem ou revisão) e número de tentativas (1 retentativa). */
export const ATTEMPT_DEADLINE_MS = 150_000;
export const ATTEMPTS = 2;

export interface CheckDeps {
  chatJson: typeof chatJson;
  reviewWithModel: typeof reviewWithModel;
}
const realDeps: CheckDeps = { chatJson, reviewWithModel };

export interface FirstPass {
  verdict: Verdict;
  explanation: string;
  sources: Source[];
  confidence: number | null;
  /** o veredito virou sem_dados por falta de fonte verificável */
  noSource: boolean;
}

/** Mesma regra de `Analyzer.checkClaim` (analysis.ts): só fontes devolvidas pela busca; sem fonte, o veredito vira sem_dados. */
export function finalizeFirstPass(data: { verdict: Verdict; explanation: string; sources: Source[]; confidence?: number | null }, citations: UrlCitation[]): FirstPass {
  const sources = reconcileSources(data.sources, citations);
  let verdict = data.verdict;
  let explanation = data.explanation.trim();
  let confidence = data.confidence ?? null;
  let noSource = false;
  if (!sources.length && verdict !== "sem_dados") {
    noSource = true;
    verdict = "sem_dados";
    explanation = `Não foi possível confirmar fontes confiáveis para esta afirmação. ${explanation}`;
    confidence = Math.min(confidence ?? 0.3, 0.3);
  }
  return { verdict, explanation, sources, confidence, noSource };
}

/** O prompt da v1 diz "em debate"; aqui a fala é uma publicação. A função original não é alterada. */
export function postFactcheckPrompt(who: string, claim: string, quote: string) {
  return factcheckPrompt(who, claim, quote).map((m) => ({ ...m, content: m.content.replace("em debate):", "em publicação nas redes sociais):") }));
}

/** Executa `fn` com prazo próprio por tentativa e uma retentativa. */
export async function withAttempts<T>(fn: (signal: AbortSignal) => Promise<T>, label: string, attempts = ATTEMPTS, deadlineMs = ATTEMPT_DEADLINE_MS, parent?: AbortSignal): Promise<T> {
  let last: unknown;
  for (let i = 0; i < attempts; i++) {
    try {
      return await fn(parent ? AbortSignal.any([parent, AbortSignal.timeout(deadlineMs)]) : AbortSignal.timeout(deadlineMs));
    } catch (e) {
      last = e;
      if (parent?.aborted) break;
      if (i < attempts - 1) log("redes", `${label}: ${errMsg(e)} — nova tentativa`);
    }
  }
  throw last instanceof Error ? last : new Error(String(last));
}

export interface CheckInput {
  id: number;
  claim: string;
  who: string;
  quote: string;
}

/** Checagem da v1 + revisão v2. Falha da checagem lança; falha só da revisão mantém o resultado da v1, com uma nota. */
export async function runAiCheck(input: CheckInput, deps: CheckDeps = realDeps, parent?: AbortSignal): Promise<{ result: store.AiResult; note: string | null }> {
  const first = await withAttempts(async (signal) => {
    const { data, citations } = await deps.chatJson(factSchema, {
      model: process.env.MODEL_FACTCHECK!,
      provider: CHECK_PROVIDERS,
      retryWith: { provider: CHECK_RETRY_PROVIDERS },
      messages: postFactcheckPrompt(input.who, input.claim, input.quote),
      webSearch: { maxResults: 5, engine: process.env.WEB_SEARCH_ENGINE || undefined },
      temperature: 0.1,
      timeoutMs: CHECK_TIMEOUT_MS,
      retries: 0,
      signal,
      label: `checagem de redes #${input.id}`,
    });
    return finalizeFirstPass(data, citations);
  }, `checagem #${input.id}`, ATTEMPTS, ATTEMPT_DEADLINE_MS, parent);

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
      ATTEMPTS,
      ATTEMPT_DEADLINE_MS,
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
  if (!store.claimCheck(fc.id)) return;
  try {
    const cfg = llmConfigError(process.env, ["OPENROUTER_API_KEY", "MODEL_FACTCHECK"]);
    if (cfg) throw new Error(cfg.replace(' e devolva o post a "new" para reprocessar', ' e peça "rechecar com IA"'));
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
  } finally {
    store.releaseCheck(fc.id);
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
