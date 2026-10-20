// yt-dlp para posts: metadados (`--dump-json`, envio por link) e áudio (`-x`, transcrição).
import { spawn } from "node:child_process";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import type { PostMedia, PostMetrics } from "@debate/shared";
import { ytDlpBaseArgs } from "../audio.ts";
import { assertPublicUrl, type LookupFn } from "./ssrf.ts";

export interface YtInfo {
  text: string;
  postedAt: string | null;
  metrics: PostMetrics;
  hasVideo: boolean;
  durationS: number | null;
  isLive: boolean;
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

export async function ytdlpInfo(url: string, o: { timeoutMs?: number; signal?: AbortSignal; lookup?: LookupFn } = {}): Promise<YtInfo> {
  await assertPublicUrl(url, o.lookup);
  const out = await withClientFallback(url, (extra) => run(["--dump-json", "--skip-download", ...ytDlpBaseArgs(), ...extra, "--", url], { timeoutMs: o.timeoutMs ?? 60_000, signal: o.signal }), o.signal);
  const line = out.split("\n").find((l) => l.trim().startsWith("{"));
  if (!line) throw new Error("yt-dlp não devolveu metadados");
  return parseYtDlpInfo(JSON.parse(line));
}

/** Duração máxima do áudio que se transcreve (20 min). */
export const MAX_AUDIO_SECONDS = 20 * 60;

/** Fonte do áudio: nas redes em que o yt-dlp entende a página, a própria URL do post; nas demais, o arquivo de mídia. */
export function mediaSourceUrl(post: { platform: string; url: string; media: PostMedia[] }): string {
  const direct = post.media.find((m) => m.type === "video" || m.type === "audio")?.url;
  if (direct && (post.platform === "bluesky" || post.platform === "telegram" || post.platform === "site")) return direct;
  return post.url;
}

/** Teto de tamanho do download de áudio. */
export const MAX_AUDIO_BYTES = "200M";

/** Arquivos parciais do yt-dlp (download interrompido) nunca valem como áudio. */
export const isPartialFile = (name: string): boolean => /\.(part|ytdl|temp|tmp)(\.|$)/i.test(name) || /\.part-Frag\d+/i.test(name);

/** Argumentos do download de áudio: formato com tamanho conhecido abaixo do teto, duração conhecida e abaixo de 20 min, sem ao vivo. */
export function audioArgs(dir: string, name: string, extra: string[] = []): string[] {
  return [
    "-f", `bestaudio[filesize<${MAX_AUDIO_BYTES}]/bestaudio/worst`, "-x",
    "--max-filesize", MAX_AUDIO_BYTES,
    // `duration<=N` sem `?`: duração desconhecida não passa (o post segue só com o texto)
    "--match-filter", `duration<=${MAX_AUDIO_SECONDS} & !is_live`,
    "-o", path.join(dir, `${name}.%(ext)s`), "--print", "after_move:filepath", "--no-simulate",
    ...ytDlpBaseArgs(),
    ...extra,
  ];
}

/**
 * Baixa só o áudio (`-x`) para `dir/name.<ext>`. Devolve o caminho do arquivo, ou null se o vídeo passa de 20 min, tem duração
 * desconhecida, passa do teto de tamanho ou é uma transmissão ao vivo (a transcrição é dispensada).
 */
export async function ytdlpAudio(url: string, dir: string, name: string, o: { signal?: AbortSignal; lookup?: LookupFn } = {}): Promise<string | null> {
  await assertPublicUrl(url, o.lookup);
  await mkdir(dir, { recursive: true });
  const out = await withClientFallback(url, (extra) => run([...audioArgs(dir, name, extra), "--", url], { timeoutMs: 10 * 60_000, signal: o.signal }), o.signal);
  const file = out.split("\n").map((l) => l.trim()).filter((l) => l && !isPartialFile(l)).pop();
  return file ?? null;
}
