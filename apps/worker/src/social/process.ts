// Processamento de um post, um passo por vez, guiado por `social_posts.status` (docs/redes.md, 1.3):
// new → (fetching → transcribing →) extracting → done. Falha: tenta de novo até MAX_ATTEMPTS e vai para `error` com a mensagem.
import { existsSync } from "node:fs";
import { readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { Harm, PostMedia, PostMetrics, PostStatus } from "@debate/shared";
import { errMsg, log } from "../log.ts";
import { extractPostClaims } from "./extract.ts";
import { decideMatch, type MatchDecision, type PoolItem } from "./match.ts";
import * as store from "./store.ts";
import { transcribeFile } from "./assemblyai.ts";
import { contentHash } from "./text.ts";
import { archiveInBackground } from "./archive.ts";
import { Mutex } from "./mutex.ts";
import { isPartialFile, mediaSourceUrl, ytdlpAudio, ytdlpInfo, type AudioResult, type YtInfo } from "./ytdlp.ts";
import type { ExtractedClaim, PostRow } from "./types.ts";

export const MAX_ATTEMPTS = 3;
/** Texto menor que isto, sem transcrição, não tem o que checar. */
export const MIN_TEXT_CHARS = 20;

/** Erro que não adianta tentar de novo (configuração, link sem conteúdo): o post vai direto para `error`. */
export class FatalStepError extends Error {}

// ---------- decisões puras ----------

export type PostStep = "prepare" | "download" | "transcribe" | "extract";

export function stepFor(status: PostStatus): PostStep | null {
  switch (status) {
    case "new": return "prepare";
    case "fetching": return "download";
    case "transcribing": return "transcribe";
    case "extracting": return "extract";
    default: return null;
  }
}

export const hasPlayableMedia = (media: PostMedia[]): boolean => media.some((m) => m.type === "video" || m.type === "audio");

/** Depois de preparar: com vídeo ou áudio ainda sem transcrição, baixa o áudio; senão vai direto à extração. */
export function statusAfterPrepare(post: Pick<PostRow, "transcript" | "media">, hasTranscriptionKey: boolean): "fetching" | "extracting" {
  return !post.transcript && hasPlayableMedia(post.media) && hasTranscriptionKey ? "fetching" : "extracting";
}

/** Depois de baixar: sem arquivo (vídeo longo demais, ao vivo) o post segue só com o texto. */
export const statusAfterDownload = (file: string | null): "transcribing" | "extracting" => (file ? "transcribing" : "extracting");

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

/** Posts à espera do fim de uma transmissão (em memória: depois de um reinício, a primeira consulta é na hora). */
const liveWaits = new Map<number, LiveWait>();

/** Ids que ainda estão esperando o fim da transmissão: ficam fora da fila até `nextAt`. */
export function liveWaitingIds(now = Date.now(), waits: ReadonlyMap<number, LiveWait> = liveWaits): number[] {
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

/** Mensagem clara quando falta configuração de IA; null se está tudo definido. */
export function llmConfigError(env: NodeJS.ProcessEnv = process.env, needs: string[] = ["OPENROUTER_API_KEY", "MODEL_FAST"]): string | null {
  const missing = needs.filter((k) => !env[k]);
  return missing.length ? `Faltam variáveis de IA no worker de redes: ${missing.join(", ")}. Defina-as e devolva o post a "new" para reprocessar.` : null;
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

export interface ProcessDeps {
  ytdlpInfo: (url: string, o?: { signal?: AbortSignal }) => Promise<YtInfo>;
  ytdlpAudio: (url: string, dir: string, name: string, o?: { signal?: AbortSignal }) => Promise<AudioResult>;
  transcribeFile: (file: string, apiKey: string, o?: { signal?: AbortSignal; durationS?: number | null }) => Promise<string>;
  extract: (input: Parameters<typeof extractPostClaims>[0], signal?: AbortSignal) => Promise<ExtractedClaim[]>;
  decide: (claim: string, pool: readonly PoolItem[]) => Promise<MatchDecision>;
  requestArchive: (post: { id: number; url: string }, signal?: AbortSignal) => void;
  /** pasta temporária do áudio; cada post usa uma subpasta própria */
  audioDir: string;
}

export const defaultDeps: ProcessDeps = {
  ytdlpInfo,
  ytdlpAudio,
  transcribeFile,
  extract: (input, signal) => extractPostClaims(input, undefined, signal),
  decide: (claim, pool) => decideMatch(claim, pool),
  requestArchive: archiveInBackground,
  audioDir: path.join(os.tmpdir(), "debates-social-audio"),
};

/** Apaga os temporários de áudio (na partida, e a subpasta de um post quando ele termina). */
export async function cleanAudio(dir: string): Promise<void> {
  await rm(dir, { recursive: true, force: true }).catch(() => undefined);
}

const postAudioDir = (d: ProcessDeps, id: number) => path.join(d.audioDir, `post-${id}`);

// ---------- passos ----------

interface Ctx {
  d: ProcessDeps;
  signal?: AbortSignal;
}

async function prepare(post: PostRow, { d, signal }: Ctx): Promise<void> {
  const patch: store.PostPatch = {};
  // a cópia arquivada só é gravada depois que o Save Page Now confirma (archive.ts)
  if (!post.archive_url) d.requestArchive(post, signal);
  let cur = { text: post.text, transcript: post.transcript, media: post.media };
  if (post.source === "editor" && !post.transcript) {
    try {
      const info = await d.ytdlpInfo(post.url, { signal });
      const merged = mergeEnrichment(post, info);
      Object.assign(patch, { text: merged.text, posted_at: merged.posted_at, metrics: merged.metrics, media: merged.media });
      cur = { ...cur, text: merged.text, media: merged.media };
    } catch (e) {
      if (signal?.aborted) throw e;
      if (!post.text.trim()) throw new FatalStepError(`Não foi possível obter o conteúdo do link (${errMsg(e)}). Reenvie o link colando o texto do post.`);
      log("redes", `post ${post.id}: yt-dlp não completou o link (${errMsg(e)}); segue com o texto enviado`);
    }
  }
  const next = statusAfterPrepare(cur, !!process.env.ASSEMBLYAI_API_KEY);
  if (next === "extracting" && hasPlayableMedia(cur.media) && !cur.transcript && !process.env.ASSEMBLYAI_API_KEY) {
    log("redes", `post ${post.id}: sem ASSEMBLYAI_API_KEY; segue só com o texto`);
  }
  await store.patchPost(post.id, post.status, { ...patch, content_hash: contentHash(cur.text, cur.transcript), status: next, attempts: 0, error: null });
}

/** O arquivo de áudio do post (ignora parciais do yt-dlp). */
async function findAudio(dir: string): Promise<string | null> {
  try {
    const f = (await readdir(dir)).find((n) => n.startsWith("audio.") && !isPartialFile(n));
    return f ? path.join(dir, f) : null;
  } catch {
    return null;
  }
}

const META_FILE = "meta.json";
/** Estimativa da duração pelo tamanho quando o `meta.json` se perdeu: áudio de ~96 kbps (12 KB/s). */
const FALLBACK_BYTES_PER_S = 12_000;

/** Duração do áudio baixado: do `meta.json` gravado no download, ou estimada pelo tamanho do arquivo. */
async function audioDurationS(dir: string, file: string): Promise<number | null> {
  try {
    const d = (JSON.parse(await readFile(path.join(dir, META_FILE), "utf8")) as { durationS?: unknown }).durationS;
    if (typeof d === "number" && d > 0) return d;
  } catch {
    /* sem metadados */
  }
  try {
    return Math.round((await stat(file)).size / FALLBACK_BYTES_PER_S);
  } catch {
    return null;
  }
}

/** Esgotadas as tentativas de mídia, um post com texto segue só com ele; sem texto, o erro vale. */
async function degradeToText(post: PostRow, e: unknown, d: ProcessDeps): Promise<boolean> {
  if (post.attempts + 1 < MAX_ATTEMPTS || !post.text.trim()) return false;
  log("redes", `post ${post.id}: mídia não processada (${errMsg(e)}); segue só com o texto`);
  await store.patchPost(post.id, post.status, { status: "extracting", attempts: 0, error: null });
  await cleanAudio(postAudioDir(d, post.id));
  return true;
}

async function download(post: PostRow, { d, signal }: Ctx): Promise<void> {
  const dir = postAudioDir(d, post.id);
  try {
    const r = await d.ytdlpAudio(mediaSourceUrl(post), dir, "audio", { signal });
    if (r.kind === "live") {
      // transmissão em andamento: não baixa agora e não conta tentativa; o post fica em `fetching` e volta numa volta seguinte
      const step = nextLiveWait(liveWaits.get(post.id), Date.now());
      if (!step.give_up) {
        liveWaits.set(post.id, step.wait);
        log("redes", `post ${post.id}: transmissão ainda não terminou (${r.liveStatus}); tento de novo em ${Math.round(LIVE_RETRY_MS / 60_000)} min`);
        return;
      }
      log("redes", `post ${post.id}: transmissão não terminou em ${LIVE_MAX_WAIT_MS / 3_600_000} h; segue só com o texto`);
    }
    liveWaits.delete(post.id);
    if (r.kind === "captions") {
      // legendas automáticas do YouTube no lugar do áudio: o texto corrido é a transcrição (a origem só vai para o log: `PostMedia` não tem campo para ela)
      log("redes", `post ${post.id}: transcrição das legendas automáticas do YouTube (youtube_auto_captions), ${r.transcript.split(/\s+/).length} palavras`);
      await store.patchPost(post.id, post.status, { transcript: r.transcript, content_hash: contentHash(post.text, r.transcript), status: "extracting", attempts: 0, error: null });
      await cleanAudio(dir);
      return;
    }
    const file = r.kind === "file" ? r.file : null;
    if (file && !existsSync(file)) throw new Error("o yt-dlp informou um arquivo de áudio que não existe");
    if (file) await writeFile(path.join(dir, META_FILE), JSON.stringify({ durationS: r.kind === "file" ? r.durationS : null })).catch(() => undefined);
    else {
      const why = r.kind === "skip" ? { too_long: "passa do limite de duração", unknown_duration: "sem duração conhecida", too_big: "arquivo grande demais" }[r.reason] : "transmissão ao vivo";
      log("redes", `post ${post.id}: vídeo ${why}; segue só com o texto`);
      await cleanAudio(dir);
    }
    // sem zerar `attempts`: se a transcrição não achar o arquivo, a volta fetching → transcribing continua contando
    await store.patchPost(post.id, post.status, { status: statusAfterDownload(file), error: null });
  } catch (e) {
    if (signal?.aborted) throw e;
    if (await degradeToText(post, e, d)) return;
    throw e;
  }
}

async function transcribe(post: PostRow, { d, signal }: Ctx): Promise<void> {
  const key = process.env.ASSEMBLYAI_API_KEY;
  const dir = postAudioDir(d, post.id);
  if (!key) {
    await store.patchPost(post.id, post.status, { status: "extracting", attempts: 0, error: null });
    await cleanAudio(dir);
    return;
  }
  const file = await findAudio(dir);
  if (!file) {
    // o temporário se perdeu (reinício): baixa de novo, contando a tentativa para o laço não ser infinito
    const e = new Error("arquivo de áudio temporário não encontrado");
    if (await degradeToText(post, e, d)) return;
    await store.patchPost(post.id, post.status, { status: "fetching", attempts: post.attempts + 1, error: `${e.message}; baixando de novo` });
    return;
  }
  try {
    const transcript = await d.transcribeFile(file, key, { signal, durationS: await audioDurationS(dir, file) });
    await store.patchPost(post.id, post.status, { transcript, content_hash: contentHash(post.text, transcript), status: "extracting", attempts: 0, error: null });
    await cleanAudio(dir);
  } catch (e) {
    if (signal?.aborted) throw e;
    if (await degradeToText(post, e, d)) return;
    throw e;
  }
}

/** Uma afirmação na memória de checagens. O chamador segura o `matchLock`. */
async function placeClaim(post: PostRow, c: ExtractedClaim, d: ProcessDeps): Promise<"created" | "matched" | "skip"> {
  const pool = await store.loadPool(); // recarregado dentro do lock: enxerga o que outro post acabou de criar
  const occ = { post, quote: c.quote, matchScore: 1 };
  const meta = { checkworthiness: c.checkworthiness, harm: c.harm as Harm };
  const decision = await d.decide(c.claim, pool);
  if (decision.type === "fact_check") {
    const r = await store.attachToFactCheck(decision.id, { ...occ, matchScore: decision.score }, meta);
    if (r === "attached") return "matched";
    if (r === "exists") return "skip";
    // a checagem sumiu entre a candidatura e agora: trata como nova
  }
  const copy = decision.type === "debate_claim" ? await store.loadDebateCopy(decision.id) : null;
  const made = await store.createFactCheck(
    { claim: c.claim, personId: post.person_id, topic: c.topic, ...meta, ...(copy && decision.type === "debate_claim" ? { fromDebate: { copy, matchScore: decision.score } } : {}) },
    occ,
  );
  if (!made.existing) return "created";
  // a afirmação de debate já estava ligada a outra checagem: o post entra nela
  const r = await store.attachToFactCheck(made.id, { ...occ, matchScore: decision.type === "debate_claim" ? decision.score : 1 }, meta);
  return r === "attached" ? "matched" : "skip";
}

/** Um de cada vez: dois posts com o mesmo fato no mesmo ciclo não podem criar duas checagens. */
export const matchLock = new Mutex();

/** Grava as afirmações de um post na memória de checagens. */
async function applyClaims(post: PostRow, claims: ExtractedClaim[], d: ProcessDeps): Promise<{ created: number; matched: number }> {
  let created = 0;
  let matched = 0;
  for (const c of claims) {
    if (await store.occurrenceExists(post.id, c.quote)) continue;
    const r = await matchLock.run(() => placeClaim(post, c, d));
    if (r === "created") created++;
    else if (r === "matched") matched++;
  }
  return { created, matched };
}

async function extract(post: PostRow, { d, signal }: Ctx): Promise<void> {
  const empty = emptyContentOutcome(post);
  if (empty === "ignored") {
    await store.patchPost(post.id, post.status, { status: "ignored", attempts: 0, error: "Post sem texto verificável." });
    return;
  }
  if (empty === "error") throw new FatalStepError("O post tem vídeo, mas não há texto nem transcrição (defina ASSEMBLYAI_API_KEY para transcrever).");
  const cfg = llmConfigError();
  if (cfg) throw new FatalStepError(cfg);
  const claims = await d.extract({ who: await store.personLabel(post.person_id), platform: post.platform, postedAt: post.posted_at?.toISOString() ?? null, text: post.text, transcript: post.transcript }, signal);
  // o post foi editado (ou devolvido a `new`) enquanto o modelo trabalhava: o resultado é do texto antigo
  if (!(await store.postIsCurrent(post.id, post.status, post.content_hash))) {
    log("redes", `post ${post.id}: mudou durante a extração; resultado descartado (será reextraído)`);
    return;
  }
  const r = await applyClaims(post, claims, d);
  log("redes", `post ${post.id} (${post.platform}): ${claims.length} afirmação(ões); ${r.created} nova(s), ${r.matched} repetida(s)`);
  await store.patchPost(post.id, post.status, { status: "done", attempts: 0, error: null });
}

const STEPS: Record<PostStep, (post: PostRow, c: Ctx) => Promise<void>> = { prepare, download, transcribe, extract };

/** Executa o passo do status atual. Falha: conta a tentativa, guarda a mensagem e, esgotadas, vai para `error`. */
export async function processPost(post: PostRow, d: ProcessDeps = defaultDeps, signal?: AbortSignal): Promise<void> {
  const step = stepFor(post.status);
  if (!step) return;
  try {
    await STEPS[step](post, { d, signal });
  } catch (e) {
    const msg = errMsg(e);
    if (signal?.aborted) {
      // encerramento do worker: não é falha do post; ele continua no mesmo passo
      log("redes", `post ${post.id} (${post.status}): interrompido pelo encerramento`);
      return;
    }
    const out = failureOutcome(post.attempts, e instanceof FatalStepError);
    log("redes", `post ${post.id} (${post.status}): ${msg} [${out.status === "error" ? "→ error" : `tentativa ${out.attempts}/${MAX_ATTEMPTS}`}]`);
    if (out.status === "error") await cleanAudio(postAudioDir(d, post.id));
    await store
      .patchPost(post.id, post.status, { attempts: out.attempts, error: msg.slice(0, 500), ...(out.status === "error" ? { status: "error" as const } : {}) })
      .catch((e2) => log("redes", `post ${post.id}: não consegui gravar a falha: ${errMsg(e2)}`));
  }
}

const inflight = new Set<number>();
/** Passos por post numa mesma chamada (um post que não sai do lugar não pode prender o laço). */
const MAX_STEPS_PER_CALL = 6;

/**
 * Esvazia a fila com um pool contínuo: cada vaga livre pega o próximo post, então um post lento (yt-dlp, transcrição) não segura
 * os outros. Devolve quantos passos rodou. Com `signal` abortado, para de pegar posts e espera os em andamento (que também são
 * cancelados pelo mesmo sinal).
 */
export async function runQueueOnce(concurrency: number, d: ProcessDeps = defaultDeps, signal?: AbortSignal): Promise<number> {
  const stepsOf = new Map<number, number>();
  const running = new Map<number, Promise<void>>();
  let backlog: PostRow[] = [];
  let total = 0;
  const eligible = (p: PostRow) => !inflight.has(p.id) && !liveWaitingIds().includes(p.id) && !running.has(p.id) && (stepsOf.get(p.id) ?? 0) < MAX_STEPS_PER_CALL;
  const start = (p: PostRow) => {
    stepsOf.set(p.id, (stepsOf.get(p.id) ?? 0) + 1);
    total++;
    inflight.add(p.id);
    const run = processPost(p, d, signal).finally(() => {
      inflight.delete(p.id);
      running.delete(p.id);
    });
    running.set(p.id, run);
  };
  while (!signal?.aborted) {
    while (running.size < concurrency && !signal?.aborted) {
      backlog = backlog.filter(eligible);
      if (!backlog.length) backlog = (await store.listWorkablePosts(concurrency * 5, liveWaitingIds())).filter(eligible);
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
