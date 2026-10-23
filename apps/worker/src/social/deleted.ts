// Verificação de apagamento (docs/redes.md, 1.4): posts de checagens publicadas cuja URL original deixou de existir.
// Regras: SSRF (cada salto é validado, no máximo 3 redirecionamentos), YouTube pelo oEmbed e duas confirmações com 10 min de intervalo.
import pLimit from "p-limit";
import { errMsg, log } from "../log.ts";
import { createPgPostLifecycle, type PostLifecycle } from "./postLifecycle.ts";
import { USER_AGENT } from "./collectors/fetch.ts";
import { assertPublicUrl, type LookupFn } from "./ssrf.ts";

export const GONE_STATUSES: readonly number[] = [404, 410];
export const isGone = (status: number): boolean => GONE_STATUSES.includes(status);
/** O oEmbed do YouTube responde 404 (vídeo removido) ou 401 (privado). */
export const isYoutubeGone = (status: number): boolean => status === 404 || status === 401;

export const MAX_REDIRECTS = 3;
/** Duas leituras "apagado" separadas por pelo menos isto contam como apagado. */
export const CONFIRM_GAP_MS = 10 * 60_000;

export interface GoneOptions {
  platform?: string;
  fetchFn?: typeof fetch;
  lookup?: LookupFn;
}

/** Status final de um GET que segue no máximo `MAX_REDIRECTS` redirecionamentos, validando cada destino contra SSRF. */
async function finalStatus(url: string, o: GoneOptions): Promise<number> {
  const fetchFn = o.fetchFn ?? fetch;
  let cur = url;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    await assertPublicUrl(cur, o.lookup);
    const res = await fetchFn(cur, { redirect: "manual", headers: { "User-Agent": USER_AGENT }, signal: AbortSignal.timeout(20_000) });
    void res.body?.cancel();
    if (res.status >= 300 && res.status < 400) {
      const loc = res.headers.get("location");
      if (!loc) return res.status;
      cur = new URL(loc, cur).href;
      continue;
    }
    return res.status;
  }
  throw new Error(`mais de ${MAX_REDIRECTS} redirecionamentos`);
}

/** Uma leitura: a URL parece apagada agora? Erro de rede, de DNS ou endereço não público lançam (não contam como apagado). */
export async function urlIsGone(url: string, o: GoneOptions = {}): Promise<boolean> {
  await assertPublicUrl(url, o.lookup);
  if (o.platform === "youtube") {
    const status = await finalStatus(`https://www.youtube.com/oembed?url=${encodeURIComponent(url)}&format=json`, o);
    return isYoutubeGone(status);
  }
  return isGone(await finalStatus(url, o));
}

/** Guarda a primeira leitura "apagado" de cada post; só a segunda, 10 min depois ou mais, confirma. */
export class GoneTracker {
  private firstSeen = new Map<number, number>();

  constructor(private gapMs = CONFIRM_GAP_MS) {}

  /** `gone` = o que esta leitura viu. true = apagado confirmado. */
  observe(id: number, gone: boolean, now = Date.now()): boolean {
    if (!gone) {
      this.firstSeen.delete(id);
      return false;
    }
    const first = this.firstSeen.get(id);
    if (first === undefined) {
      this.firstSeen.set(id, now);
      return false;
    }
    return now - first >= this.gapMs;
  }

  forget(id: number): void {
    this.firstSeen.delete(id);
  }
}

const tracker = new GoneTracker();

/** Marca `deleted_at` nos posts publicados que sumiram (confirmado em duas leituras). Erro de rede não marca nada. Devolve quantos marcou. */
export async function verifyPublishedPosts(o: GoneOptions & { tracker?: GoneTracker; now?: () => number; posts?: PostLifecycle } = {}): Promise<number> {
  const t = o.tracker ?? tracker;
  const lifecycle = o.posts ?? createPgPostLifecycle();
  const posts = await lifecycle.listPublished();
  const limit = pLimit(3);
  let marked = 0;
  await Promise.all(
    posts.map((p) =>
      limit(async () => {
        try {
          const gone = await urlIsGone(p.url, { platform: p.platform, fetchFn: o.fetchFn, lookup: o.lookup });
          if (t.observe(p.id, gone, o.now?.())) {
            await lifecycle.markDeleted(p.id);
            t.forget(p.id);
            marked++;
            log("redes", `post ${p.id} apagado pelo autor (${p.url})`);
          } else if (gone) {
            log("redes", `post ${p.id} parece apagado (${p.url}); confirmo na próxima verificação`);
          }
        } catch (e) {
          log("redes", `post ${p.id}: não consegui verificar ${p.url}: ${errMsg(e)}`);
        }
      }),
    ),
  );
  return marked;
}
