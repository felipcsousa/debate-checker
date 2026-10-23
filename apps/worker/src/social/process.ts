// Processamento de um post, um passo por vez, guiado por `social_posts.status` (docs/redes.md, 1.3):
// new → (fetching → transcribing →) extracting → done. `fetching` e `transcribing` são um passo só (a mídia); o segundo só mostra
// à redação que o áudio já foi baixado. Falha: tenta de novo até MAX_ATTEMPTS e vai para `error` com a mensagem.
import { existsSync } from "node:fs";
import { rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { PostMedia, PostMetrics, PostStatus } from "@debate/shared";
import { errMsg, log } from "../log.ts";
import { extractPostClaims } from "./extract.ts";
import { createClaimMemory, type ClaimMemory } from "./memory.ts";
import { createPgPostLifecycle, type PostLifecycle } from "./postLifecycle.ts";
import { createPgPostStore, type PostPatch, type PostStore } from "./postStore.ts";
import { transcribeFile } from "./assemblyai.ts";
import { contentHash } from "./text.ts";
import { archiveInBackground } from "./archive.ts";
import { mediaSourceUrl, ytdlpAudio, ytdlpInfo, type AudioResult, type YtInfo } from "./ytdlp.ts";
import type { ExtractedClaim, PostRow } from "./types.ts";

export const MAX_ATTEMPTS = 3;
/** Texto menor que isto, sem transcrição, não tem o que checar. */
export const MIN_TEXT_CHARS = 20;

/** Erro que não adianta tentar de novo (configuração, link sem conteúdo): o post vai direto para `error`. */
export class FatalStepError extends Error {}

// ---------- decisões puras ----------

export type PostStep = "prepare" | "media" | "extract";

export function stepFor(status: PostStatus): PostStep | null {
  switch (status) {
    case "new": return "prepare";
    case "fetching":
    case "transcribing": return "media";
    case "extracting": return "extract";
    default: return null;
  }
}

export const hasPlayableMedia = (media: PostMedia[]): boolean => media.some((m) => m.type === "video" || m.type === "audio");

/** Depois de preparar: com vídeo ou áudio ainda sem transcrição, baixa o áudio; senão vai direto à extração. */
export function statusAfterPrepare(post: Pick<PostRow, "transcript" | "media">, hasTranscriptionKey: boolean): "fetching" | "extracting" {
  return !post.transcript && hasPlayableMedia(post.media) && hasTranscriptionKey ? "fetching" : "extracting";
}

// ---------- transmissão ao vivo: espera sem contar tentativa ----------

/** Intervalo entre as consultas a uma transmissão que ainda não acabou. */
export const LIVE_RETRY_MS = 10 * 60_000;
/** Depois disto esperando (por processo), desiste da transcrição e segue só com o texto. */
export const LIVE_MAX_WAIT_MS = 12 * 60 * 60_000;

export interface LiveWait {
  since: number;
  nextAt: number;
}

export type LiveWaitStep = { give_up: true } | { give_up: false; wait: LiveWait };

/** Próximo passo para um post com transmissão em andamento: nova espera (sem tentativa) ou, passado o prazo, só o texto. */
export function nextLiveWait(prev: LiveWait | undefined, now: number): LiveWaitStep {
  const since = prev?.since ?? now;
  if (now - since >= LIVE_MAX_WAIT_MS) return { give_up: true };
  return { give_up: false, wait: { since, nextAt: now + LIVE_RETRY_MS } };
}

/** Ids que ainda estão esperando o fim da transmissão: ficam fora da fila até `nextAt`. */
export function liveWaitingIds(now: number, waits: ReadonlyMap<number, LiveWait>): number[] {
  return [...waits].filter(([, w]) => w.nextAt > now).map(([id]) => id);
}

export interface FailureOutcome {
  attempts: number;
  status: "retry" | "error";
}

export function failureOutcome(attempts: number, fatal: boolean, max = MAX_ATTEMPTS): FailureOutcome {
  const n = attempts + 1;
  return { attempts: n, status: fatal || n >= max ? "error" : "retry" };
}

/** Post sem texto utilizável: `ignored` se nunca teve vídeo; `error` se tinha mídia que não se conseguiu transcrever. */
export function emptyContentOutcome(post: Pick<PostRow, "text" | "transcript" | "media">): "ok" | "ignored" | "error" {
  const len = (post.text.trim() + (post.transcript?.trim() ?? "")).length;
  if (len >= MIN_TEXT_CHARS) return "ok";
  return hasPlayableMedia(post.media) && len === 0 ? "error" : "ignored";
}

/** Mensagem clara quando falta configuração de IA; null se está tudo definido. `retry`: o que a redação faz depois de definir. */
export function llmConfigError(
  env: NodeJS.ProcessEnv = process.env,
  needs: string[] = ["OPENROUTER_API_KEY", "MODEL_FAST"],
  retry = 'devolva o post a "new" para reprocessar',
): string | null {
  const missing = needs.filter((k) => !env[k]);
  return missing.length ? `Faltam variáveis de IA no worker de redes: ${missing.join(", ")}. Defina-as e ${retry}.` : null;
}

/** Texto, data, métricas e mídia do post depois de completar com o que o yt-dlp achou. Os dados da redação vencem. */
export function mergeEnrichment(post: Pick<PostRow, "text" | "posted_at" | "metrics" | "media" | "url">, info: YtInfo): { text: string; posted_at: string | null; metrics: PostMetrics; media: PostMedia[] } {
  const media = post.media.length || !info.hasVideo ? post.media : [{ type: "video" as const, url: post.url, ...(info.thumbnail ? { thumb: info.thumbnail } : {}) }];
  return {
    text: post.text.trim() ? post.text : info.text,
    posted_at: post.posted_at ? post.posted_at.toISOString() : info.postedAt,
    metrics: { ...info.metrics, ...post.metrics },
    media,
  };
}

// ---------- dependências (injetáveis) ----------

export interface PostQueueDeps {
  posts: PostStore;
  memory: ClaimMemory;
  ytdlpInfo: (url: string, o?: { signal?: AbortSignal }) => Promise<YtInfo>;
  ytdlpAudio: (url: string, dir: string, name: string, o?: { signal?: AbortSignal; info?: () => Promise<YtInfo> }) => Promise<AudioResult>;
  transcribeFile: (file: string, apiKey: string, o?: { signal?: AbortSignal; durationS?: number | null }) => Promise<string>;
  extract: (input: Parameters<typeof extractPostClaims>[0], signal?: AbortSignal) => Promise<ExtractedClaim[]>;
  requestArchive: (post: { id: number; url: string }, signal?: AbortSignal) => void;
  /** pasta temporária do áudio; cada post usa uma subpasta própria */
  audioDir: string;
  /** chaves de serviço (ASSEMBLYAI_API_KEY, OPENROUTER_API_KEY, MODEL_FAST) */
  env: NodeJS.ProcessEnv;
  /** relógio da espera por transmissões */
  now: () => number;
}

export const DEFAULT_AUDIO_DIR = path.join(os.tmpdir(), "debates-social-audio");

/** As dependências de produção: Postgres, yt-dlp, AssemblyAI e o modelo de extração. */
export function defaultQueueDeps(lifecycle: PostLifecycle = createPgPostLifecycle()): PostQueueDeps {
  return {
    posts: createPgPostStore(),
    memory: createClaimMemory(),
    ytdlpInfo,
    ytdlpAudio,
    transcribeFile,
    extract: (input, signal) => extractPostClaims(input, undefined, signal),
    requestArchive: (post, signal) => archiveInBackground(post, signal, lifecycle),
    audioDir: DEFAULT_AUDIO_DIR,
    env: process.env,
    now: Date.now,
  };
}

/** Apaga os temporários de áudio (na partida, e a subpasta de um post no fim do passo de mídia). */
export async function cleanAudio(dir: string): Promise<void> {
  await rm(dir, { recursive: true, force: true }).catch(() => undefined);
}

/** Passos por post numa mesma chamada (um post que não sai do lugar não pode prender o laço). */
const MAX_STEPS_PER_CALL = 6;

const SKIP_WHY = { too_long: "passa do limite de duração", unknown_duration: "sem duração conhecida", too_big: "arquivo grande demais" } as const;

interface Ctx {
  signal?: AbortSignal;
  /** o post como está no banco agora: o passo de mídia o leva a `transcribing` no meio (a falha é gravada a partir daí) */
  post: PostRow;
}

export interface PostQueue {
  /** Executa o passo do status atual. Falha: conta a tentativa, guarda a mensagem e, esgotadas, vai para `error`. */
  processPost(post: PostRow, signal?: AbortSignal): Promise<void>;
  /**
   * Esvazia a fila com um pool contínuo: cada vaga livre pega o próximo post, então um post lento (yt-dlp, transcrição) não segura
   * os outros. Devolve quantos passos rodou. Com `signal` abortado, para de pegar posts e espera os em andamento (que também são
   * cancelados pelo mesmo sinal). Uma chamada por vez: o laço de index.ts só chama a próxima quando esta termina.
   */
  runOnce(concurrency: number, signal?: AbortSignal): Promise<number>;
  /** Posts à espera do fim de uma transmissão, fora da fila por enquanto. */
  waitingIds(): number[];
}

/** A fila de posts. É dona da espera por transmissões (em memória: depois de um reinício, a primeira consulta é na hora). */
export function createPostQueue(d: PostQueueDeps): PostQueue {
  const { posts } = d;
  const liveWaits = new Map<number, LiveWait>();
  const waitingIds = () => liveWaitingIds(d.now(), liveWaits);
  const postAudioDir = (id: number) => path.join(d.audioDir, `post-${id}`);

  async function prepare(ctx: Ctx): Promise<void> {
    const { signal, post } = ctx;
    const patch: PostPatch = {};
    // a cópia arquivada só é gravada depois que o Save Page Now confirma (archive.ts)
    if (!post.archive_url) d.requestArchive(post, signal);
    let cur = { text: post.text, transcript: post.transcript, media: post.media };
    let info: YtInfo | undefined;
    if (post.source === "editor" && !post.transcript) {
      try {
        info = await d.ytdlpInfo(post.url, { signal });
        const merged = mergeEnrichment(post, info);
        Object.assign(patch, { text: merged.text, posted_at: merged.posted_at, metrics: merged.metrics, media: merged.media });
        cur = { ...cur, text: merged.text, media: merged.media };
      } catch (e) {
        if (signal?.aborted) throw e;
        if (!post.text.trim()) throw new FatalStepError(`Não foi possível obter o conteúdo do link (${errMsg(e)}). Reenvie o link colando o texto do post.`);
        log("redes", `post ${post.id}: yt-dlp não completou o link (${errMsg(e)}); segue com o texto enviado`);
      }
    }
    const next = statusAfterPrepare(cur, !!d.env.ASSEMBLYAI_API_KEY);
    if (next === "extracting" && hasPlayableMedia(cur.media) && !cur.transcript && !d.env.ASSEMBLYAI_API_KEY) {
      log("redes", `post ${post.id}: sem ASSEMBLYAI_API_KEY; segue só com o texto`);
    }
    const hash = contentHash(cur.text, cur.transcript);
    if (!(await posts.patch(post.id, post.status, { ...patch, content_hash: hash, status: next, attempts: 0, error: null }))) return;
    if (next !== "fetching") return;
    // segue direto para a mídia, com os metadados que acabou de ler (sem um segundo `--dump-json`)
    ctx.post = { ...post, ...cur, content_hash: hash, status: "fetching", attempts: 0, error: null };
    await media(ctx, info);
  }

  /** Esgotadas as tentativas de mídia, um post com texto segue só com ele; sem texto, o erro vale. */
  async function degradeToText(post: PostRow, e: unknown): Promise<boolean> {
    if (post.attempts + 1 < MAX_ATTEMPTS || !post.text.trim()) return false;
    log("redes", `post ${post.id}: mídia não processada (${errMsg(e)}); segue só com o texto`);
    await posts.patch(post.id, post.status, { status: "extracting", attempts: 0, error: null });
    return true;
  }

  /**
   * Baixa o áudio e transcreve num passo só (`fetching`, e `transcribing` durante a transcrição, para a redação ver). O temporário
   * vive só dentro do passo: a pasta do post é apagada no fim, com sucesso ou não. `known`: metadados já lidos de `post.url`.
   */
  async function media(ctx: Ctx, known?: YtInfo): Promise<void> {
    const { signal, post } = ctx;
    const key = d.env.ASSEMBLYAI_API_KEY;
    if (!key) {
      await posts.patch(post.id, post.status, { status: "extracting", attempts: 0, error: null });
      return;
    }
    const dir = postAudioDir(post.id);
    const url = mediaSourceUrl(post);
    try {
      const r = await d.ytdlpAudio(url, dir, "audio", { signal, ...(known && url === post.url ? { info: async () => known } : {}) });
      if (r.kind === "live") {
        // transmissão em andamento: não baixa agora e não conta tentativa; o post fica em `fetching` e volta numa volta seguinte
        const step = nextLiveWait(liveWaits.get(post.id), d.now());
        if (!step.give_up) {
          liveWaits.set(post.id, step.wait);
          log("redes", `post ${post.id}: transmissão ainda não terminou (${r.liveStatus}); tento de novo em ${Math.round(LIVE_RETRY_MS / 60_000)} min`);
          return;
        }
        log("redes", `post ${post.id}: transmissão não terminou em ${LIVE_MAX_WAIT_MS / 3_600_000} h; segue só com o texto`);
      }
      liveWaits.delete(post.id);
      let transcript: string | null = null;
      if (r.kind === "captions") {
        // legendas automáticas do YouTube no lugar do áudio: o texto corrido é a transcrição (a origem só vai para o log: `PostMedia` não tem campo para ela)
        log("redes", `post ${post.id}: transcrição das legendas automáticas do YouTube (youtube_auto_captions), ${r.transcript.split(/\s+/).length} palavras`);
        transcript = r.transcript;
      } else if (r.kind === "file") {
        if (!existsSync(r.file)) throw new Error("o yt-dlp informou um arquivo de áudio que não existe");
        if (!(await posts.patch(post.id, post.status, { status: "transcribing", error: null }))) return;
        ctx.post = { ...post, status: "transcribing", error: null };
        transcript = await d.transcribeFile(r.file, key, { signal, durationS: r.durationS });
      } else if (r.kind === "skip") {
        log("redes", `post ${post.id}: vídeo ${SKIP_WHY[r.reason]}; segue só com o texto`);
      }
      await posts.patch(post.id, ctx.post.status, {
        ...(transcript ? { transcript, content_hash: contentHash(post.text, transcript) } : {}),
        status: "extracting",
        attempts: 0,
        error: null,
      });
    } catch (e) {
      if (signal?.aborted) throw e;
      if (await degradeToText(ctx.post, e)) return;
      throw e;
    } finally {
      await cleanAudio(dir);
    }
  }

  async function extract({ signal, post }: Ctx): Promise<void> {
    const empty = emptyContentOutcome(post);
    if (empty === "ignored") {
      await posts.patch(post.id, post.status, { status: "ignored", attempts: 0, error: "Post sem texto verificável." });
      return;
    }
    if (empty === "error") throw new FatalStepError("O post tem vídeo, mas não há texto nem transcrição (defina ASSEMBLYAI_API_KEY para transcrever).");
    const cfg = llmConfigError(d.env);
    if (cfg) throw new FatalStepError(cfg);
    const claims = await d.extract({ who: await posts.personLabel(post.person_id), platform: post.platform, postedAt: post.posted_at?.toISOString() ?? null, text: post.text, transcript: post.transcript }, signal);
    // o post foi editado (ou devolvido a `new`) enquanto o modelo trabalhava: o resultado é do texto antigo
    if (!(await posts.isCurrent(post.id, post.status, post.content_hash))) {
      log("redes", `post ${post.id}: mudou durante a extração; resultado descartado (será reextraído)`);
      return;
    }
    let created = 0;
    let matched = 0;
    for (const c of claims) {
      const r = await d.memory.place(post, c);
      if (r === "created") created++;
      else if (r === "matched") matched++;
    }
    log("redes", `post ${post.id} (${post.platform}): ${claims.length} afirmação(ões); ${created} nova(s), ${matched} repetida(s)`);
    await posts.patch(post.id, post.status, { status: "done", attempts: 0, error: null });
  }

  const STEPS: Record<PostStep, (c: Ctx) => Promise<void>> = { prepare, media, extract };

  async function processPost(post: PostRow, signal?: AbortSignal): Promise<void> {
    const step = stepFor(post.status);
    if (!step) return;
    const ctx: Ctx = { signal, post };
    try {
      await STEPS[step](ctx);
    } catch (e) {
      const cur = ctx.post;
      const msg = errMsg(e);
      if (signal?.aborted) {
        // encerramento do worker: não é falha do post; ele continua no mesmo passo
        log("redes", `post ${post.id} (${cur.status}): interrompido pelo encerramento`);
        return;
      }
      const out = failureOutcome(cur.attempts, e instanceof FatalStepError);
      log("redes", `post ${post.id} (${cur.status}): ${msg} [${out.status === "error" ? "→ error" : `tentativa ${out.attempts}/${MAX_ATTEMPTS}`}]`);
      await posts
        .patch(post.id, cur.status, { attempts: out.attempts, error: msg.slice(0, 500), ...(out.status === "error" ? { status: "error" as const } : {}) })
        .catch((e2) => log("redes", `post ${post.id}: não consegui gravar a falha: ${errMsg(e2)}`));
    }
  }

  async function runOnce(concurrency: number, signal?: AbortSignal): Promise<number> {
    const stepsOf = new Map<number, number>();
    const running = new Map<number, Promise<void>>();
    let backlog: PostRow[] = [];
    let total = 0;
    const eligible = (p: PostRow) => !waitingIds().includes(p.id) && !running.has(p.id) && (stepsOf.get(p.id) ?? 0) < MAX_STEPS_PER_CALL;
    const start = (p: PostRow) => {
      stepsOf.set(p.id, (stepsOf.get(p.id) ?? 0) + 1);
      total++;
      const run = processPost(p, signal).finally(() => running.delete(p.id));
      running.set(p.id, run);
    };
    while (!signal?.aborted) {
      while (running.size < concurrency && !signal?.aborted) {
        backlog = backlog.filter(eligible);
        if (!backlog.length) backlog = (await posts.listWorkable(concurrency * 5, waitingIds())).filter(eligible);
        const next = backlog.shift();
        if (!next) break;
        start(next);
      }
      if (!running.size) break;
      await Promise.race(running.values());
    }
    await Promise.all(running.values());
    return total;
  }

  return { processPost, runOnce, waitingIds };
}
