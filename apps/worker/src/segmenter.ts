// Montador de segmentos: lógica pura (sem I/O), testável.
// Recebe turnos fechados da transcrição e devolve segmentos prontos para gravar.

import type { Sentence } from "@debate/shared";

export interface Word {
  text: string;
  /** ms no relógio de áudio do debate */
  start: number;
  end: number;
  /** rótulo do diarizador para esta palavra (se houver) */
  speaker?: string | null;
}

export interface ClosedTurn {
  /** rótulo do diarizador do turno (null/"PENDING"/"UNKNOWN" = desconhecido) */
  speaker: string | null | undefined;
  words: Word[];
}

export type CloseReason = "speaker_change" | "silence" | "max_duration" | "flush";

export interface SegmentDraft {
  speaker: string | null;
  startMs: number;
  endMs: number;
  text: string;
  sentences: Sentence[];
  wordCount: number;
  /** poucas palavras: grava com analysis_status = 'skipped' */
  skipped: boolean;
  reason: CloseReason;
}

export interface SegmenterOptions {
  maxMs: number; // 45 s
  silenceMs: number; // 4 s
  minWords: number; // 12
  /** execução de palavras com rótulo diferente menor que isto é absorvida pelo trecho anterior */
  minRunWords: number;
  /** sem pontuação final por mais que isto: corta mesmo assim */
  hardMaxMs: number;
}

export const DEFAULT_SEGMENTER_OPTIONS: SegmenterOptions = {
  maxMs: 45_000,
  silenceMs: 4_000,
  minWords: 12,
  minRunWords: 3,
  hardMaxMs: 90_000,
};

const ABBREVIATIONS = new Set([
  "sr", "sra", "srs", "sras", "srta", "dr", "dra", "drs", "dras", "prof", "profa",
  "exmo", "exma", "av", "pág", "pag", "nº", "ltda", "vs", "st", "sta",
]);

export function normalizeSpeaker(s: string | null | undefined): string | null {
  if (s == null) return null;
  const t = s.trim();
  if (!t) return null;
  const u = t.toUpperCase();
  if (u === "PENDING" || u === "UNKNOWN" || u === "NONE" || u === "NULL") return null;
  return t;
}

/** A palavra termina uma frase (., ?, !, …), ignorando abreviações e iniciais. */
export function isSentenceEnd(text: string): boolean {
  const m = /^(.*?)([.?!…]+)["'”’)\]»]*$/u.exec(text.trim());
  if (!m) return false;
  const body = (m[1] ?? "").toLowerCase();
  const punct = m[2] ?? "";
  if (punct === "." && body) {
    if (ABBREVIATIONS.has(body)) return false;
    if (/^\p{Lu}$/u.test(m[1] ?? "")) return false; // inicial: "J."
  }
  return true;
}

export function buildSentences(words: Word[]): Sentence[] {
  const out: Sentence[] = [];
  let cur: Word[] = [];
  const flush = () => {
    if (!cur.length) return;
    out.push({
      i: out.length,
      start_ms: cur[0]!.start,
      end_ms: cur[cur.length - 1]!.end,
      text: cur.map((w) => w.text).join(" "),
    });
    cur = [];
  };
  for (const w of words) {
    cur.push(w);
    if (isSentenceEnd(w.text)) flush();
  }
  flush();
  return out;
}

interface Run {
  speaker: string | null;
  words: Word[];
}

/** Divide um turno em trechos por rótulo de palavra (troca de falante no meio do turno). */
export function splitRuns(turn: ClosedTurn, minRunWords: number): Run[] {
  const turnSpeaker = normalizeSpeaker(turn.speaker);
  const runs: Run[] = [];
  for (const w of turn.words) {
    const ws = normalizeSpeaker(w.speaker);
    const cur = runs[runs.length - 1];
    const speaker = ws ?? cur?.speaker ?? turnSpeaker;
    if (cur && cur.speaker === speaker) cur.words.push(w);
    else runs.push({ speaker, words: [w] });
  }
  // absorve trechos curtos (interjeições / rótulo errado de 1–2 palavras)
  const merged: Run[] = [];
  for (const r of runs) {
    const prev = merged[merged.length - 1];
    if (prev && r.words.length < minRunWords) prev.words.push(...r.words);
    else if (prev && prev.speaker === r.speaker) prev.words.push(...r.words);
    else merged.push({ speaker: r.speaker, words: [...r.words] });
  }
  // se o primeiro trecho é curto e o seguinte é longo, mantém (não há "anterior" para absorver)
  return merged;
}

interface Open {
  speaker: string | null;
  words: Word[];
}

export class Segmenter {
  private open: Open | null = null;
  readonly opts: SegmenterOptions;

  constructor(opts: Partial<SegmenterOptions> = {}) {
    this.opts = { ...DEFAULT_SEGMENTER_OPTIONS, ...opts };
  }

  /** Texto e rótulo do segmento ainda aberto (para o live_text). */
  peek(): { text: string; speaker: string | null } | null {
    if (!this.open) return null;
    return { text: this.open.words.map((w) => w.text).join(" "), speaker: this.open.speaker };
  }

  pushTurn(turn: ClosedTurn): SegmentDraft[] {
    const out: SegmentDraft[] = [];
    if (!turn.words.length) return out;
    for (const run of splitRuns(turn, this.opts.minRunWords)) {
      out.push(...this.pushRun(run));
    }
    return out;
  }

  /**
   * Chamada periódica com o relógio de áudio atual. Fecha o segmento por silêncio.
   * `speechActive` = há fala parcial em andamento (não fecha).
   */
  tick(nowMs: number, speechActive = false): SegmentDraft[] {
    if (!this.open || speechActive) return [];
    const last = this.open.words[this.open.words.length - 1]!;
    if (nowMs - last.end > this.opts.silenceMs) return [this.close("silence")];
    return [];
  }

  flush(): SegmentDraft[] {
    return this.open ? [this.close("flush")] : [];
  }

  private pushRun(run: Run): SegmentDraft[] {
    const out: SegmentDraft[] = [];
    if (this.open) {
      const compatible =
        run.speaker === null || this.open.speaker === null || run.speaker === this.open.speaker;
      const last = this.open.words[this.open.words.length - 1]!;
      const gap = run.words[0]!.start - last.end;
      if (!compatible) out.push(this.close("speaker_change"));
      else if (gap > this.opts.silenceMs) out.push(this.close("silence"));
    }
    if (!this.open) this.open = { speaker: run.speaker, words: [] };
    else if (this.open.speaker === null) this.open.speaker = run.speaker;
    this.open.words.push(...run.words);
    out.push(...this.enforceMax());
    return out;
  }

  private enforceMax(): SegmentDraft[] {
    const out: SegmentDraft[] = [];
    while (this.open) {
      const words = this.open.words;
      const duration = words[words.length - 1]!.end - words[0]!.start;
      if (duration <= this.opts.maxMs) break;
      let idx = -1;
      for (let i = words.length - 1; i >= 0; i--) {
        if (isSentenceEnd(words[i]!.text)) {
          idx = i;
          break;
        }
      }
      if (idx === -1) {
        if (duration > this.opts.hardMaxMs) {
          out.push(this.close("max_duration"));
          break;
        }
        break; // espera chegar uma frase completa
      }
      if (idx === words.length - 1) {
        out.push(this.close("max_duration"));
        break;
      }
      const head = words.slice(0, idx + 1);
      const tail = words.slice(idx + 1);
      out.push(this.make(this.open.speaker, head, "max_duration"));
      this.open = { speaker: this.open.speaker, words: tail };
    }
    return out;
  }

  private close(reason: CloseReason): SegmentDraft {
    const o = this.open!;
    this.open = null;
    return this.make(o.speaker, o.words, reason);
  }

  private make(speaker: string | null, words: Word[], reason: CloseReason): SegmentDraft {
    return {
      speaker,
      startMs: words[0]!.start,
      endMs: words[words.length - 1]!.end,
      text: words.map((w) => w.text).join(" "),
      sentences: buildSentences(words),
      wordCount: words.length,
      skipped: words.length < this.opts.minWords,
      reason,
    };
  }
}
