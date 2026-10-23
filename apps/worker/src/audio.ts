// Captura de áudio: yt-dlp (resolve a URL do stream) + ffmpeg (PCM s16le mono 16 kHz no stdout).

import { spawn, execFile, type ChildProcess } from "node:child_process";
import { EventEmitter } from "node:events";
import { existsSync } from "node:fs";
import path from "node:path";
import { errMsg, log, sleep } from "./log.ts";
import { withClientFallback } from "./ytClients.ts";

export const SAMPLE_RATE = 16_000;
/** bytes por ms de PCM s16le mono 16 kHz */
export const BYTES_PER_MS = (SAMPLE_RATE * 2) / 1000; // 32
export const FRAME_MS = 50;
export const FRAME_BYTES = FRAME_MS * BYTES_PER_MS; // 1600

export interface AudioSourceInfo {
  isLive: boolean;
  /** URL de mídia (ou caminho de arquivo) a ser passada ao ffmpeg */
  input: string;
  isUrl: boolean;
  title?: string;
  /** YouTube: argumentos extras do yt-dlp que funcionaram (client). O áudio sai por `yt-dlp -o -`,
   *  porque a URL do googlevideo aberta direto pelo ffmpeg costuma dar 403. */
  ytdlpExtra?: string[];
  pipeViaYtdlp?: boolean;
  /** cabeçalhos HTTP que o yt-dlp usou (User-Agent, Referer…), repassados ao ffmpeg fora do YouTube */
  headers?: Record<string, string>;
}

/** Playlist HLS ao vivo = media playlist sem #EXT-X-ENDLIST. */
export function hlsIsLive(text: string): boolean {
  if (!text.includes("#EXTM3U")) return false;
  if (text.includes("#EXT-X-STREAM-INF")) return false; // master: não decide
  if (!text.includes("#EXTINF")) return false;
  return !/^#EXT-X-ENDLIST/m.test(text);
}

/** Primeira variante (URI da linha logo após #EXT-X-STREAM-INF) de uma master playlist, ou null. */
export function firstVariantUri(text: string): string | null {
  const lines = text.split(/\r?\n/).map((l) => l.trim());
  for (let i = 0; i < lines.length; i++) {
    if (!lines[i]?.startsWith("#EXT-X-STREAM-INF")) continue;
    for (let j = i + 1; j < lines.length; j++) {
      const l = lines[j];
      if (l && !l.startsWith("#")) return l;
    }
  }
  return null;
}

const FFMPEG_HEADER_KEYS = ["user-agent", "referer", "origin", "cookie"];

/** Cabeçalhos relevantes para o ffmpeg, no formato CRLF de `-headers`. */
export function ffmpegHeaders(h?: Record<string, string>): string | null {
  if (!h) return null;
  const out = Object.entries(h)
    .filter(([k, v]) => FFMPEG_HEADER_KEYS.includes(k.toLowerCase()) && typeof v === "string" && v && !/[\r\n]/.test(v))
    .map(([k, v]) => `${k}: ${v}\r\n`);
  return out.length ? out.join("") : null;
}

/** Só os cabeçalhos da lista do ffmpeg (UA, referer, origin, cookie): o resto do yt-dlp (accept-encoding etc.) não vai para o fetch. */
function allowedHeaders(h?: Record<string, string>): Record<string, string> | undefined {
  if (!h) return undefined;
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(h)) {
    if (FFMPEG_HEADER_KEYS.includes(k.toLowerCase()) && typeof v === "string" && v && !/[\r\n]/.test(v)) out[k] = v;
  }
  return Object.keys(out).length ? out : undefined;
}

async function fetchText(url: string, headers?: Record<string, string>): Promise<string> {
  const res = await fetch(url, { headers: allowedHeaders(headers), signal: AbortSignal.timeout(10_000), redirect: "follow" });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return await res.text();
}

/** Fora do YouTube, o yt-dlp pode não marcar lives HLS (ex.: Globo). Olha a playlist: sem ENDLIST = ao vivo; null = a sonda falhou. */
async function probeHlsLive(mediaUrl: string, headers?: Record<string, string>): Promise<boolean | null> {
  const once = async (): Promise<boolean> => {
    let url = mediaUrl;
    let text = await fetchText(url, headers);
    if (text.includes("#EXT-X-STREAM-INF")) {
      const variant = firstVariantUri(text);
      if (!variant) throw new Error("master sem variantes");
      url = new URL(variant, url).toString();
      text = await fetchText(url, headers);
    }
    return hlsIsLive(text);
  };
  try {
    return await once();
  } catch (e) {
    // Uma falha passageira da CDN não pode virar "gravado": tenta de novo depois de 1 s.
    log("audio", `sonda HLS falhou (${errMsg(e)}); tentando de novo em 1 s`);
    await new Promise((r) => setTimeout(r, 1000));
    try {
      return await once();
    } catch (e2) {
      log("audio", `sonda HLS falhou (${errMsg(e2)})`);
      return null;
    }
  }
}

function run(cmd: string, args: string[], timeoutMs = 60_000): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { timeout: timeoutMs, maxBuffer: 64 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) reject(Object.assign(new Error(`${cmd} falhou: ${(stderr || err.message).trim().split("\n").slice(-3).join(" | ")}`), { stderr }));
      else resolve({ stdout, stderr });
    });
  });
}

/**
 * Quem baixa a mídia: o yt-dlp (pipe para o ffmpeg) ou o próprio ffmpeg pela URL resolvida.
 * Gravado fora do YouTube também vai pelo yt-dlp: com -re o ffmpeg lê cada segmento HLS devagar,
 * o CDN da Globo derruba a conexão no meio e o áudio perdido encurta a linha do tempo (~40 s a cada 150 s).
 * Live fora do YouTube fica no ffmpeg direto (sem -re, lê no ritmo da rede).
 */
export function pipeViaYtdlp(isYoutube: boolean, isLive: boolean): boolean {
  return isYoutube || !isLive;
}

export function ytDlpBaseArgs(): string[] {
  const args = ["--no-playlist", "--no-warnings"];
  if (process.env.YTDLP_COOKIES_FILE) args.push("--cookies", process.env.YTDLP_COOKIES_FILE);
  // Mac do usuário: usa a sessão do navegador (ex.: "chrome", "safari", "firefox", "chrome:Profile 1")
  if (process.env.YTDLP_COOKIES_FROM_BROWSER) args.push("--cookies-from-browser", process.env.YTDLP_COOKIES_FROM_BROWSER);
  if (process.env.YTDLP_EXTRA_ARGS) args.push(...process.env.YTDLP_EXTRA_ARGS.split(/\s+/).filter(Boolean));
  return args;
}

/**
 * O yt-dlp não reconhece a página ao vivo do Globoplay (/tv-globo/ao-vivo/<id>/); a mesma live abre como /v/<id>/.
 * Outras URLs passam sem mudança.
 */
export function ytdlpUrl(source: string): string {
  const m = source.match(/^https?:\/\/globoplay\.globo\.com\/(?:[^/?#]+\/)*ao-vivo\/(\d{5,12})(?:[/?#]|$)/i);
  return m ? `https://globoplay.globo.com/v/${m[1]}/` : source;
}

/**
 * Ao vivo ou não, pela sonda HLS. Se ela respondeu, vale a resposta (ENDLIST = gravado, ou a live acabou). Se falhou (null):
 * numa reconexão de uma fonte que já estava AO VIVO, continua ao vivo (uma CDN instável não pode virar "gravado" e encerrar
 * o debate); na 1ª resolução não adivinha: lança, e o início é tentado de novo.
 */
export function liveFromProbe(probe: boolean | null, knownLive: boolean): boolean {
  if (probe !== null) return probe;
  if (!knownLive) throw new Error("a sonda HLS falhou; não dá para saber se a fonte é ao vivo");
  return true;
}

/**
 * Resolve a fonte: URL (yt-dlp -J, que informa is_live e a URL do melhor áudio) ou arquivo local.
 * O YouTube às vezes responde "Sign in to confirm you're not a bot"; nesse caso tentamos clientes
 * alternativos do extrator (web_embedded, tv_embedded, mweb) antes de desistir.
 */
export async function resolveSource(source: string, knownLive = false): Promise<AudioSourceInfo> {
  if (!/^https?:\/\//i.test(source)) {
    const candidates = [source, path.resolve(process.env.INIT_CWD ?? process.cwd(), source)];
    const found = candidates.find((p) => existsSync(p));
    if (!found) throw new Error(`arquivo de áudio/vídeo não encontrado: ${source}`);
    return { isLive: false, input: path.resolve(found), isUrl: false, title: path.basename(found) };
  }

  try {
    return await withClientFallback(source, async (extra) => {
      const { stdout } = await run("yt-dlp", ["-f", "bestaudio/best", "-J", ...ytDlpBaseArgs(), ...extra, ytdlpUrl(source)], 90_000);
      const info = JSON.parse(stdout) as { url?: string; is_live?: boolean; live_status?: string; title?: string; protocol?: string; http_headers?: Record<string, string>; requested_formats?: { url?: string; protocol?: string }[] };
      const url = info.url ?? info.requested_formats?.[0]?.url;
      if (info.live_status === "is_upcoming") throw new Error("a transmissão ainda não começou (is_upcoming)");
      if (!url) throw new Error("yt-dlp não retornou uma URL de mídia");
      if (extra.length) log("audio", `yt-dlp funcionou com ${extra[1]}`);
      const isYoutube = /youtube\.com|youtu\.be/i.test(source);
      let isLive = info.is_live === true || info.live_status === "is_live";
      // o yt-dlp disse que a live acabou: não há o que manter
      const ended = info.live_status === "was_live" || info.live_status === "post_live";
      if (!isLive && !isYoutube && !ended) {
        const proto = `${info.protocol ?? ""} ${info.requested_formats?.[0]?.protocol ?? ""}`;
        if (/m3u8/i.test(proto) || /\.m3u8$/i.test(new URL(url).pathname)) {
          const probe = await probeHlsLive(url, info.http_headers);
          isLive = liveFromProbe(probe, knownLive);
          if (probe === null) log("audio", "a fonte já estava ao vivo; mantendo AO VIVO apesar da sonda");
          else if (isLive && !knownLive) log("audio", "yt-dlp não marcou ao vivo, mas a playlist HLS não tem ENDLIST: tratando como AO VIVO");
        }
      }
      const pipe = pipeViaYtdlp(isYoutube, isLive);
      return {
        isLive,
        headers: pipe ? undefined : info.http_headers,
        input: url,
        isUrl: true,
        title: info.title,
        ytdlpExtra: extra,
        pipeViaYtdlp: pipe,
      };
    });
  } catch (lastErr) {
    throw new Error(
      `${errMsg(lastErr)}\n  Dica: o YouTube pode exigir cookies (YTDLP_COOKIES_FILE=/caminho/cookies.txt ou YTDLP_COOKIES_FROM_BROWSER=chrome) ou outro client (YTDLP_EXTRA_ARGS="--extractor-args youtube:player_client=web_embedded").`,
    );
  }
}

export interface CaptureOptions {
  source: string;
  /** segundo do vídeo onde começar (gravado) */
  startS: number;
  /** ms de áudio já capturados numa execução anterior (retomada): gravado → avança o -ss */
  resumeMs?: number;
  /** força -re mesmo para fontes ao vivo (normalmente não) */
  realtime?: boolean;
}

/**
 * Emite: 'data' (Buffer PCM), 'end' (fonte gravada acabou ou stop()), 'fatal' (Error),
 * 'info' (AudioSourceInfo, após resolver a fonte), 'reconnect' (n) e,
 * só para fontes AO VIVO, 'gap' (ms de relógio de parede sem áudio) antes do primeiro 'data' após uma reconexão.
 */
export class AudioCapture extends EventEmitter {
  private child: ChildProcess | null = null;
  private stopped = false;
  private info: AudioSourceInfo | null = null;
  /** bytes PCM recebidos desta instância */
  bytes = 0;
  /** relógio de parede do último pedaço de áudio recebido (para medir lacunas ao vivo) */
  private lastDataAt = 0;
  private restarts = 0;

  constructor(private opts: CaptureOptions) {
    super();
  }

  get captured(): AudioSourceInfo | null {
    return this.info;
  }

  async resolve(): Promise<AudioSourceInfo> {
    this.info = await resolveSource(this.opts.source);
    this.emit("info", this.info);
    return this.info;
  }

  /** Começa a capturar (chame resolve() antes se quiser inspecionar a fonte). */
  async start(): Promise<void> {
    if (!this.info) await this.resolve();
    void this.loop();
  }

  pause(): void {
    this.child?.stdout?.pause();
  }
  resume(): void {
    this.child?.stdout?.resume();
  }

  stop(): void {
    this.stopped = true;
    this.child?.kill("SIGTERM");
    setTimeout(() => this.child?.kill("SIGKILL"), 3000).unref();
  }

  private async loop(): Promise<void> {
    let failures = 0;
    let attempt = 0;
    while (!this.stopped) {
      const info = this.info!;
      const before = this.bytes;
      const startAt = info.isLive ? 0 : this.opts.startS + Math.floor(((this.opts.resumeMs ?? 0) + this.bytes / BYTES_PER_MS) / 1000);
      const code = await this.runFfmpeg(info, startAt);
      if (this.stopped) break;
      if (!info.isLive && code === 0) {
        log("audio", "fim do arquivo/vídeo gravado");
        this.emit("end");
        return;
      }
      failures = this.bytes > before ? 1 : failures + 1;
      attempt++;
      if (failures > (info.isLive ? 10 : 4)) {
        this.emit("fatal", new Error(`ffmpeg falhou ${failures}x seguidas (último código ${code})`));
        return;
      }
      const wait = Math.min(30_000, 1000 * 2 ** (failures - 1));
      log(
        "audio",
        `ffmpeg encerrou (código ${code}); reconectando em ${wait / 1000}s (tentativa ${attempt}). ${
          info.isLive ? "Fonte ao vivo: o relógio de áudio avança pela duração real da lacuna." : "Vídeo gravado: retoma pela posição."
        }`,
      );
      this.restarts++;
      this.emit("reconnect", attempt);
      await sleep(wait);
      if (this.stopped) break;
      if (info.isUrl) {
        try {
          this.info = await resolveSource(this.opts.source, info.isLive);
        } catch (e) {
          log("audio", `re-resolver a fonte falhou: ${errMsg(e)}`);
        }
        // era ao vivo e agora a fonte responde que não é (ENDLIST, was_live): a live acabou. Reler o VOD pela posição
        // capturada duplicaria falas, porque a captura não começou no início do VOD.
        if (info.isLive && !this.info!.isLive) {
          log("audio", "a transmissão ao vivo terminou");
          this.emit("end");
          return;
        }
      }
    }
    this.emit("end");
  }

  private runFfmpeg(info: AudioSourceInfo, startAt: number): Promise<number | null> {
    return new Promise((resolve) => {
      const args = ["-hide_banner", "-loglevel", "error"];
      // gravado/arquivo: -re simula tempo real. live: sem -re e sem -ss.
      if (!info.isLive || this.opts.realtime) args.push("-re");
      let ytdlp: ChildProcess | null = null;
      let stderr = "";
      if (info.pipeViaYtdlp) {
        // yt-dlp baixa e escreve no stdout; ffmpeg lê do pipe. O corte do início (gravado) é feito
        // pelo yt-dlp, para não decodificar e descartar o começo no ritmo do -re.
        const yargs = ["-q", "-f", "bestaudio/best", ...ytDlpBaseArgs(), ...(info.ytdlpExtra ?? [])];
        if (!info.isLive && startAt > 0) yargs.push("--download-sections", `*${startAt}-inf`);
        yargs.push("-o", "-", ytdlpUrl(this.opts.source));
        ytdlp = spawn("yt-dlp", yargs, { stdio: ["ignore", "pipe", "pipe"] });
        ytdlp.stderr!.on("data", (d: Buffer) => {
          stderr = (stderr + "[yt-dlp] " + d.toString()).slice(-600);
        });
        ytdlp.on("error", (e) => log("audio", `não consegui executar yt-dlp: ${errMsg(e)}`));
        args.push("-i", "pipe:0");
      } else {
        args.push("-nostdin");
        if (!info.isLive && startAt > 0) args.push("-ss", String(startAt));
        if (info.isUrl) args.push("-reconnect", "1", "-reconnect_streamed", "1", "-reconnect_delay_max", "5");
        const hdrs = info.isUrl ? ffmpegHeaders(info.headers) : null;
        if (hdrs) args.push("-headers", hdrs);
        args.push("-i", info.input);
      }
      args.push("-vn", "-ac", "1", "-ar", String(SAMPLE_RATE), "-f", "s16le", "pipe:1");
      const child = spawn("ffmpeg", args, { stdio: [ytdlp ? "pipe" : "ignore", "pipe", "pipe"] });
      this.child = child;
      if (ytdlp) {
        ytdlp.stdout!.pipe(child.stdin!);
        child.stdin!.on("error", () => {}); // EPIPE quando o ffmpeg sai antes
        ytdlp.stdout!.on("error", () => {});
        child.on("close", () => ytdlp?.kill("SIGTERM"));
        ytdlp.on("close", (code) => {
          if (code && code !== 0 && !this.stopped) log("audio", `yt-dlp saiu com código ${code}`);
        });
      }
      child.stderr!.on("data", (d: Buffer) => {
        stderr = (stderr + d.toString()).slice(-600);
      });
      let firstChunk = true;
      child.stdout!.on("data", (buf: Buffer) => {
        const now = Date.now();
        if (firstChunk) {
          firstChunk = false;
          // fonte ao vivo: o tempo sem áudio entre o processo anterior e este é uma lacuna real no vídeo
          if (info.isLive && this.restarts > 0 && this.lastDataAt > 0) {
            const gapMs = now - this.lastDataAt;
            if (gapMs > 500) {
              log("audio", `lacuna de ${(gapMs / 1000).toFixed(1)}s na fonte ao vivo; relógio de áudio será avançado`);
              this.emit("gap", gapMs);
            }
          }
        }
        this.lastDataAt = now;
        this.bytes += buf.length;
        this.emit("data", buf);
      });
      child.on("error", (e) => {
        log("audio", `não consegui executar ffmpeg: ${errMsg(e)}`);
        resolve(-1);
      });
      child.on("close", (code) => {
        if (code !== 0 && !this.stopped && stderr.trim()) log("audio", `ffmpeg stderr: ${stderr.trim().split("\n").slice(-2).join(" | ")}`);
        resolve(code);
      });
    });
  }
}

/**
 * Entrega o PCM em quadros de 50 ms no ritmo de tempo real (com rajada de até 1 s),
 * e mantém o relógio de áudio (`audioMs`) = ms de áudio já entregues + base.
 */
export class Pacer extends EventEmitter {
  private queue: Buffer[] = [];
  private queued = 0;
  /** total de bytes já empurrados / já retirados da fila (para posicionar saltos do relógio) */
  private pushedTotal = 0;
  private takenTotal = 0;
  private jumps: { at: number; ms: number }[] = [];
  private timer: NodeJS.Timeout | null = null;
  private credit = 0;
  private last = Date.now();
  private paused = false;
  /** ms de áudio já emitidos (relógio de áudio, inclui a base) */
  audioMs: number;

  constructor(baseMs = 0, private maxBurstMs = 1000) {
    super();
    this.audioMs = baseMs;
  }

  start(): void {
    this.last = Date.now();
    this.timer = setInterval(() => this.tick(), FRAME_MS / 2);
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /**
   * Fonte ao vivo com lacuna: avança o relógio de áudio em `ms` quando o áudio já enfileirado
   * tiver sido entregue (os quadros seguintes ficam `ms` adiante, sem esperar a lacuna em tempo real).
   */
  pushJump(ms: number): void {
    if (ms > 0) this.jumps.push({ at: this.pushedTotal, ms });
  }

  private applyJumps(): void {
    while (this.jumps.length && this.jumps[0]!.at <= this.takenTotal) this.audioMs += this.jumps.shift()!.ms;
  }

  push(buf: Buffer): void {
    this.queue.push(buf);
    this.queued += buf.length;
    this.pushedTotal += buf.length;
    if (!this.paused && this.queued > 30_000 * BYTES_PER_MS) {
      this.paused = true;
      this.emit("backpressure", true);
    }
  }

  get queuedMs(): number {
    return this.queued / BYTES_PER_MS;
  }

  /** Um passo do relógio (público para testes). */
  tick(now = Date.now()): void {
    this.credit = Math.min(this.credit + (now - this.last), this.maxBurstMs);
    this.last = now;
    this.applyJumps();
    while (this.credit >= FRAME_MS && this.queued >= FRAME_BYTES) {
      this.applyJumps();
      const frame = this.take(FRAME_BYTES);
      this.credit -= FRAME_MS;
      const startMs = this.audioMs;
      this.audioMs += FRAME_MS;
      this.emit("frame", frame, startMs);
    }
    this.applyJumps();
    if (this.queued < FRAME_BYTES) this.credit = Math.min(this.credit, this.maxBurstMs / 2);
    if (this.paused && this.queued < 5_000 * BYTES_PER_MS) {
      this.paused = false;
      this.emit("backpressure", false);
    }
  }

  /** Esvazia o resto (menos de um quadro) preenchendo com silêncio, para fechar o último quadro. */
  flushRemainder(): void {
    if (this.queued > 0) {
      this.applyJumps();
      const rest = this.take(this.queued);
      const frame = Buffer.alloc(Math.ceil(rest.length / FRAME_BYTES) * FRAME_BYTES);
      rest.copy(frame);
      for (let off = 0; off < frame.length; off += FRAME_BYTES) {
        const startMs = this.audioMs;
        this.audioMs += FRAME_MS;
        this.emit("frame", frame.subarray(off, off + FRAME_BYTES), startMs);
      }
    }
  }

  private take(n: number): Buffer {
    const out = Buffer.allocUnsafe(n);
    let off = 0;
    while (off < n) {
      const head = this.queue[0]!;
      const need = n - off;
      if (head.length <= need) {
        head.copy(out, off);
        off += head.length;
        this.queue.shift();
      } else {
        head.copy(out, off, 0, need);
        this.queue[0] = head.subarray(need);
        off += need;
      }
    }
    this.queued -= n;
    this.takenTotal += n;
    return out;
  }
}

/** --dry-run: captura PCM por N segundos e conta bytes (não usa DB nem chaves). */
export async function dryRun(source: string, seconds: number, startS: number): Promise<boolean> {
  log("dry-run", `fonte: ${source}  (${seconds}s, início ${startS}s)`);
  const cap = new AudioCapture({ source, startS });
  const t0 = Date.now();
  const info = await cap.resolve();
  log("dry-run", `resolvido em ${((Date.now() - t0) / 1000).toFixed(1)}s: ${info.isLive ? "AO VIVO" : "gravado/arquivo"}${info.title ? ` — "${info.title}"` : ""}`);
  let first: number | null = null;
  cap.on("data", () => {
    first ??= Date.now() - t0;
  });
  const done = new Promise<void>((resolve) => {
    cap.once("end", () => resolve());
    cap.once("fatal", (e: Error) => {
      log("dry-run", `erro fatal: ${e.message}`);
      resolve();
    });
  });
  const tCapture = Date.now();
  await cap.start();
  await Promise.race([done, sleep(seconds * 1000)]);
  cap.stop();
  const elapsed = (Date.now() - tCapture) / 1000;
  const expected = seconds * SAMPLE_RATE * 2;
  const pcmSeconds = cap.bytes / (SAMPLE_RATE * 2);
  log("dry-run", `PCM capturado: ${cap.bytes} bytes = ${pcmSeconds.toFixed(2)}s de áudio em ${elapsed.toFixed(1)}s de relógio (esperado ~${expected} bytes); primeiro byte após ${first ?? "n/d"} ms`);
  const ok = cap.bytes > expected * 0.5;
  log("dry-run", ok ? "OK: captura de áudio funcionando" : "FALHA: pouco ou nenhum áudio capturado");
  return ok;
}
