/**
 * Poller: dono do tempo de todo polling do navegador (feed, chat, torcida, presença).
 * Cuida de intervalo, jitter, backoff, timeout, pausa com a aba oculta e descarte de resposta velha.
 * Quem o usa diz só o que buscar (`tick`) e o que fazer com a resposta; o cursor é dele.
 * Sem React e sem DOM obrigatório: o ambiente (relógio, aleatório, visibilidade) é injetável.
 */

export interface PollResult {
  /** false = o poll falhou (conta para o backoff). Erro lançado e timeout também contam. */
  ok: boolean;
  /** Espera até o próximo poll, em ms (antes do jitter). Vale também em falha. Padrão: intervalo ou backoff. */
  next?: number;
}

export interface PollContext {
  /** Zera o prazo do timeout: um `tick` com vários pedidos em sequência dá `timeoutMs` a cada um. */
  renewTimeout(): void;
}

export interface PollerEnv {
  random(): number;
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
  isHidden(): boolean;
  /** Avisa quando a visibilidade muda; devolve o cancelamento. */
  onVisibilityChange(cb: () => void): () => void;
}

export interface PollerConfig {
  /**
   * Um poll. Use `signal` em todo fetch e confira `signal.aborted` antes de aplicar o resultado:
   * abortado = poll descartado (stop, aba oculta, kick ou timeout). Lançar erro = falha.
   */
  tick(signal: AbortSignal, ctx: PollContext): Promise<PollResult>;
  intervalMs: number;
  /** Espera fixa após falha. Sem isto, backoff exponencial: min(maxBackoffMs, intervalMs · 2^falhas). */
  retryMs?: number;
  /** Teto do backoff exponencial (padrão 15 s). */
  maxBackoffMs?: number;
  /** Prazo de cada poll; estourar conta como falha (padrão 8 s). */
  timeoutMs?: number;
  /** Pausa e aborta com a aba oculta; volta a consultar ao reaparecer (padrão: true). */
  pauseWhenHidden?: boolean;
  /** Falha por erro lançado ou timeout (não por `ok: false` nem por abort nosso). */
  onFailure?(error: unknown): void;
  env?: Partial<PollerEnv>;
}

export interface Poller {
  /** Para para sempre: aborta o que está no ar e cancela o timer. Silencioso. */
  stop(): void;
  /** Consulta já, abortando o poll em andamento e zerando o timer. Sem efeito oculto (com pausa) ou parado. */
  kick(): void;
}

export const POLL_TIMEOUT_MS = 8000;
export const MAX_BACKOFF_MS = 15_000;

const MAX_FAILURES = 10;

const browserEnv: PollerEnv = {
  random: () => Math.random(),
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
  isHidden: () => document.hidden,
  onVisibilityChange: (cb) => {
    document.addEventListener("visibilitychange", cb);
    return () => document.removeEventListener("visibilitychange", cb);
  },
};

/** Espera antes do próximo poll, sem jitter. `failures` já inclui a falha que acabou de acontecer. */
export function pollDelay(failures: number, intervalMs: number, retryMs: number | undefined, maxBackoffMs: number): number {
  if (failures <= 0) return intervalMs;
  if (retryMs !== undefined) return retryMs;
  return Math.min(maxBackoffMs, intervalMs * 2 ** failures);
}

export function startPoller(config: PollerConfig): Poller {
  const { tick, intervalMs, retryMs, maxBackoffMs = MAX_BACKOFF_MS, timeoutMs = POLL_TIMEOUT_MS, pauseWhenHidden = true, onFailure } = config;
  const env: PollerEnv = { ...browserEnv, ...config.env };

  let stopped = false;
  let failures = 0;
  // Cada poll tem uma geração; abort nosso (stop, oculto, kick) a invalida e a resposta dele é descartada.
  // O timeout não mexe na geração: é falha do poll, não abort nosso.
  let generation = 0;
  let controller: AbortController | undefined;
  let timer: unknown;
  let timeoutTimer: unknown;
  let timedOut = false;

  const paused = () => pauseWhenHidden && env.isHidden();

  function clearTimers() {
    env.clearTimeout(timer);
    env.clearTimeout(timeoutTimer);
  }

  /** Cancela o timer e aborta o poll em andamento sem reportar nada. */
  function invalidate() {
    generation++;
    clearTimers();
    controller?.abort();
    controller = undefined;
  }

  function schedule(delayMs: number) {
    if (stopped || paused()) return;
    env.clearTimeout(timer);
    // Jitter evita que milhares de abas sincronizem os pedidos (e voltem todas juntas após uma queda).
    timer = env.setTimeout(() => void run(), delayMs * (0.9 + env.random() * 0.2));
  }

  async function run() {
    if (stopped || paused()) return;
    invalidate();
    const mine = generation;
    const ctrl = new AbortController();
    controller = ctrl;
    timedOut = false;
    // O timeout vale mesmo que o `tick` ignore o signal: a corrida o solta, e o abort cancela o fetch.
    let expire: () => void = () => {};
    const expired = new Promise<void>((resolve) => (expire = resolve));
    const armTimeout = () => {
      env.clearTimeout(timeoutTimer);
      timeoutTimer = env.setTimeout(() => {
        timedOut = true;
        ctrl.abort();
        expire();
      }, timeoutMs);
    };
    armTimeout();

    let result: PollResult = { ok: true };
    let error: unknown;
    let threw = false;
    try {
      const work = tick(ctrl.signal, {
        renewTimeout: () => {
          if (mine === generation && !timedOut) armTimeout();
        },
      });
      result = await Promise.race([work, expired.then((): PollResult => ({ ok: false }))]);
    } catch (e) {
      threw = true;
      error = e;
    }
    if (mine !== generation) return; // abort nosso: quem abortou cuida do resto
    env.clearTimeout(timeoutTimer);
    let failed = threw || !result.ok;
    if (timedOut) {
      failed = true;
      threw = true;
      error = new Error("timeout");
    }

    if (failed) {
      failures = Math.min(failures + 1, MAX_FAILURES);
      if (threw) {
        try {
          onFailure?.(error);
        } catch {
          /* o aviso não pode derrubar o laço */
        }
      }
    } else {
      failures = 0;
    }
    if (controller === ctrl) controller = undefined;
    schedule(result.next ?? pollDelay(failures, intervalMs, retryMs, maxBackoffMs));
  }

  const unsubscribe = env.onVisibilityChange(() => {
    if (stopped || !pauseWhenHidden) return;
    if (env.isHidden()) invalidate();
    else void run();
  });

  void run(); // primeira consulta logo na partida (a menos que a aba já esteja oculta)

  return {
    stop() {
      if (stopped) return;
      stopped = true;
      invalidate();
      unsubscribe();
    },
    kick() {
      void run();
    },
  };
}
