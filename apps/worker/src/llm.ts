// Cliente OpenRouter (chat completions) com retentativas, JSON validado por zod e reparo.
// Docs: https://openrouter.ai/docs/api-reference/overview
//       https://openrouter.ai/docs/features/web-search  (plugins:[{id:"web"}] → message.annotations[].url_citation)
//       https://openrouter.ai/docs/api-reference/parameters (response_format {type:"json_object"})

import type { z } from "zod";
import { errMsg, log, sleep } from "./log.ts";

export interface ChatMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

export interface UrlCitation {
  url: string;
  title: string;
  content?: string;
}

/** Preferência de provedores do OpenRouter (https://openrouter.ai/docs/features/provider-routing). */
export interface ProviderPrefs {
  /** provedores tentados nesta ordem (slugs; os que não servem o modelo são pulados) */
  order: string[];
  /** esgotada a ordem, deixa o OpenRouter escolher (só vale para erro do provedor, não para o nosso timeout) */
  allow_fallbacks: boolean;
}

export interface ChatOptions {
  model: string;
  messages: ChatMessage[];
  /** sem isto, o OpenRouter roteia sozinho (balanceado pelo preço) */
  provider?: ProviderPrefs;
  /** modelo/provedores das retentativas (ex.: a 1ª tentativa travou num provedor barato) */
  retryWith?: { model?: string; provider?: ProviderPrefs };
  /** plugin web do OpenRouter */
  webSearch?: { maxResults?: number; engine?: string } | false;
  /** response_format: {type:"json_object"} (cai para texto livre se o modelo/provedor recusar) */
  jsonMode?: boolean;
  temperature?: number;
  maxTokens?: number;
  /** timeout de cada chamada HTTP (padrão 45 s) */
  timeoutMs?: number;
  /** retentativas após a 1ª falha (padrão 2) */
  retries?: number;
  /** cancela a chamada e as retentativas (prazo total estourado) */
  signal?: AbortSignal;
  /** rótulo para logs */
  label?: string;
}

export interface ChatResult {
  content: string;
  citations: UrlCitation[];
  model: string;
  /** provedor que respondeu, como o OpenRouter informa */
  provider: string | null;
}

const endpoint = () => (process.env.OPENROUTER_BASE_URL ?? "https://openrouter.ai/api/v1") + "/chat/completions";

class HttpError extends Error {
  constructor(public status: number, msg: string) {
    super(msg);
  }
}

function retryable(e: unknown): boolean {
  if (e instanceof HttpError) return e.status === 429 || e.status >= 500 || e.status === 408;
  return true; // rede, timeout, resposta vazia
}

async function chatOnce(o: ChatOptions, jsonMode: boolean): Promise<ChatResult> {
  const key = process.env.OPENROUTER_API_KEY;
  if (!key) throw new Error("OPENROUTER_API_KEY não definida");
  const body: Record<string, unknown> = { model: o.model, messages: o.messages };
  if (o.temperature !== undefined) body.temperature = o.temperature;
  if (o.maxTokens !== undefined) body.max_tokens = o.maxTokens;
  if (jsonMode) body.response_format = { type: "json_object" };
  if (o.provider) body.provider = o.provider;
  if (o.webSearch) {
    const plugin: Record<string, unknown> = { id: "web", max_results: o.webSearch.maxResults ?? 5 };
    if (o.webSearch.engine) plugin.engine = o.webSearch.engine;
    body.plugins = [plugin];
  }
  const res = await fetch(endpoint(), {
    method: "POST",
    headers: {
      Authorization: `Bearer ${key}`,
      "Content-Type": "application/json",
      "HTTP-Referer": process.env.OPENROUTER_REFERER ?? "https://github.com/debate-checker",
      "X-Title": "Checagem de debates",
    },
    body: JSON.stringify(body),
    signal: o.signal ? AbortSignal.any([AbortSignal.timeout(o.timeoutMs ?? 45_000), o.signal]) : AbortSignal.timeout(o.timeoutMs ?? 45_000),
  });
  const text = await res.text();
  if (!res.ok) throw new HttpError(res.status, `OpenRouter HTTP ${res.status}: ${text.slice(0, 400)}`);
  let json: any;
  try {
    json = JSON.parse(text);
  } catch {
    throw new Error(`OpenRouter: resposta não é JSON: ${text.slice(0, 200)}`);
  }
  // Erros podem vir no corpo (HTTP 200) como `error` ou `choices[].error`.
  const choice = json.choices?.[0];
  const apiErr = json.error ?? choice?.error;
  if (apiErr) {
    const code = Number(apiErr.code ?? 500);
    throw new HttpError(Number.isFinite(code) ? code : 500, `OpenRouter erro: ${JSON.stringify(apiErr).slice(0, 400)}`);
  }
  const content: string = choice?.message?.content ?? "";
  if (!content.trim()) throw new Error(`OpenRouter: resposta vazia (finish_reason=${choice?.finish_reason})`);
  const citations: UrlCitation[] = [];
  for (const a of choice?.message?.annotations ?? []) {
    if (a?.type === "url_citation" && a.url_citation?.url) {
      citations.push({ url: String(a.url_citation.url), title: String(a.url_citation.title ?? ""), content: a.url_citation.content });
    }
  }
  return { content, citations, model: json.model ?? o.model, provider: typeof json.provider === "string" ? json.provider : null };
}

/** Uma chamada com `retries` retentativas (padrão 2; backoff 2 s, 6 s). */
export async function chat(o: ChatOptions): Promise<ChatResult> {
  let jsonMode = o.jsonMode === true;
  let lastErr: unknown;
  const maxAttempts = (o.retries ?? 2) + 1;
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    if (o.signal?.aborted) throw new Error("prazo da operação estourou (cancelado)");
    try {
      return await chatOnce(attempt > 0 && o.retryWith ? { ...o, ...o.retryWith } : o, jsonMode);
    } catch (e) {
      lastErr = e;
      if (o.signal?.aborted) break;
      if (jsonMode && e instanceof HttpError && e.status === 400 && /response_format|json/i.test(e.message)) {
        log("llm", `${o.label ?? o.model}: modelo recusou response_format; usando texto livre com instrução de JSON`);
        jsonMode = false;
        attempt--; // não conta como tentativa
        continue;
      }
      if (!retryable(e) || attempt >= maxAttempts - 1) break;
      const wait = attempt === 0 ? 2000 : 6000;
      log("llm", `${o.label ?? o.model}: ${errMsg(e)} — retentando em ${wait / 1000}s`);
      await sleep(wait);
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error(String(lastErr));
}

/** Extrai o primeiro objeto JSON de um texto (tolera cercas ```json e texto em volta). */
export function extractJson(text: string): unknown {
  let t = text.trim();
  const fence = /```(?:json)?\s*([\s\S]*?)```/i.exec(t);
  if (fence?.[1]) t = fence[1].trim();
  try {
    return JSON.parse(t);
  } catch {
    /* tenta recortar */
  }
  const start = t.indexOf("{");
  const end = t.lastIndexOf("}");
  if (start >= 0 && end > start) return JSON.parse(t.slice(start, end + 1));
  throw new Error("nenhum objeto JSON encontrado");
}

function formatIssues(err: z.ZodError): string {
  return err.issues
    .slice(0, 8)
    .map((i) => `${i.path.join(".") || "(raiz)"}: ${i.message}`)
    .join("; ");
}

export interface JsonResult<T> {
  data: T;
  citations: UrlCitation[];
  model: string;
  provider: string | null;
}

/**
 * Chama o modelo, valida a saída com zod e, se inválida, faz UMA tentativa de reparo
 * (sem busca web; as citações da primeira chamada são mantidas).
 */
export async function chatJson<T>(schema: z.ZodType<T>, o: ChatOptions): Promise<JsonResult<T>> {
  const first = await chat(o);
  let problem: string;
  try {
    const parsed = schema.safeParse(extractJson(first.content));
    if (parsed.success) return { data: parsed.data, citations: first.citations, model: first.model, provider: first.provider };
    problem = formatIssues(parsed.error);
  } catch (e) {
    problem = errMsg(e);
  }
  log("llm", `${o.label ?? o.model}: JSON inválido (${problem}); tentando reparo`);
  const repair = await chat({
    ...o,
    webSearch: false,
    messages: [
      ...o.messages,
      { role: "assistant", content: first.content },
      {
        role: "user",
        content: `Sua resposta não é um JSON válido no formato pedido (${problem}). Responda novamente APENAS com o objeto JSON corrigido, sem texto adicional nem cercas de código.`,
      },
    ],
  });
  const parsed2 = schema.safeParse(extractJson(repair.content));
  if (!parsed2.success) throw new Error(`JSON inválido após reparo: ${formatIssues(parsed2.error)}`);
  return { data: parsed2.data, citations: first.citations, model: first.model, provider: first.provider };
}
