// Cópia arquivada (Wayback Machine, Save Page Now). `archive_url` só é gravado depois de uma resposta OK com o endereço do
// snapshot; falha deixa NULL e a tentativa se repete no máximo uma vez. Se o web.archive.org falha, o archive.today é tentado
// em seguida (automático; `SOCIAL_ARCHIVE_TODAY=0` desliga).
import { errMsg, log } from "../log.ts";
import * as store from "./store.ts";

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

/** Pede a cópia e devolve o endereço do snapshot, ou null se a resposta não o confirma. */
export async function saveToArchive(url: string, signal?: AbortSignal, fetchFn: typeof fetch = fetch, timeoutMs = 90_000): Promise<string | null> {
  const res = await fetchFn(`${ORIGIN}/save/${url}`, {
    redirect: "follow",
    headers: { "User-Agent": "debates.cc-social-worker/1.0" },
    signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]) : AbortSignal.timeout(timeoutMs),
  });
  void res.body?.cancel();
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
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
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return archiveTodayLocation({ location: res.headers.get("location"), refresh: res.headers.get("refresh") }, res.url);
}

export interface ArchiveDeps {
  save: (url: string, signal?: AbortSignal) => Promise<string | null>;
  /** fallback (archive.today) quando `save` falha; null = desligado */
  saveToday?: ((url: string, signal?: AbortSignal) => Promise<string | null>) | null;
  setArchiveUrl: (id: number, url: string) => Promise<void>;
  retryDelayMs: number;
}

const realDeps = (): ArchiveDeps => ({
  save: (u, s) => saveToArchive(u, s),
  saveToday: archiveTodayEnabled() ? (u, s) => saveToArchiveToday(u, s) : null,
  setArchiveUrl: store.setArchiveUrl,
  retryDelayMs: 60_000,
});

/**
 * Uma tentativa e, se falhar, mais uma depois de `retryDelayMs`. Em cada tentativa, se o web.archive.org não confirma, tenta o
 * archive.today. Só grava com um snapshot real. true = gravou.
 */
export async function archiveWithRetry(post: { id: number; url: string }, signal?: AbortSignal, deps: ArchiveDeps = realDeps()): Promise<boolean> {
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
  save: (url: string, signal?: AbortSignal) => Promise<string | null>;
  saveToday: ((url: string, signal?: AbortSignal) => Promise<string | null>) | null;
  setArchiveUrl: (id: number, url: string) => Promise<void>;
  now: () => number;
  state: Map<number, RearchiveState>;
}

export function defaultRearchiveDeps(): RearchiveDeps {
  return {
    list: store.listUnarchivedPosts,
    save: (u, s) => saveToArchive(u, s, fetch, REARCHIVE_TIMEOUT_MS),
    saveToday: archiveTodayEnabled() ? (u, s) => saveToArchiveToday(u, s, fetch, REARCHIVE_TIMEOUT_MS) : null,
    setArchiveUrl: store.setArchiveUrl,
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
    for (const [name, fn] of [["web.archive.org", deps.save], ["archive.today", deps.saveToday]] as const) {
      if (!fn || found || signal?.aborted) continue;
      try {
        found = await fn(post.url, signal);
        if (!found) log("redes", `rearquivar ${name}: sem endereço de cópia para ${post.url}`);
      } catch (e) {
        if (signal?.aborted) break;
        log("redes", `rearquivar ${name}: falhou para ${post.url}: ${errMsg(e)}`);
      }
    }
    if (found) {
      await deps.setArchiveUrl(post.id, found);
      deps.state.delete(post.id);
      saved++;
    } else if (!signal?.aborted) {
      const st = recordRearchiveFailure(deps.state, post.id, deps.now());
      log("redes", `rearquivar post ${post.id}: tentativa ${st.failures}/${REARCHIVE_MAX_ATTEMPTS}${st.failures >= REARCHIVE_MAX_ATTEMPTS ? ", desisto neste processo" : ""}`);
    }
  }
  return saved;
}

const pending = new Map<number, Promise<unknown>>();
const stopAll = new AbortController();

/** Dispara o arquivamento sem esperar. Um post não é arquivado duas vezes ao mesmo tempo. */
export function archiveInBackground(post: { id: number; url: string }, signal?: AbortSignal): void {
  if (pending.has(post.id)) return;
  const p = archiveWithRetry(post, signal ? AbortSignal.any([signal, stopAll.signal]) : stopAll.signal).finally(() => pending.delete(post.id));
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
