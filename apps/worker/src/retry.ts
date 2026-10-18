// Retentativa com backoff para escritas no banco (o túnel da Guará pode cair por alguns segundos).

import { errMsg, log, sleep } from "./log.ts";

/** 1, 2, 4, 8, 15, 15, 15 s ≈ 60 s no total. */
export const DB_RETRY_DELAYS_MS = [1000, 2000, 4000, 8000, 15_000, 15_000, 15_000];

/** Classes SQLSTATE que valem retentativa: conexão (08), recursos (53), operador (57), deadlock/serialização (40). */
const TRANSIENT_SQLSTATE = /^(08|53|57|58|40)/;

/**
 * Erro transitório do Postgres/rede? Erros de SQL (violação de constraint, sintaxe, tipo) não adiantam repetir.
 * Erros sem SQLSTATE (ECONNREFUSED, "Connection terminated", timeout do pool) são tratados como transitórios.
 */
export function isTransientDbError(e: unknown): boolean {
  const code = (e as { code?: unknown } | null)?.code;
  if (typeof code === "string" && /^[0-9A-Z]{5}$/.test(code)) return TRANSIENT_SQLSTATE.test(code);
  return true;
}

export interface RetryOptions {
  delaysMs?: number[];
  label?: string;
  isRetryable?: (e: unknown) => boolean;
  sleepFn?: (ms: number) => Promise<void>;
  /** para de tentar quando devolve true (ex.: processo encerrando de vez) */
  shouldAbort?: () => boolean;
}

/** Executa `fn(attempt)`; em erro transitório espera e tenta de novo. Relança o último erro ao esgotar. */
export async function withRetry<T>(fn: (attempt: number) => Promise<T>, o: RetryOptions = {}): Promise<T> {
  const delays = o.delaysMs ?? DB_RETRY_DELAYS_MS;
  const retryable = o.isRetryable ?? isTransientDbError;
  const wait = o.sleepFn ?? sleep;
  for (let attempt = 0; ; attempt++) {
    try {
      return await fn(attempt);
    } catch (e) {
      if (attempt >= delays.length || !retryable(e) || o.shouldAbort?.()) throw e;
      const d = delays[attempt]!;
      log("retry", `${o.label ?? "operação"}: ${errMsg(e)} — tentativa ${attempt + 2} em ${d / 1000}s`);
      await wait(d);
    }
  }
}
