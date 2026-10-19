// Cópia arquivada (Wayback Machine, Save Page Now). `archive_url` só é gravado depois de uma resposta OK com o endereço do
// snapshot; falha deixa NULL e a tentativa se repete no máximo uma vez.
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
export async function saveToArchive(url: string, signal?: AbortSignal, fetchFn: typeof fetch = fetch): Promise<string | null> {
  const res = await fetchFn(`${ORIGIN}/save/${url}`, {
    redirect: "follow",
    headers: { "User-Agent": "debates.cc-social-worker/1.0" },
    signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(90_000)]) : AbortSignal.timeout(90_000),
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

export interface ArchiveDeps {
  save: (url: string, signal?: AbortSignal) => Promise<string | null>;
  setArchiveUrl: (id: number, url: string) => Promise<void>;
  retryDelayMs: number;
}

const realDeps: ArchiveDeps = { save: (u, s) => saveToArchive(u, s), setArchiveUrl: store.setArchiveUrl, retryDelayMs: 60_000 };

/** Uma tentativa e, se falhar, mais uma depois de `retryDelayMs`. true = gravou. */
export async function archiveWithRetry(post: { id: number; url: string }, signal?: AbortSignal, deps: ArchiveDeps = realDeps): Promise<boolean> {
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
    if (attempt === 1) await abortableSleep(deps.retryDelayMs, signal);
  }
  return false;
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
