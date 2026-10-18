// Mapeia o tempo da sessão do AssemblyAI (ms de áudio recebido pela sessão) para o relógio de áudio do debate.
// Quando o relógio dá um salto (lacuna de fonte ao vivo) no meio de uma sessão, o tempo da sessão
// não inclui a lacuna; âncoras por trecho contínuo corrigem isso.

export class ClockMap {
  private anchors: { sess: number; clock: number }[] = [];
  private sessSent = 0;
  private nextClock = Number.NaN;

  /** Nova sessão do AssemblyAI. */
  reset(): void {
    this.anchors = [];
    this.sessSent = 0;
    this.nextClock = Number.NaN;
  }

  /** Registra um quadro enviado à sessão: começa em `startMs` (relógio do debate) e dura `durMs`. */
  onFrame(startMs: number, durMs: number): void {
    if (this.anchors.length === 0 || Math.abs(startMs - this.nextClock) > 1) {
      this.anchors.push({ sess: this.sessSent, clock: startMs });
      if (this.anchors.length > 64) this.anchors.shift();
    }
    this.sessSent += durMs;
    this.nextClock = startMs + durMs;
  }

  /** Tempo da sessão (ms) → relógio do debate (ms). */
  toClock(sessMs: number): number {
    for (let i = this.anchors.length - 1; i >= 0; i--) {
      const a = this.anchors[i]!;
      if (a.sess <= sessMs) return a.clock + (sessMs - a.sess);
    }
    return this.anchors.length ? this.anchors[0]!.clock + (sessMs - this.anchors[0]!.sess) : sessMs;
  }
}

/** Fonte ao vivo: o relógio de áudio ao retomar = último valor + tempo de parede decorrido desde então. */
export function liveResumeMs(baseMs: number, heartbeatAgeMs: number | null | undefined, isLive: boolean): number {
  if (!isLive || baseMs <= 0 || heartbeatAgeMs == null || !Number.isFinite(heartbeatAgeMs)) return baseMs;
  const gap = Math.min(Math.max(0, heartbeatAgeMs), 12 * 3600_000);
  return baseMs + Math.round(gap);
}

/**
 * Vigia da conexão com o AssemblyAI: se passar `limitMs` de áudio enviado sem nenhum evento do servidor,
 * a conexão é considerada travada.
 */
export class StallWatchdog {
  private sinceEventMs = 0;
  constructor(private limitMs = 30_000) {}
  onAudio(ms: number): void {
    this.sinceEventMs += ms;
  }
  onEvent(): void {
    this.sinceEventMs = 0;
  }
  get stalled(): boolean {
    return this.sinceEventMs >= this.limitMs;
  }
  reset(): void {
    this.sinceEventMs = 0;
  }
}
