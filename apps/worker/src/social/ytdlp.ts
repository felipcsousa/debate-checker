// yt-dlp para posts: metadados (`--dump-json`, envio por link) e áudio (`-x`, transcrição).
import { spawn } from "node:child_process";
import { mkdir, readFile, readdir } from "node:fs/promises";
import path from "node:path";
import type { PostMedia, PostMetrics } from "@debate/shared";
import { ytDlpBaseArgs } from "../audio.ts";
import { assertPublicUrl, type LookupFn } from "./ssrf.ts";
import { decodeEntities } from "./text.ts";

export interface YtInfo {
  text: string;
  postedAt: string | null;
  metrics: PostMetrics;
  hasVideo: boolean;
  durationS: number | null;
  isLive: boolean;
  /** `live_status` do yt-dlp (`is_live`, `is_upcoming`, `post_live`, `was_live`, `not_live`) */
  liveStatus: string | null;
  thumbnail: string | null;
}

const asNum = (v: unknown): number | undefined => (typeof v === "number" && Number.isFinite(v) ? v : undefined);

/** JSON do `yt-dlp --dump-json` → o que importa para o post. */
export function parseYtDlpInfo(json: unknown): YtInfo {
  const o = (typeof json === "object" && json !== null ? json : {}) as Record<string, any>;
  const title = typeof o.title === "string" ? o.title.trim() : "";
  const description = typeof o.description === "string" ? o.description.trim() : "";
  const isYoutube = /youtube/i.test(String(o.extractor_key ?? o.extractor ?? ""));
  // YouTube: título + descrição. Redes sociais: a descrição é o texto do post; o título costuma ser "autor - texto".
  const text = isYoutube ? [title, description].filter(Boolean).join("\n\n") : description || title;
  let postedAt: string | null = null;
  if (asNum(o.timestamp) !== undefined) postedAt = new Date(o.timestamp * 1000).toISOString();
  else if (typeof o.upload_date === "string" && /^\d{8}$/.test(o.upload_date)) postedAt = `${o.upload_date.slice(0, 4)}-${o.upload_date.slice(4, 6)}-${o.upload_date.slice(6, 8)}T12:00:00.000Z`;
  const metrics: PostMetrics = {};
  const likes = asNum(o.like_count);
  const views = asNum(o.view_count);
  const shares = asNum(o.repost_count);
  const comments = asNum(o.comment_count);
  if (likes !== undefined) metrics.likes = likes;
  if (views !== undefined) metrics.views = views;
  if (shares !== undefined) metrics.shares = shares;
  if (comments !== undefined) metrics.comments = comments;
  const formats: any[] = Array.isArray(o.formats) ? o.formats : [];
  const hasVideo = formats.some((f) => f && f.vcodec && f.vcodec !== "none") || (typeof o.vcodec === "string" && o.vcodec !== "none") || (asNum(o.duration) !== undefined && o.duration > 0 && formats.some((f) => f?.acodec && f.acodec !== "none"));
  return {
    text,
    postedAt,
    metrics,
    hasVideo,
    durationS: asNum(o.duration) ?? null,
    isLive: o.is_live === true || o.live_status === "is_live",
    liveStatus: typeof o.live_status === "string" ? o.live_status : null,
    thumbnail: typeof o.thumbnail === "string" ? o.thumbnail : null,
  };
}

export interface RunOptions {
  timeoutMs: number;
  signal?: AbortSignal;
  /** limite do que se guarda de stdout (o resto é descartado) */
  maxStdout?: number;
}

/**
 * Roda o yt-dlp num grupo de processos próprio (`detached`): no timeout ou no cancelamento o grupo todo recebe SIGTERM,
 * inclusive o ffmpeg que o yt-dlp lança.
 */
export function run(args: string[], o: RunOptions, bin = "yt-dlp"): Promise<string> {
  return new Promise((resolve, reject) => {
    if (o.signal?.aborted) return reject(new Error("cancelado"));
    const child = spawn(bin, args, { detached: true, stdio: ["ignore", "pipe", "pipe"] });
    const maxOut = o.maxStdout ?? 64 * 1024 * 1024;
    let stdout = "";
    let stderr = "";
    let reason: string | null = null;
    const killGroup = (why: string) => {
      if (reason || child.pid === undefined) return;
      reason = why;
      try {
        process.kill(-child.pid, "SIGTERM");
      } catch {
        child.kill("SIGTERM");
      }
    };
    const timer = setTimeout(() => killGroup(`yt-dlp passou de ${Math.round(o.timeoutMs / 1000)} s`), o.timeoutMs);
    const onAbort = () => killGroup("cancelado");
    o.signal?.addEventListener("abort", onAbort, { once: true });
    child.stdout.on("data", (d: Buffer) => {
      if (stdout.length < maxOut) stdout += d.toString();
    });
    child.stderr.on("data", (d: Buffer) => {
      stderr = (stderr + d.toString()).slice(-8000);
    });
    const done = (fn: () => void) => {
      clearTimeout(timer);
      o.signal?.removeEventListener("abort", onAbort);
      fn();
    };
    child.on("error", (e) => done(() => reject(new Error(`yt-dlp não executou: ${e.message}`))));
    child.on("close", (code) =>
      done(() => {
        if (reason) return reject(new Error(reason));
        if (code === 0) return resolve(stdout);
        const lines = stderr.split("\n").filter(Boolean);
        const detail = lines.filter((l) => /ERROR/i.test(l)).pop() ?? lines.pop() ?? `código ${code}`;
        reject(new Error(`yt-dlp falhou: ${detail.replace(/^ERROR:\s*/i, "").trim().slice(0, 300)}`));
      }),
    );
  });
}

/** Erros do YouTube que um cliente alternativo do extrator costuma contornar (mesma regra de `resolveSource`, em audio.ts). */
export const YT_RETRYABLE = /not a bot|Sign in|page needs to be reloaded|Requested format is not available/i;

/** Tentativas por URL: a normal e, no YouTube, uma por cliente alternativo (a menos que YTDLP_EXTRA_ARGS já fixe um). */
export function ytClientAttempts(url: string): string[][] {
  const attempts: string[][] = [[]];
  if (/youtube\.com|youtu\.be/i.test(url) && !process.env.YTDLP_EXTRA_ARGS?.includes("player_client")) {
    for (const c of ["web_embedded", "tv_embedded", "mweb"]) attempts.push(["--extractor-args", `youtube:player_client=${c}`]);
  }
  return attempts;
}

/** Roda `fn` com cada conjunto de argumentos extras até um funcionar; só segue para o próximo em erro de bot/login. */
export async function withClientFallback<T>(url: string, fn: (extra: string[]) => Promise<T>, signal?: AbortSignal): Promise<T> {
  let lastErr: unknown;
  for (const extra of ytClientAttempts(url)) {
    if (signal?.aborted) throw new Error("cancelado");
    try {
      return await fn(extra);
    } catch (e) {
      lastErr = e;
      if (!YT_RETRYABLE.test(e instanceof Error ? e.message : String(e))) break;
    }
  }
  throw lastErr;
}

// lives longas trazem milhares de fragmentos em `formats`: o JSON passa de 64 MB
const INFO_MAX_STDOUT = 512 * 1024 * 1024;

export async function ytdlpInfo(url: string, o: { timeoutMs?: number; signal?: AbortSignal; lookup?: LookupFn } = {}): Promise<YtInfo> {
  await assertPublicUrl(url, o.lookup);
  const out = await withClientFallback(url, (extra) => run(["--dump-json", "--skip-download", ...ytDlpBaseArgs(), ...extra, "--", url], { timeoutMs: o.timeoutMs ?? 60_000, signal: o.signal, maxStdout: INFO_MAX_STDOUT }), o.signal);
  const line = out.split("\n").find((l) => l.trim().startsWith("{"));
  if (!line) throw new Error("yt-dlp não devolveu metadados");
  return parseYtDlpInfo(JSON.parse(line));
}

// ---------- duração, tamanho e ao vivo (decisões puras) ----------

/** Duração máxima padrão do vídeo que se transcreve (3 h). Configurável por `SOCIAL_MAX_VIDEO_MIN` (minutos). */
export const DEFAULT_MAX_VIDEO_MIN = 180;
/** Teto absoluto do arquivo de áudio. */
export const ABS_MAX_AUDIO_BYTES = 400 * 1024 * 1024;
/** Orçamento de tamanho: ~1 MB por minuto (opus/m4a a até 96 kbps ocupam ~0,7 MB/min). */
export const AUDIO_BYTES_PER_MIN = 1024 * 1024;
/** Piso do teto de tamanho, para vídeos muito curtos. */
export const MIN_AUDIO_BYTES = 10 * 1024 * 1024;
/** Áudio de baixa taxa: a fala não precisa de mais, e o arquivo (upload e transcrição) fica pequeno. */
export const AUDIO_FORMAT = "bestaudio[abr<=96]/bestaudio/worst";

export function maxVideoMin(env: NodeJS.ProcessEnv = process.env): number {
  const n = Number(env.SOCIAL_MAX_VIDEO_MIN);
  return Number.isFinite(n) && n > 0 ? n : DEFAULT_MAX_VIDEO_MIN;
}

/** Teto de tamanho para `minutes` de áudio: 1 MB/min, entre 10 MB e 400 MB. */
export function maxAudioBytes(minutes: number): number {
  return Math.round(Math.min(ABS_MAX_AUDIO_BYTES, Math.max(MIN_AUDIO_BYTES, Math.ceil(minutes) * AUDIO_BYTES_PER_MIN)));
}

/** Estados do `live_status` em que o vídeo ainda não é uma gravação completa: espera e tenta depois. */
/** Erro do yt-dlp para live agendada ou estreia ("This live event will begin in 63 minutes", "Premieres in 2 hours"). */
export const UPCOMING_RE = /live event will begin|premieres? in|will begin in a few moments/i;

export const LIVE_WAIT_STATUSES: ReadonlySet<string> = new Set(["is_live", "is_upcoming", "post_live"]);

export type SkipReason = "too_long" | "unknown_duration";
export type AudioDecision =
  | { action: "download"; durationS: number; maxBytes: number }
  | { action: "wait_live"; liveStatus: string }
  | { action: "skip"; reason: SkipReason };

/** Com os metadados do vídeo: baixa, espera a transmissão acabar ou segue só com o texto. */
export function decideAudio(info: Pick<YtInfo, "durationS" | "liveStatus" | "isLive">, maxMin = DEFAULT_MAX_VIDEO_MIN): AudioDecision {
  if (info.isLive) return { action: "wait_live", liveStatus: "is_live" };
  if (info.liveStatus && LIVE_WAIT_STATUSES.has(info.liveStatus)) return { action: "wait_live", liveStatus: info.liveStatus };
  const d = info.durationS;
  if (d === null || !(d > 0)) return { action: "skip", reason: "unknown_duration" };
  if (d > maxMin * 60) return { action: "skip", reason: "too_long" };
  return { action: "download", durationS: d, maxBytes: maxAudioBytes(d / 60) };
}

/** Tempo máximo do download: 10 min, ou 5 min + 15% da duração (3 h → 32 min). */
export function downloadTimeoutMs(durationS: number | null): number {
  return Math.max(10 * 60_000, 5 * 60_000 + (durationS ?? 0) * 150);
}

/** Fonte do áudio: nas redes em que o yt-dlp entende a página, a própria URL do post; nas demais, o arquivo de mídia. */
export function mediaSourceUrl(post: { platform: string; url: string; media: PostMedia[] }): string {
  const direct = post.media.find((m) => m.type === "video" || m.type === "audio")?.url;
  if (direct && (post.platform === "bluesky" || post.platform === "telegram" || post.platform === "site")) return direct;
  return post.url;
}

/** Arquivos parciais do yt-dlp (download interrompido) nunca valem como áudio. */
export const isPartialFile = (name: string): boolean => /\.(part|ytdl|temp|tmp)(\.|$)/i.test(name) || /\.part-Frag\d+/i.test(name);

export interface AudioArgsOptions {
  maxMin?: number;
  /** teto de tamanho em bytes (padrão: o do limite de duração) */
  maxBytes?: number;
}

/** Argumentos do download de áudio: áudio de baixa taxa, teto de tamanho proporcional, duração conhecida dentro do limite, sem ao vivo. */
export function audioArgs(dir: string, name: string, extra: string[] = [], o: AudioArgsOptions = {}): string[] {
  const maxMin = o.maxMin ?? maxVideoMin();
  return [
    "-f", AUDIO_FORMAT, "-x",
    "--max-filesize", String(o.maxBytes ?? maxAudioBytes(maxMin)),
    // `duration<=N` sem `?`: duração desconhecida não passa (o post segue só com o texto)
    "--match-filter", `duration<=${Math.round(maxMin * 60)} & !is_live`,
    "-o", path.join(dir, `${name}.%(ext)s`), "--print", "after_move:filepath", "--no-simulate",
    ...ytDlpBaseArgs(),
    ...extra,
  ];
}

const isYoutube = (url: string) => /youtube\.com|youtu\.be/i.test(url);

export type AudioResult =
  | { kind: "file"; file: string; durationS: number | null }
  | { kind: "skip"; reason: SkipReason | "too_big" }
  /** transmissão em andamento ou por começar: não baixa agora, não conta tentativa */
  | { kind: "live"; liveStatus: string }
  /** YouTube: sem áudio utilizável, mas com legendas automáticas (já convertidas em texto corrido) */
  | { kind: "captions"; transcript: string };

// ---------- legendas automáticas do YouTube ----------

/** Só `pt-orig` (a legenda original) e `pt`: `pt.*` puxaria `pt-PT`, uma tradução, e leva HTTP 429. */
export const CAPTION_LANGS = ["pt-orig", "pt"] as const;
export const CAPTIONS_NAME = "captions";

/** `SOCIAL_PREFER_CAPTIONS=1`: legendas primeiro (mais barato que a AssemblyAI) e sem baixar o áudio. */
export const preferCaptions = (env: NodeJS.ProcessEnv = process.env): boolean => env.SOCIAL_PREFER_CAPTIONS?.trim() === "1";

/** Argumentos do download das legendas automáticas em VTT (sem o vídeo). Escreve `dir/captions.<lang>.vtt`. */
export function captionsArgs(dir: string, extra: string[] = []): string[] {
  return [
    "--skip-download", "--write-auto-subs", "--sub-langs", CAPTION_LANGS.join(","), "--sub-format", "vtt",
    "-o", path.join(dir, `${CAPTIONS_NAME}.%(ext)s`),
    ...ytDlpBaseArgs(),
    ...extra,
  ];
}

/**
 * VTT de legenda automática → texto corrido. Tira cabeçalho, notas, linhas de tempo, tags (`<c>`, `<00:00:01.000>`) e as linhas
 * repetidas: a legenda automática repete cada linha nas janelas seguintes.
 */
export function vttToText(vtt: string): string {
  const out: string[] = [];
  let last = "";
  let inNote = false;
  for (const raw of vtt.replace(/^\uFEFF/, "").split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) {
      inNote = false;
      continue;
    }
    if (inNote || /^(WEBVTT|Kind:|Language:|STYLE\b|REGION\b)/.test(line)) continue;
    if (/^NOTE\b/.test(line)) {
      inNote = true;
      continue;
    }
    if (line.includes("-->") || /^\d+$/.test(line)) continue;
    const text = decodeEntities(line.replace(/<[^>]*>/g, "")).replace(/\s+/g, " ").trim();
    if (!text || text === last) continue;
    out.push(text);
    last = text;
  }
  return out.join(" ");
}

/** Escolhe o arquivo de legenda: `pt-orig` antes de `pt`. */
export function pickCaptionFile(names: string[]): string | null {
  for (const lang of CAPTION_LANGS) {
    const f = names.find((n) => n === `${CAPTIONS_NAME}.${lang}.vtt`);
    if (f) return f;
  }
  return null;
}

/** Quanto a legenda passa do que cabe no limite de duração (~200 palavras/min de fala): vira "longa demais". */
export const MAX_WORDS_PER_MIN = 200;
export const wordCount = (s: string): number => s.trim().split(/\s+/).filter(Boolean).length;

/**
 * Baixa as legendas automáticas em português de um vídeo do YouTube e devolve o texto corrido, ou null se não há legenda (ou o
 * texto passa do limite de duração). Mesmas proteções do áudio: `assertPublicUrl`, `--`, sinal de cancelamento (mata o grupo) e
 * clientes alternativos em erro de bot/login. `dir` é a pasta temporária do post.
 */
export async function ytdlpCaptions(url: string, dir: string, o: { signal?: AbortSignal; lookup?: LookupFn; maxMin?: number } = {}): Promise<string | null> {
  if (!isYoutube(url)) return null;
  await assertPublicUrl(url, o.lookup);
  await mkdir(dir, { recursive: true });
  const text = await withClientFallback(
    url,
    async (extra) => {
      // erro com a legenda já gravada (um idioma deu 429): usa o que veio
      let err: unknown;
      await run([...captionsArgs(dir, extra), "--", url], { timeoutMs: 3 * 60_000, signal: o.signal }).catch((e) => void (err = e));
      const file = pickCaptionFile(await readdir(dir).catch(() => []));
      if (!file) {
        if (err) throw err;
        return null; // o vídeo não tem legenda automática em português
      }
      return vttToText(await readFile(path.join(dir, file), "utf8"));
    },
    o.signal,
  );
  if (!text) return null;
  return wordCount(text) > (o.maxMin ?? maxVideoMin()) * MAX_WORDS_PER_MIN ? null : text;
}

/**
 * Baixa só o áudio (`-x`) para `dir/name.<ext>`. Antes lê os metadados (`--dump-json`): a duração vem deles, também no YouTube.
 * Devolve `skip` se o vídeo passa do limite (`SOCIAL_MAX_VIDEO_MIN`), tem duração desconhecida ou passa do teto de tamanho, e
 * `live` se a transmissão está em andamento (o chamador tenta de novo mais tarde).
 *
 * YouTube: se o áudio não está disponível, estoura o teto de tamanho ou falha por bot/login depois dos clientes alternativos,
 * tenta as legendas automáticas (`captions`) antes de desistir. Com `SOCIAL_PREFER_CAPTIONS=1` as legendas vêm primeiro.
 */
export async function ytdlpAudio(
  url: string,
  dir: string,
  name: string,
  o: { signal?: AbortSignal; lookup?: LookupFn; maxMin?: number; info?: typeof ytdlpInfo; captions?: typeof ytdlpCaptions; preferCaptions?: boolean } = {},
): Promise<AudioResult> {
  await assertPublicUrl(url, o.lookup);
  const maxMin = o.maxMin ?? maxVideoMin();
  const yt = isYoutube(url);
  const captionsOf = async (): Promise<AudioResult | null> => {
    if (!yt) return null;
    try {
      const t = await (o.captions ?? ytdlpCaptions)(url, dir, { signal: o.signal, lookup: o.lookup, maxMin });
      return t ? { kind: "captions", transcript: t } : null;
    } catch (e) {
      if (o.signal?.aborted) throw e;
      return null; // sem legenda: o erro do áudio é o que vale
    }
  };
  let info: YtInfo | null = null;
  try {
    info = await (o.info ?? ytdlpInfo)(url, { signal: o.signal, lookup: o.lookup });
  } catch (e) {
    if (o.signal?.aborted) throw e;
    // live agendada ou estreia: o yt-dlp falha nos metadados até começar; espera como uma live em andamento
    if (UPCOMING_RE.test(String((e as Error)?.message ?? e))) return { kind: "live", liveStatus: "is_upcoming" };
    // YouTube: sem metadados não há como decidir o áudio; as legendas ainda podem servir. Outras redes: o `--match-filter` decide.
    if (yt) return (await captionsOf()) ?? Promise.reject(e);
  }
  let maxBytes: number | undefined;
  if (info) {
    const d = decideAudio(info, maxMin);
    if (d.action === "wait_live") return { kind: "live", liveStatus: d.liveStatus };
    if (d.action === "skip") return { kind: "skip", reason: d.reason };
    maxBytes = d.maxBytes;
  }
  if (yt && (o.preferCaptions ?? preferCaptions())) {
    const c = await captionsOf();
    if (c) return c;
  }
  try {
    await mkdir(dir, { recursive: true });
    const out = await withClientFallback(
      url,
      (extra) => run([...audioArgs(dir, name, extra, { maxMin, maxBytes }), "--", url], { timeoutMs: downloadTimeoutMs(info?.durationS ?? null), signal: o.signal }),
      o.signal,
    );
    const file = out.split("\n").map((l) => l.trim()).filter((l) => l && !isPartialFile(l)).pop();
    if (file) return { kind: "file", file, durationS: info?.durationS ?? null };
    // sem arquivo: o yt-dlp pulou o vídeo (passou do `--max-filesize` ou do `--match-filter`)
    return (await captionsOf()) ?? { kind: "skip", reason: "too_big" };
  } catch (e) {
    if (o.signal?.aborted) throw e;
    const c = await captionsOf();
    if (c) return c;
    throw e;
  }
}
