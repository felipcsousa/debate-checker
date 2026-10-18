// Cliente WebSocket do AssemblyAI Universal Streaming (API v3).
// Doc: https://www.assemblyai.com/docs/streaming/getting-started/transcribe-streaming-audio
//      https://www.assemblyai.com/docs/streaming/streaming-diarization
//      https://www.assemblyai.com/docs/api-reference/streaming-api/streaming-api

import { EventEmitter } from "node:events";
import WebSocket from "ws";
import { z } from "zod";
import { ClockMap, StallWatchdog } from "./clock.ts";
import { errMsg, log, sleep } from "./log.ts";
import { prefixSpeaker } from "./speakerLabels.ts";
import { normalizeSpeaker, type ClosedTurn, type Word } from "./segmenter.ts";

export interface TranscriberConfig {
  apiKey: string;
  /** padrão: universal-3-6-pro (32 idiomas, inclui pt; suporta speaker_labels) */
  speechModel: string;
  /** ex.: ["pt"]. Vazio = sem direcionamento (code-switching automático) */
  languageCodes: string[];
  maxSpeakers: number | null;
  endpoint: string;
  /** ms de áudio enviado sem nenhum evento do servidor até reconectar (padrão 30000) */
  stallMs: number;
}

export function transcriberConfigFromEnv(env = process.env): TranscriberConfig {
  const key = env.ASSEMBLYAI_API_KEY;
  if (!key) throw new Error("ASSEMBLYAI_API_KEY não definida");
  const langs = (env.ASSEMBLYAI_LANGUAGE_CODES ?? "pt").split(",").map((s) => s.trim()).filter(Boolean);
  const ms = env.ASSEMBLYAI_MAX_SPEAKERS === undefined ? 5 : Number(env.ASSEMBLYAI_MAX_SPEAKERS);
  return {
    apiKey: key,
    speechModel: env.ASSEMBLYAI_SPEECH_MODEL || "universal-3-6-pro",
    languageCodes: langs,
    maxSpeakers: Number.isFinite(ms) && ms >= 1 ? Math.min(10, Math.floor(ms)) : null,
    endpoint: env.ASSEMBLYAI_ENDPOINT || "wss://streaming.assemblyai.com/v3/ws",
    stallMs: Number(env.ASSEMBLYAI_STALL_S) > 0 ? Number(env.ASSEMBLYAI_STALL_S) * 1000 : 90_000,
  };
}

const wordSchema = z.object({
  text: z.string(),
  start: z.number(),
  end: z.number(),
  word_is_final: z.boolean().optional(),
  speaker: z.string().nullish(),
});
const turnSchema = z.object({
  type: z.literal("Turn"),
  turn_order: z.number().optional(),
  end_of_turn: z.boolean(),
  turn_is_formatted: z.boolean().optional(),
  transcript: z.string().default(""),
  words: z.array(wordSchema).default([]),
  speaker_label: z.string().nullish(),
});

export interface PartialEvent {
  text: string;
  speaker: string | null;
}

const PING_EVERY_MS = 15_000;

/**
 * Emite: 'partial' (PartialEvent), 'turn' (ClosedTurn), 'disconnect' (conexão caiu; zere o parcial) e 'fatal'.
 * Rótulos de falante saem prefixados pela sessão do diarizador ("A" na 1ª; "2:A", "3:A"... depois).
 */
export class Transcriber extends EventEmitter {
  private ws: WebSocket | null = null;
  private ready = false;
  private closing = false;
  private terminated: (() => void) | null = null;
  /** sessões abertas por esta instância */
  private sessionNo = 0;
  private reconnecting = false;
  private dropped = 0;
  private useLang: boolean;
  private lastSpeaker: string | null = null;
  private lastEndMs = 0;
  private clock = new ClockMap();
  private watchdog: StallWatchdog;
  private pingTimer: NodeJS.Timeout | null = null;

  /** `firstSessionNo`: número de sessão do diarizador da 1ª conexão (>1 ao retomar um debate com segmentos). */
  constructor(private cfg: TranscriberConfig, private firstSessionNo = 1) {
    super();
    this.useLang = cfg.languageCodes.length > 0;
    this.watchdog = new StallWatchdog(cfg.stallMs);
  }

  /** número da sessão do diarizador em uso (base dos prefixos dos rótulos) */
  get diarizerSession(): number {
    return this.firstSessionNo + Math.max(0, this.sessionNo - 1);
  }

  private label(raw: string | null | undefined): string | null {
    return prefixSpeaker(normalizeSpeaker(raw), this.diarizerSession);
  }

  private stopPing(): void {
    if (this.pingTimer) clearInterval(this.pingTimer);
    this.pingTimer = null;
  }

  /** Conecta (com retentativas) e resolve quando chega o evento Begin. */
  async start(): Promise<void> {
    let lastErr: unknown;
    for (let attempt = 0; attempt < 4; attempt++) {
      if (this.closing) throw new Error("transcritor encerrado");
      try {
        await this.connectOnce();
        return;
      } catch (e) {
        lastErr = e;
        const m = errMsg(e);
        log("assemblyai", `falha ao conectar (${attempt + 1}/4): ${m}`);
        if (this.closing) break;
        if (/401|403|unauthor|invalid.*key/i.test(m)) break;
        // Se o servidor rejeitou o formato de language_codes, tenta sem direcionamento de idioma.
        if (this.useLang && /400|language/i.test(m)) {
          log("assemblyai", "retentando SEM language_codes (code-switching automático; pt é suportado)");
          this.useLang = false;
        }
        await sleep(1000 * 2 ** attempt);
      }
    }
    throw new Error(`AssemblyAI: não foi possível conectar — ${errMsg(lastErr)}`);
  }

  private buildUrl(): string {
    const p = new URLSearchParams();
    p.set("sample_rate", "16000");
    p.set("encoding", "pcm_s16le");
    p.set("speech_model", this.cfg.speechModel);
    p.set("speaker_labels", "true");
    if (this.cfg.maxSpeakers) p.set("max_speakers", String(this.cfg.maxSpeakers));
    if (this.useLang) p.set("language_codes", JSON.stringify(this.cfg.languageCodes));
    // Modelos "universal-streaming-*" só emitem turno final formatado com format_turns=true.
    if (this.formatTurns) p.set("format_turns", "true");
    return `${this.cfg.endpoint}?${p.toString()}`;
  }

  private get formatTurns(): boolean {
    return this.cfg.speechModel.startsWith("universal-streaming-");
  }

  private connectOnce(): Promise<void> {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(this.buildUrl(), { headers: { Authorization: this.cfg.apiKey } });
      let began = false;
      let settled = false;
      const fail = (e: Error) => {
        if (settled) return;
        settled = true;
        try {
          ws.terminate();
        } catch {
          /* ignore */
        }
        reject(e);
      };
      const timeout = setTimeout(() => fail(new Error("timeout aguardando Begin")), 15_000);
      ws.on("unexpected-response", (_req, res) => {
        let body = "";
        res.on("data", (d: Buffer) => (body += d.toString()));
        res.on("end", () => fail(new Error(`HTTP ${res.statusCode} ${body.slice(0, 300)}`)));
      });
      ws.on("error", (e) => {
        if (!began) fail(e);
        else log("assemblyai", `erro no WebSocket: ${errMsg(e)}`);
      });
      ws.on("message", (data) => {
        let msg: any;
        try {
          msg = JSON.parse(data.toString());
        } catch {
          return;
        }
        if (msg.type === "Begin") {
          if (this.closing) return fail(new Error("transcritor encerrado durante a conexão"));
          began = true;
          settled = true;
          clearTimeout(timeout);
          this.ws = ws;
          this.ready = true;
          this.sessionNo++;
          this.clock.reset();
          this.watchdog.reset();
          this.lastSpeaker = null;
          this.stopPing();
          this.pingTimer = setInterval(() => {
            try {
              if (ws.readyState === WebSocket.OPEN) ws.ping();
            } catch {
              /* ignore */
            }
          }, PING_EVERY_MS);
          log("assemblyai", `sessão #${this.sessionNo} iniciada (diarizador: sessão ${this.diarizerSession}${this.diarizerSession > 1 ? `, rótulos prefixados "${this.diarizerSession}:"` : ""}) (id ${msg.id}); modelo ${msg.configuration?.model ?? this.cfg.speechModel}, speaker_labels=${msg.configuration?.speaker_labels}`);
          resolve();
          return;
        }
        if (ws === this.ws) this.watchdog.onEvent();
        this.onMessage(msg);
      });
      ws.on("close", (code, reason) => {
        clearTimeout(timeout);
        if (!began) return fail(new Error(`conexão fechada antes do Begin (código ${code} ${reason.toString()})`));
        if (ws !== this.ws) return; // sessão antiga já substituída
        this.ready = false;
        this.stopPing();
        this.emit("disconnect");
        this.terminated?.();
        if (!this.closing) {
          log("assemblyai", `conexão fechada inesperadamente (código ${code} ${reason.toString()})`);
          void this.reconnect();
        }
      });
    });
  }

  private async reconnect(): Promise<void> {
    if (this.reconnecting) return;
    this.reconnecting = true;
    try {
      for (let attempt = 0; attempt < 8 && !this.closing; attempt++) {
        await sleep(Math.min(15_000, 1000 * 2 ** attempt));
        try {
          await this.connectOnce();
          log("assemblyai", `reconectado. ATENÇÃO: novo diarizador — os rótulos de falante desta sessão vêm prefixados ("${this.diarizerSession}:A", "${this.diarizerSession}:B"...) e precisam ser mapeados no editor; ${this.dropped} quadros de áudio foram descartados.`);
          this.dropped = 0;
          return;
        } catch (e) {
          log("assemblyai", `reconexão ${attempt + 1}/8 falhou: ${errMsg(e)}`);
        }
      }
      if (!this.closing) this.emit("fatal", new Error("AssemblyAI: não foi possível reconectar"));
    } finally {
      this.reconnecting = false;
    }
  }

  /** Envia um quadro PCM. `startMs` = posição do quadro no relógio de áudio do debate. */
  sendAudio(frame: Buffer, startMs: number): void {
    if (!this.ready || !this.ws || this.ws.readyState !== WebSocket.OPEN) {
      this.dropped++;
      return;
    }
    const durMs = frame.length / 32; // PCM s16le mono 16 kHz
    this.clock.onFrame(startMs, durMs);
    this.watchdog.onAudio(durMs);
    if (this.watchdog.stalled) {
      log("assemblyai", `${(this.cfg.stallMs / 1000).toFixed(0)}s de áudio enviado sem nenhum evento do servidor; fechando e reconectando`);
      this.watchdog.reset();
      this.ready = false;
      this.ws.terminate(); // dispara 'close' → reconnect()
      return;
    }
    this.ws.send(frame, { binary: true });
  }

  private onMessage(msg: any): void {
    switch (msg.type) {
      case "Turn":
        this.onTurn(msg);
        break;
      case "Termination":
        log("assemblyai", `Termination: ${msg.audio_duration_seconds}s de áudio, ${msg.session_duration_seconds}s de sessão`);
        this.terminated?.();
        break;
      case "SpeakerRevision":
        log("assemblyai", `SpeakerRevision recebida (${msg.revisions?.length ?? 0} turnos) — ignorada nos segmentos já gravados`);
        break;
      case "Warning":
      case "Error":
        log("assemblyai", `${msg.type}: ${JSON.stringify(msg).slice(0, 300)}`);
        break;
      default:
        if (msg.error) log("assemblyai", `erro do servidor: ${JSON.stringify(msg).slice(0, 300)}`);
    }
  }

  private onTurn(raw: unknown): void {
    const parsed = turnSchema.safeParse(raw);
    if (!parsed.success) {
      log("assemblyai", `Turn inesperado: ${JSON.stringify(raw).slice(0, 200)}`);
      return;
    }
    const t = parsed.data;
    const base = this.clock.toClock(0);
    const words: Word[] = t.words.map((w) => ({ text: w.text, start: this.clock.toClock(w.start), end: this.clock.toClock(w.end), speaker: this.label(w.speaker) }));
    const turnSpeaker = this.label(t.speaker_label) ?? words.map((w) => w.speaker).filter(Boolean).pop() ?? null;

    if (!t.end_of_turn) {
      const text = (t.words.length ? t.words.map((w) => w.text).join(" ") : t.transcript).trim();
      if (turnSpeaker) this.lastSpeaker = turnSpeaker;
      const ev: PartialEvent = { text, speaker: turnSpeaker ?? this.lastSpeaker };
      this.emit("partial", ev);
      return;
    }
    if (this.formatTurns && !t.turn_is_formatted) return; // espera a versão formatada
    let finalWords = words;
    if (!finalWords.length && t.transcript.trim()) {
      const toks = t.transcript.trim().split(/\s+/);
      const start = Math.max(this.lastEndMs, base);
      const step = 300;
      finalWords = toks.map((text, i) => ({ text, start: start + i * step, end: start + (i + 1) * step - 20 }));
    }
    if (!finalWords.length) {
      this.emit("partial", { text: "", speaker: this.lastSpeaker } satisfies PartialEvent);
      return;
    }
    this.lastEndMs = finalWords[finalWords.length - 1]!.end;
    if (turnSpeaker) this.lastSpeaker = turnSpeaker;
    this.emit("turn", { speaker: turnSpeaker, words: finalWords } satisfies ClosedTurn);
  }

  /** Encerra pedindo o último turno final (Terminate) e esperando Termination. */
  async terminate(timeoutMs = 8000): Promise<void> {
    this.closing = true;
    this.stopPing();
    const ws = this.ws;
    if (!ws || ws.readyState !== WebSocket.OPEN) return;
    await new Promise<void>((resolve) => {
      const t = setTimeout(resolve, timeoutMs);
      this.terminated = () => {
        clearTimeout(t);
        resolve();
      };
      try {
        ws.send(JSON.stringify({ type: "Terminate" }));
      } catch {
        clearTimeout(t);
        resolve();
      }
    });
    try {
      ws.close();
    } catch {
      /* ignore */
    }
  }

  close(): void {
    this.closing = true;
    this.stopPing();
    try {
      this.ws?.terminate();
    } catch {
      /* ignore */
    }
  }
}
