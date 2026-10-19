// Pipeline de um debate: captura → pacer → AssemblyAI → segmentador → Postgres → análise.

import { AudioCapture, Pacer } from "./audio.ts";
import { Analyzer, CLAIM_DEADLINE_MS, SWEEP_EVERY_MS } from "./analysis.ts";
import { liveResumeMs } from "./clock.ts";
import { LIVE_V2_EVERY_MS, LiveV2 } from "./v2/live.ts";
import { nextSessionNo } from "./speakerLabels.ts";
import * as db from "./db.ts";
import { errMsg, log, sleep } from "./log.ts";
import { Segmenter, type SegmentDraft } from "./segmenter.ts";
import { ViewerPoller } from "./viewers.ts";
import { Transcriber, transcriberConfigFromEnv, type PartialEvent } from "./transcriber.ts";

export type RunOutcome = "ended" | "stopped" | "error";

export interface RunOptions {
  /** retoma de onde parou (live_audio_ms / último segmento) */
  resume: boolean;
  /** modo loop: ao acabar o vídeo gravado ou receber "stopping", marca o debate como ended */
  markEnded: boolean;
}

const MAX_LIVE_CHARS = 2500;
/** Prazo TOTAL do v2 ao vivo ao encerrar (volta final + avaliações em voo). */
const V2_FINAL_DRAIN_MS = 180_000;

export class DebateRun {
  readonly outcome: Promise<RunOutcome>;
  private resolveOutcome!: (o: RunOutcome) => void;
  private finishing = false;
  private stopMarksEnded = false;
  /** status que o debate deve ter para o UPDATE → 'ended' valer: 'stopping' (parada) ou 'live' (fim natural) */
  private endFrom: "stopping" | "live" = "stopping";

  private capture: AudioCapture | undefined;
  private viewers: ViewerPoller | undefined;
  private pacer: Pacer | undefined;
  private transcriber: Transcriber | undefined;
  private segmenter = new Segmenter();
  private analyzer: Analyzer;
  private v2: LiveV2;
  private partial: PartialEvent | null = null;
  private lastSpeaker: string | null = null;
  private insertChain: Promise<void> = Promise.resolve();
  private timers: NodeJS.Timeout[] = [];
  /** laço do v2 ao vivo: fica de pé durante o drain das checagens e só para depois dele */
  private v2Timer: NodeJS.Timeout | undefined;
  private lastLive = { text: "", speaker: null as string | null, audioMs: -1e9, at: 0 };
  private segCount = 0;
  /** quando a linha do debate foi lida (heartbeat_age_ms é relativo a esse instante) */
  private readonly fetchedAt = Date.now();

  constructor(private debate: db.DebateRow, private opts: RunOptions) {
    this.analyzer = new Analyzer(debate.id);
    this.v2 = new LiveV2(debate.id);
    this.outcome = new Promise<RunOutcome>((r) => (this.resolveOutcome = r));
  }

  private tag(msg: string): void {
    log(`run:${this.debate.slug}`, msg);
  }

  /** Pede encerramento limpo. `markEnded`: grava status ended no fim (só se o status ainda for 'stopping'). */
  requestStop(markEnded: boolean): void {
    this.stopMarksEnded = markEnded;
    this.endFrom = "stopping";
    void this.finish("stopped");
  }

  private stopV2Timer(): void {
    if (this.v2Timer) clearInterval(this.v2Timer);
    this.v2Timer = undefined;
  }

  /** Desmonta o que já foi criado (idempotente). */
  private teardown(): void {
    for (const t of this.timers) clearInterval(t);
    this.timers = [];
    this.stopV2Timer();
    this.viewers?.stop();
    this.capture?.stop();
    this.transcriber?.close();
    this.pacer?.stop();
  }

  /** Se o encerramento começou durante o start(), desmonta e avisa para sair. */
  private abortIfFinishing(): boolean {
    if (!this.finishing) return false;
    this.tag("encerramento pedido durante a inicialização; desmontando o que foi criado");
    this.teardown();
    return true;
  }

  async start(): Promise<void> {
    const d = this.debate;
    if (this.finishing) return;
    // timers primeiro (antes de qualquer await), para o finish() sempre conseguir limpá-los
    this.timers.push(
      setInterval(() => {
        if (this.pacer) this.handleDrafts(this.segmenter.tick(this.pacer.audioMs, this.partial !== null));
      }, 500),
      setInterval(() => void this.writeLive(false).catch((e) => this.tag(`live_text (descartado): ${errMsg(e)}`)), 1000),
      setInterval(() => void this.analyzer.sweep(), SWEEP_EVERY_MS),
    );
    this.v2Timer = setInterval(() => void this.v2.tick(), LIVE_V2_EVERY_MS); // v2 ao vivo: só age com debates.v2_live ligado
    void this.analyzer.sweep(); // recupera órfãos de uma execução anterior já no início
    void this.v2.tick();
    try {
      if (!d.source_url) throw new Error("debate sem source_url");
      if (!/^https?:\/\//i.test(d.source_url) && process.env.WORKER_ALLOW_LOCAL_SOURCE !== "1") {
        throw new Error("source_url do debate precisa ser http(s); arquivo local só pelo dry-run");
      }
      const baseResumeMs = this.opts.resume ? Math.max(d.live_audio_ms, await db.maxSegmentEndMs(d.id)) : 0;
      if (this.abortIfFinishing()) return;
      const prior = await db.existingSpeakerLabels(d.id);
      if (this.abortIfFinishing()) return;
      // com segmentos já gravados, esta execução usa uma sessão nova de rótulos ("2:A"...) para não misturar o speaker_map
      const firstSession = nextSessionNo(prior.labels, prior.hasSegments);

      this.capture = new AudioCapture({ source: d.source_url, startS: d.source_start_s, resumeMs: baseResumeMs });
      const info = await this.capture.resolve();
      if (this.abortIfFinishing()) return;
      this.tag(`fonte resolvida: ${info.isLive ? "AO VIVO" : "vídeo gravado/arquivo"}${info.title ? ` — "${info.title}"` : ""}`);
      if (info.isLive && info.isUrl && /youtube\.com|youtu\.be/i.test(d.source_url)) {
        this.viewers = new ViewerPoller(d.id, d.source_url, info.ytdlpExtra ?? []);
        this.viewers.start();
      }
      if (!info.isLive && baseResumeMs === 0 && d.offset_s === 0 && d.source_start_s > 0) {
        await db.setOffset(d.id, d.source_start_s);
        this.tag(`offset_s definido para ${d.source_start_s} (source_start_s)`);
        if (this.abortIfFinishing()) return;
      }

      const transcriber = (this.transcriber = new Transcriber(transcriberConfigFromEnv(), firstSession));
      transcriber.on("partial", (ev: PartialEvent) => {
        this.partial = ev.text ? ev : null;
        if (ev.speaker) this.lastSpeaker = ev.speaker;
      });
      transcriber.on("turn", (turn) => {
        this.partial = null;
        this.handleDrafts(this.segmenter.pushTurn(turn));
      });
      transcriber.on("disconnect", () => {
        this.partial = null; // o parcial da conexão que caiu não vale mais
        this.tag("conexão com o transcritor caiu; parcial descartado");
      });
      transcriber.on("fatal", (e: Error) => {
        this.tag(`transcritor falhou: ${e.message}`);
        void this.finish("error");
      });
      await transcriber.start();
      if (this.abortIfFinishing()) return;

      // Relógio de áudio: gravado retoma pela posição; AO VIVO avança pelo tempo de parede desde o último heartbeat.
      const age = d.heartbeat_age_ms == null ? null : d.heartbeat_age_ms + (Date.now() - this.fetchedAt);
      const resumeMs = liveResumeMs(baseResumeMs, age, info.isLive);
      this.tag(
        `relógio de áudio começa em ${resumeMs} ms${resumeMs !== baseResumeMs ? ` (retomada ao vivo: +${resumeMs - baseResumeMs} ms de lacuna desde o último heartbeat)` : ""}; sessão do diarizador ${firstSession}`,
      );

      const capture = this.capture;
      const pacer = (this.pacer = new Pacer(resumeMs));
      capture.on("fatal", (e: Error) => {
        this.tag(`captura falhou: ${e.message}`);
        void this.finish("error");
      });
      capture.on("end", () => void this.onCaptureEnd());
      capture.on("data", (b: Buffer) => pacer.push(b));
      capture.on("gap", (ms: number) => pacer.pushJump(ms)); // só fontes ao vivo
      pacer.on("backpressure", (on: boolean) => (on ? capture.pause() : capture.resume()));
      pacer.on("frame", (f: Buffer, startMs: number) => transcriber.sendAudio(f, startMs));
      pacer.start();
      await capture.start();
      if (this.abortIfFinishing()) return;
      this.tag("pipeline em andamento");
    } catch (e) {
      this.tag(`falha ao iniciar: ${errMsg(e)}`);
      if (this.finishing) this.teardown(); // erro causado pelo encerramento em andamento: garante que nada ficou de pé
      await this.finish("error");
    }
  }

  private async onCaptureEnd(): Promise<void> {
    if (this.finishing) return;
    // fonte gravada acabou: deixa o pacer entregar o que sobrou
    const t0 = Date.now();
    while (this.pacer && this.pacer.queuedMs >= 50 && Date.now() - t0 < 60_000 && !this.finishing) await sleep(100);
    if (this.finishing) return;
    this.pacer?.flushRemainder();
    await sleep(200);
    if (this.finishing) return;
    this.stopMarksEnded = this.opts.markEnded;
    this.endFrom = "live"; // fim natural: só vale se o status ainda é 'live'
    await this.finish("ended");
  }

  private handleDrafts(drafts: SegmentDraft[]): void {
    if (!drafts.length) return;
    this.insertChain = this.insertChain.then(async () => {
      for (const s of drafts) {
        try {
          const id = await db.insertSegment(this.debate.id, s);
          this.segCount++;
          this.tag(
            `segmento #${id} [${s.speaker ?? "?"}] ${(s.startMs / 1000).toFixed(1)}–${(s.endMs / 1000).toFixed(1)}s, ${s.wordCount} palavras, fechado por ${s.reason}${s.skipped ? " (curto → skipped)" : ""}`,
          );
          this.analyzer.submit(id, s.speaker, s.skipped, s.wordCount);
        } catch (e) {
          this.tag(`falha ao gravar segmento após retentativas (descartado): ${errMsg(e)}`);
        }
      }
    });
    void this.writeLive(true).catch(() => undefined);
  }

  private liveSnapshot(): { text: string; speaker: string | null } {
    const open = this.segmenter.peek();
    const parts = [open?.text, this.partial?.text].filter(Boolean) as string[];
    let text = parts.join(" ");
    if (text.length > MAX_LIVE_CHARS) text = "…" + text.slice(-MAX_LIVE_CHARS);
    return { text, speaker: this.partial?.speaker ?? open?.speaker ?? this.lastSpeaker };
  }

  /** live_text = tudo que ainda não virou segmento (segmento aberto + parcial). No máx. 1x/s. */
  private async writeLive(force: boolean): Promise<void> {
    if (!this.pacer) return;
    const now = Date.now();
    const snap = this.liveSnapshot();
    const changed = snap.text !== this.lastLive.text || snap.speaker !== this.lastLive.speaker;
    const stale = now - this.lastLive.at > 2000; // também carimba o heartbeat (usado para medir lacunas ao retomar)
    if (!force && !changed && !stale) return;
    if (now - this.lastLive.at < 900 && !force) return;
    this.lastLive = { text: snap.text, speaker: snap.speaker, audioMs: this.pacer.audioMs, at: now };
    await db.updateLive(this.debate.id, snap.text, snap.speaker, this.pacer.audioMs);
  }

  private async finish(kind: RunOutcome): Promise<void> {
    if (this.finishing) return;
    this.finishing = true;
    this.tag(`encerrando (${kind})…`);
    for (const t of this.timers) clearInterval(t);
    this.timers = [];
    this.viewers?.stop();
    let v2Done: Promise<boolean> = Promise.resolve(true);
    try {
      this.capture?.stop();
      if (kind !== "error") await this.transcriber?.terminate(8000);
      else this.transcriber?.close();
      this.pacer?.stop();
      this.handleDrafts(this.segmenter.flush());
      await this.insertChain;
      // Parar normal espera o prazo de cada afirmação: ao fim dele toda checagem já virou veredito ou 'error'
      // (sem isto, o debate encerrado mostraria "Verificando" para sempre).
      const drained = await this.analyzer.drain(kind === "error" ? 5_000 : CLAIM_DEADLINE_MS + 10_000);
      if (!drained) this.tag("algumas análises ainda pendentes ao encerrar");
      this.analyzer.close();
      // v2 ao vivo: o laço seguiu rodando durante o drain (as checagens que acabaram de sair foram revisadas). Agora para o laço e
      // faz a volta final, sem esperar: o markEnded vem antes e só depois se espera o v2, dentro do prazo total.
      // `final` (fecha o turno aberto e marca órfãos) só se o debate de fato terminou; parada por deploy/SIGTERM é volta normal.
      this.stopV2Timer();
      const debateEnded = kind === "ended" || (kind !== "error" && this.stopMarksEnded);
      v2Done = (kind === "error" ? this.v2.drain(5_000) : this.v2.finalize(V2_FINAL_DRAIN_MS, debateEnded)).catch(() => false);
      this.partial = null;
      if (this.pacer) await db.updateLive(this.debate.id, "", null, this.pacer.audioMs).catch(() => undefined);
      if (this.stopMarksEnded && kind !== "error") {
        const changed = await db.markEnded(this.debate.id, this.endFrom);
        this.tag(changed ? "status → ended" : `status não era '${this.endFrom}'; ended não gravado (o editor mudou o status)`);
      }
      if (!(await v2Done)) this.tag("algumas avaliações v2 ainda pendentes ao encerrar");
      this.v2.close();
      this.tag(`finalizado: ${this.segCount} segmento(s) gravado(s) nesta execução`);
    } catch (e) {
      this.tag(`erro ao encerrar: ${errMsg(e)}`);
    } finally {
      this.stopV2Timer();
      this.analyzer.close();
      this.v2.close();
      this.resolveOutcome(kind);
    }
  }
}
