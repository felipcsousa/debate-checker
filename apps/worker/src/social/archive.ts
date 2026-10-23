// Cópia arquivada (Wayback Machine, Save Page Now). `archive_url` só é gravado depois de uma resposta OK com o endereço do
// snapshot; falha deixa NULL e a tentativa se repete no máximo uma vez. Se o web.archive.org falha, o archive.today é tentado
// em seguida (automático; `SOCIAL_ARCHIVE_TODAY=0` desliga).
import { errMsg, log } from "../log.ts";
import { createPgPostLifecycle, type PostLifecycle } from "./postLifecycle.ts";

const ORIGIN = "https://web.archive.org";
const SNAPSHOT = /^https:\/\/web\.archive\.org\/web\/\d{8,}/;

/** Endereço do snapshot: o `Content-Location` da resposta ou, se ela terminou redirecionada, a URL final. Outra coisa = null. */
export function archiveLocation(contentLocation: string | null | undefined, finalUrl: string | null | undefined): string | null {
  const candidates: string[] = [];
  if (contentLocation) {
    try {
      candidates.push(new URL(contentLocation, ORIGIN).href);
    } catch {
      /* cabeçalho inválido */
    }
  }
  if (finalUrl) candidates.push(finalUrl);
  return candidates.find((u) => SNAPSHOT.test(u)) ?? null;
}

// ---------- fila por serviço (intervalo mínimo, 429/503 pausam o serviço) ----------

/** 429 ou 503: o serviço pede calma. `retryAfterMs` vem do `Retry-After`, se houver. */
export class RateLimitError extends Error {
  constructor(
    readonly status: number,
    readonly retryAfterMs: number | null,
  ) {
    super(`HTTP ${status}`);
    this.name = "RateLimitError";
  }
}

/** O pedido saiu da fila (fila cheia ou shutdown) sem ter sido feito; o rearquivamento cobre depois. */
export class ArchiveSkippedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ArchiveSkippedError";
  }
}

/** `Retry-After` em segundos ou como data HTTP -> milissegundos de espera; null se ausente ou inválido. */
export function parseRetryAfter(value: string | null | undefined, nowMs: number): number | null {
  const v = value?.trim();
  if (!v) return null;
  if (/^\d+$/.test(v)) return Number(v) * 1000;
  const t = Date.parse(v);
  return Number.isNaN(t) ? null : Math.max(0, t - nowMs);
}

function httpError(res: Response): Error {
  if (res.status === 429 || res.status === 503) return new RateLimitError(res.status, parseRetryAfter(res.headers.get("retry-after"), Date.now()));
  return new Error(`HTTP ${res.status}`);
}

export const QUEUE_MAX = 200;
export const PAUSE_MIN_MS = 60_000;
export const PAUSE_MAX_MS = 30 * 60_000;
export const DEFAULT_INTERVAL_MS = { "web.archive.org": 20_000, "archive.today": 30_000 } as const;
export type ArchiveService = keyof typeof DEFAULT_INTERVAL_MS;

/** Intervalo mínimo entre pedidos: `SOCIAL_ARCHIVE_INTERVAL_MS` (vale para os dois serviços) ou o padrão de cada um. */
export function archiveIntervalMs(service: ArchiveService, env: NodeJS.ProcessEnv = process.env): number {
  const raw = env.SOCIAL_ARCHIVE_INTERVAL_MS?.trim();
  const n = raw && /^\d+$/.test(raw) ? Number(raw) : NaN;
  return Number.isFinite(n) ? n : DEFAULT_INTERVAL_MS[service];
}

export interface ServiceQueueOpts {
  name: string;
  intervalMs: number;
  maxQueue?: number;
  now?: () => number;
  /** espera `ms`; deve resolver cedo se o sinal abortar */
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
}

interface Item {
  fn: () => Promise<unknown>;
  priority: number;
  seq: number;
  resolve: (v: unknown) => void;
  reject: (e: unknown) => void;
  signal?: AbortSignal;
  cleanup: () => void;
}

/** Fila em memória de um serviço: concorrência 1, intervalo mínimo, e 429/503 pausam o serviço inteiro sem gastar tentativa. */
export class ServiceQueue {
  private items: Item[] = [];
  private seq = 0;
  private running = false;
  private nextAt = 0;
  private pausedUntil = 0;
  private strikes = 0;
  private wake = new AbortController();
  private readonly now: () => number;
  private readonly sleep: (ms: number, signal?: AbortSignal) => Promise<void>;
  private readonly maxQueue: number;
  private readonly intervalMs: number;
  private readonly name: string;

  constructor(o: ServiceQueueOpts) {
    this.name = o.name;
    this.intervalMs = o.intervalMs;
    this.maxQueue = o.maxQueue ?? QUEUE_MAX;
    this.now = o.now ?? Date.now;
    this.sleep = o.sleep ?? abortableSleep;
  }

  get size(): number {
    return this.items.length;
  }

  /** Entra na fila; maior `priority` passa na frente. A promessa resolve com o resultado de `fn` (429/503 reentram sozinhos). */
  run<T>(fn: () => Promise<T>, o: { priority?: number; signal?: AbortSignal } = {}): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      if (o.signal?.aborted) return reject(new ArchiveSkippedError(`${this.name}: cancelado antes de entrar na fila`));
      const item: Item = { fn, priority: o.priority ?? 0, seq: this.seq++, resolve: resolve as (v: unknown) => void, reject, signal: o.signal, cleanup: () => {} };
      this.enqueue(item);
      while (this.items.length > this.maxQueue) this.dropOldest();
      void this.pump();
    });
  }

  /** Põe na fila e vigia o sinal: abortar tira o pedido da fila. */
  private enqueue(item: Item): void {
    this.items.push(item);
    const signal = item.signal;
    if (!signal) return;
    const onAbort = () => {
      if (this.remove(item)) item.reject(new ArchiveSkippedError(`${this.name}: cancelado na fila`));
    };
    signal.addEventListener("abort", onAbort, { once: true });
    item.cleanup = () => signal.removeEventListener("abort", onAbort);
  }

  private remove(item: Item): boolean {
    const i = this.items.indexOf(item);
    if (i < 0) return false;
    this.items.splice(i, 1);
    item.cleanup();
    if (!this.items.length) this.wake.abort();
    return true;
  }

  /** Descarta o mais antigo (entre os de menor prioridade, para não perder os de checagem publicada). */
  private dropOldest(): void {
    const low = Math.min(...this.items.map((i) => i.priority));
    const victim = this.items.filter((i) => i.priority === low).reduce((a, b) => (a.seq <= b.seq ? a : b));
    this.remove(victim);
    log("redes", `fila do ${this.name} cheia (${this.maxQueue}): pedido mais antigo descartado; o rearquivamento cobre depois`);
    victim.reject(new ArchiveSkippedError(`${this.name}: fila cheia`));
  }

  private take(): Item {
    let best = this.items[0]!;
    for (const i of this.items) if (i.priority > best.priority || (i.priority === best.priority && i.seq < best.seq)) best = i;
    this.items.splice(this.items.indexOf(best), 1);
    best.cleanup();
    return best;
  }

  private pauseFor(retryAfterMs: number | null): number {
    this.strikes++;
    const ms = retryAfterMs ?? Math.min(PAUSE_MAX_MS, PAUSE_MIN_MS * 2 ** (this.strikes - 1));
    this.pausedUntil = this.now() + ms;
    return ms;
  }

  private async pump(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      while (this.items.length) {
        const wait = Math.max(this.nextAt, this.pausedUntil) - this.now();
        if (wait > 0) {
          if (this.wake.signal.aborted) this.wake = new AbortController();
          await this.sleep(wait, this.wake.signal);
          continue;
        }
        const item = this.take();
        try {
          item.resolve(await item.fn());
          this.strikes = 0;
        } catch (e) {
          if (e instanceof RateLimitError) {
            const ms = this.pauseFor(e.retryAfterMs);
            log("redes", `${this.name} respondeu ${e.status}: fila pausada por ${Math.round(ms / 1000)} s (${this.items.length + 1} na fila)`);
            if (item.signal?.aborted) item.reject(new ArchiveSkippedError(`${this.name}: cancelado`));
            else {
              // volta à frente (mesma `seq`), sem contar tentativa; o signal volta a ser observado
              this.enqueue(item);
            }
          } else item.reject(e);
        }
        this.nextAt = this.now() + this.intervalMs;
      }
    } finally {
      this.running = false;
    }
  }
}

const queues = new Map<ArchiveService, ServiceQueue>();
/** Fila global do serviço (uma só por processo, compartilhada pelo arquivamento em segundo plano e pelo rearquivamento). */
export function serviceQueue(service: ArchiveService): ServiceQueue {
  let q = queues.get(service);
  if (!q) queues.set(service, (q = new ServiceQueue({ name: service, intervalMs: archiveIntervalMs(service) })));
  return q;
}

/** Pede a cópia e devolve o endereço do snapshot, ou null se a resposta não o confirma. */
export async function saveToArchive(url: string, signal?: AbortSignal, fetchFn: typeof fetch = fetch, timeoutMs = 90_000): Promise<string | null> {
  const res = await fetchFn(`${ORIGIN}/save/${url}`, {
    redirect: "follow",
    headers: { "User-Agent": "debates.cc-social-worker/1.0" },
    signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]) : AbortSignal.timeout(timeoutMs),
  });
  void res.body?.cancel();
  if (!res.ok) throw httpError(res);
  return archiveLocation(res.headers.get("content-location"), res.url);
}

function abortableSleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted) return resolve();
    const t = setTimeout(done, ms);
    function done() {
      clearTimeout(t);
      signal?.removeEventListener("abort", done);
      resolve();
    }
    signal?.addEventListener("abort", done, { once: true });
  });
}

// ---------- archive.today (fallback automático) ----------

const TODAY_ORIGIN = "https://archive.ph";
const TODAY_SNAPSHOT = /^https:\/\/archive\.(?:ph|today|is|md|fo|li|vn)\/[A-Za-z0-9]{4,10}(?:\/.*)?$/;

/** Endereço do snapshot do archive.today: `Location`, `Refresh` ou a URL final. `/wip/…` (em andamento), `/submit/` e a home não valem. */
export function archiveTodayLocation(
  headers: { location?: string | null; refresh?: string | null },
  finalUrl: string | null | undefined,
): string | null {
  const raw: (string | null | undefined)[] = [headers.location, headers.refresh?.match(/url=\s*(\S+)/i)?.[1], finalUrl];
  for (const r of raw) {
    if (!r) continue;
    let href: string;
    try {
      href = new URL(r, TODAY_ORIGIN).href;
    } catch {
      continue;
    }
    const path = new URL(href).pathname;
    if (/^\/(?:wip|submit|search|newest|faq|about|contact|login|logout|blog|api|terms|privacy|cdn-cgi|static|images)(?:\/|$)/i.test(path)) continue;
    if (TODAY_SNAPSHOT.test(href)) return href;
  }
  return null;
}

/** Fallback para o archive.today quando o web.archive.org falha: ligado por padrão; `SOCIAL_ARCHIVE_TODAY=0` desliga. */
export function archiveTodayEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.SOCIAL_ARCHIVE_TODAY?.trim() !== "0";
}

export async function saveToArchiveToday(url: string, signal?: AbortSignal, fetchFn: typeof fetch = fetch, timeoutMs = 60_000): Promise<string | null> {
  const res = await fetchFn(`${TODAY_ORIGIN}/submit/`, {
    method: "POST",
    redirect: "follow",
    headers: { "User-Agent": "debates.cc-social-worker/1.0", "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ url }).toString(),
    signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]) : AbortSignal.timeout(timeoutMs),
  });
  void res.body?.cancel();
  if (!res.ok) throw httpError(res);
  return archiveTodayLocation({ location: res.headers.get("location"), refresh: res.headers.get("refresh") }, res.url);
}

export interface ArchiveDeps {
  save: (url: string, signal?: AbortSignal) => Promise<string | null>;
  /** fallback (archive.today) quando `save` falha; null = desligado */
  saveToday?: ((url: string, signal?: AbortSignal) => Promise<string | null>) | null;
  setArchiveUrl: (id: number, url: string) => Promise<void>;
  retryDelayMs: number;
}

const queued = <T>(service: ArchiveService, fn: () => Promise<T>, signal?: AbortSignal, priority = 0) =>
  serviceQueue(service).run(fn, { signal, priority });

const realDeps = (posts: PostLifecycle): ArchiveDeps => ({
  save: (u, s) => queued("web.archive.org", () => saveToArchive(u, s), s),
  saveToday: archiveTodayEnabled() ? (u, s) => queued("archive.today", () => saveToArchiveToday(u, s), s) : null,
  setArchiveUrl: (id, url) => posts.setArchiveUrl(id, url),
  retryDelayMs: 60_000,
});

/**
 * Uma tentativa e, se falhar, mais uma depois de `retryDelayMs`. Em cada tentativa, se o web.archive.org não confirma, tenta o
 * archive.today. Só grava com um snapshot real. true = gravou.
 */
export async function archiveWithRetry(post: { id: number; url: string }, signal?: AbortSignal, deps: ArchiveDeps = realDeps(createPgPostLifecycle())): Promise<boolean> {
  for (let attempt = 1; attempt <= 2; attempt++) {
    if (signal?.aborted) return false;
    try {
      const url = await deps.save(post.url, signal);
      if (url) {
        await deps.setArchiveUrl(post.id, url);
        return true;
      }
      log("redes", `arquivo (web.archive.org) respondeu sem endereço de cópia para ${post.url} (tentativa ${attempt}/2)`);
    } catch (e) {
      if (e instanceof ArchiveSkippedError) return false;
      log("redes", `arquivo (web.archive.org) não confirmou para ${post.url} (tentativa ${attempt}/2): ${errMsg(e)}`);
    }
    if (deps.saveToday && !signal?.aborted) {
      try {
        const url = await deps.saveToday(post.url, signal);
        if (url) {
          await deps.setArchiveUrl(post.id, url);
          return true;
        }
        log("redes", `arquivo (archive.today) respondeu sem endereço de cópia para ${post.url} (tentativa ${attempt}/2)`);
      } catch (e) {
        if (e instanceof ArchiveSkippedError) return false;
        log("redes", `arquivo (archive.today) não confirmou para ${post.url} (tentativa ${attempt}/2): ${errMsg(e)}`);
      }
    }
    if (attempt === 1) await abortableSleep(deps.retryDelayMs, signal);
  }
  return false;
}

// ---------- rearquivamento periódico ----------

export const REARCHIVE_WINDOW_DAYS = 14;
export const REARCHIVE_MAX_ATTEMPTS = 5;
export const REARCHIVE_TIMEOUT_MS = 60_000;
const BACKOFF_MS = [15 * 60_000, 60 * 60_000, 6 * 60 * 60_000];

/** Espera depois de `failures` tentativas falhas: 15 min, 1 h e 6 h daí em diante. */
export function rearchiveBackoffMs(failures: number): number {
  return BACKOFF_MS[Math.min(Math.max(failures, 1), BACKOFF_MS.length) - 1]!;
}

export interface RearchiveCandidate {
  id: number;
  url: string;
  published?: boolean;
  created_at?: Date | string;
}
export interface RearchiveState {
  failures: number;
  nextAt: number;
}

/** Quem tenta agora: já venceu o backoff e não passou de 5 tentativas; ocorrência em checagem publicada primeiro, depois o mais novo. */
export function selectRearchive<T extends RearchiveCandidate>(
  candidates: T[],
  state: ReadonlyMap<number, RearchiveState>,
  now: number,
  limit: number,
  skip: (id: number) => boolean = () => false,
): T[] {
  const ts = (c: T) => (c.created_at ? new Date(c.created_at).getTime() : 0);
  return candidates
    .filter((c) => {
      if (skip(c.id)) return false;
      const st = state.get(c.id);
      return !st || (st.failures < REARCHIVE_MAX_ATTEMPTS && st.nextAt <= now);
    })
    .sort((a, b) => Number(!!b.published) - Number(!!a.published) || ts(b) - ts(a) || a.id - b.id)
    .slice(0, Math.max(0, limit));
}

/** Registra uma falha e calcula a próxima tentativa. */
export function recordRearchiveFailure(state: Map<number, RearchiveState>, id: number, now: number): RearchiveState {
  const failures = (state.get(id)?.failures ?? 0) + 1;
  const next = { failures, nextAt: now + rearchiveBackoffMs(failures) };
  state.set(id, next);
  return next;
}

const rearchiveState = new Map<number, RearchiveState>();

export interface RearchiveDeps {
  list: (windowDays: number, limit: number) => Promise<RearchiveCandidate[]>;
  save: (url: string, signal?: AbortSignal, priority?: number) => Promise<string | null>;
  saveToday: ((url: string, signal?: AbortSignal, priority?: number) => Promise<string | null>) | null;
  setArchiveUrl: (id: number, url: string) => Promise<void>;
  now: () => number;
  state: Map<number, RearchiveState>;
}

export function defaultRearchiveDeps(posts: PostLifecycle = createPgPostLifecycle()): RearchiveDeps {
  return {
    list: (windowDays, limit) => posts.listUnarchived(windowDays, limit),
    save: (u, s, p) => queued("web.archive.org", () => saveToArchive(u, s, fetch, REARCHIVE_TIMEOUT_MS), s, p),
    saveToday: archiveTodayEnabled() ? (u, s, p) => queued("archive.today", () => saveToArchiveToday(u, s, fetch, REARCHIVE_TIMEOUT_MS), s, p) : null,
    setArchiveUrl: (id, url) => posts.setArchiveUrl(id, url),
    now: Date.now,
    state: rearchiveState,
  };
}

/** Uma volta: um post por vez, uma tentativa (web.archive.org e, se não confirmar e não estiver desligado, archive.today). Devolve quantos gravou. */
export async function runRearchiveOnce(signal?: AbortSignal, deps: RearchiveDeps = defaultRearchiveDeps(), batch = 10): Promise<number> {
  const all = await deps.list(REARCHIVE_WINDOW_DAYS, 200);
  const chosen = selectRearchive(all, deps.state, deps.now(), batch, (id) => pending.has(id));
  let saved = 0;
  for (const post of chosen) {
    if (signal?.aborted) break;
    let found: string | null = null;
    let skipped = false;
    const priority = post.published ? 1 : 0;
    for (const [name, fn] of [["web.archive.org", deps.save], ["archive.today", deps.saveToday]] as const) {
      if (!fn || found || signal?.aborted) continue;
      try {
        found = await fn(post.url, signal, priority);
        if (!found) log("redes", `rearquivar ${name}: sem endereço de cópia para ${post.url}`);
      } catch (e) {
        if (signal?.aborted) break;
        if (e instanceof ArchiveSkippedError) {
          skipped = true;
          break;
        }
        log("redes", `rearquivar ${name}: falhou para ${post.url}: ${errMsg(e)}`);
      }
    }
    if (found) {
      await deps.setArchiveUrl(post.id, found);
      deps.state.delete(post.id);
      saved++;
    } else if (!signal?.aborted && !skipped) {
      const st = recordRearchiveFailure(deps.state, post.id, deps.now());
      log("redes", `rearquivar post ${post.id}: tentativa ${st.failures}/${REARCHIVE_MAX_ATTEMPTS}${st.failures >= REARCHIVE_MAX_ATTEMPTS ? ", desisto neste processo" : ""}`);
    }
  }
  return saved;
}

const pending = new Map<number, Promise<unknown>>();
const stopAll = new AbortController();

/** Dispara o arquivamento sem esperar. Um post não é arquivado duas vezes ao mesmo tempo. */
export function archiveInBackground(post: { id: number; url: string }, signal?: AbortSignal, posts: PostLifecycle = createPgPostLifecycle()): void {
  if (pending.has(post.id)) return;
  const p = archiveWithRetry(post, signal ? AbortSignal.any([signal, stopAll.signal]) : stopAll.signal, realDeps(posts)).finally(() => pending.delete(post.id));
  pending.set(post.id, p);
}

/** Espera os arquivamentos em andamento por até `maxMs` e cancela o que sobrar (o `--once` não pode ficar preso neles). */
export async function drainArchives(maxMs: number): Promise<void> {
  if (!pending.size) return;
  let timer: NodeJS.Timeout | undefined;
  await Promise.race([Promise.allSettled([...pending.values()]), new Promise((r) => (timer = setTimeout(r, maxMs)))]);
  clearTimeout(timer);
  stopAll.abort();
  await Promise.allSettled([...pending.values()]);
}
