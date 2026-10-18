/**
 * Derivações da página pública ao vivo (puras, sem React): turnos de fala para a
 * transcrição, checagens visíveis por candidato e trechos de citação para destacar.
 *
 * Contrato de falantes: segmentos que resolvem para "intervalo" (comercial, vinheta,
 * chamada da emissora) nunca entram na transcrição, na linha do tempo nem em métrica.
 * "mediador"/"outro" aparecem na transcrição, mas nunca contam para candidatos.
 */
import { BREAK, resolveSpeaker, type Candidate, type SpeakerMaps, type Claim, type Segment } from "@debate/shared";

/** Duas falas seguidas da mesma pessoa viram um turno só se a pausa for menor que isto. */
const MERGE_GAP_MS = 25_000;

export interface Turn {
  /** Estável enquanto o primeiro segmento do turno não muda. */
  key: string;
  /** id do candidato | "mediador" | "outro" | null (falante ainda não identificado) */
  who: string | null;
  /** índice do candidato em `candidates`, ou -1 */
  cand: number;
  segs: Segment[];
  /** checagens visíveis de cada segmento (mesma ordem de `segs`) */
  claims: Claim[][];
  startMs: number;
  endMs: number;
}

export interface ClaimItem {
  claim: Claim;
  cand: number;
  candId: string;
}

export interface LiveData {
  /** em ordem cronológica */
  turns: Turn[];
  /** checagens visíveis (não ocultas, de fala de candidato), em ordem cronológica */
  claimItems: ClaimItem[];
  /** quem falou cada segmento (inclusive "intervalo") */
  whoBySeg: Map<number, string | null>;
  /** o trecho mais recente do vídeo é intervalo comercial */
  inBreak: boolean;
}

export function deriveLive(
  candidates: Candidate[],
  segments: Segment[],
  claims: Claim[],
  speakerMaps: SpeakerMaps,
): LiveData {
  const idx = new Map(candidates.map((c, i) => [c.id, i]));
  const whoBySeg = new Map<number, string | null>();
  for (const s of segments) whoBySeg.set(s.id, resolveSpeaker(s, speakerMaps));

  // Checagens por segmento: só de falas de candidato, nunca ocultas.
  const bySeg = new Map<number, Claim[]>();
  const claimItems: ClaimItem[] = [];
  for (const c of claims) {
    if (c.status === "hidden") continue;
    const who = whoBySeg.get(c.segment_id);
    const i = who != null ? idx.get(who) : undefined;
    if (i == null || who == null) continue;
    let list = bySeg.get(c.segment_id);
    if (!list) bySeg.set(c.segment_id, (list = []));
    list.push(c);
    claimItems.push({ claim: c, cand: i, candId: who });
  }

  const turns: Turn[] = [];
  let open: Turn | null = null;
  let last: Segment | null = null;
  for (const s of segments) {
    const who = whoBySeg.get(s.id) ?? null;
    last = s;
    if (who === BREAK) {
      open = null; // o intervalo encerra o turno; nada dele aparece
      continue;
    }
    if (!s.text.trim()) continue;
    const segClaims = bySeg.get(s.id) ?? EMPTY;
    if (open && open.who === who && s.start_ms - open.endMs < MERGE_GAP_MS) {
      open.segs.push(s);
      open.claims.push(segClaims);
      open.endMs = Math.max(open.endMs, s.end_ms);
      continue;
    }
    open = {
      key: `t${s.id}`,
      who,
      cand: who != null ? idx.get(who) ?? -1 : -1,
      segs: [s],
      claims: [segClaims],
      startMs: s.start_ms,
      endMs: s.end_ms,
    };
    turns.push(open);
  }

  const inBreak = last != null && whoBySeg.get(last.id) === BREAK;
  return { turns, claimItems, whoBySeg, inBreak };
}

const EMPTY: Claim[] = [];

/* ------------------------- destaque da citação no texto ------------------------- */

export interface TextPart {
  text: string;
  /** checagem cuja citação é este trecho */
  claim?: Claim;
}

function stripQuote(q: string): string {
  return q
    .trim()
    .replace(/^["“”'‘’«»\s]+|["“”'‘’«»\s.,;:!?…]+$/g, "")
    .trim();
}

/**
 * Divide o texto da fala em partes, marcando onde aparece a citação literal de cada
 * checagem (busca sem diferenciar maiúsculas). Sem correspondência, a fala fica inteira.
 */
export function splitByQuotes(text: string, claims: Claim[]): TextPart[] {
  if (claims.length === 0) return [{ text }];
  const lower = text.toLocaleLowerCase("pt-BR");
  // Só compara posições se a caixa baixa preservar o tamanho (quase sempre em pt-BR).
  if (lower.length !== text.length) return [{ text }];
  const ranges: { a: number; b: number; claim: Claim }[] = [];
  for (const c of claims) {
    const candidates = [stripQuote(c.quote)];
    const frag = candidates[0].split(/\s*(?:…|\.\.\.)\s*/)[0];
    if (frag && frag !== candidates[0] && frag.length >= 24) candidates.push(frag);
    for (const q of candidates) {
      if (q.length < 8) continue;
      const at = lower.indexOf(q.toLocaleLowerCase("pt-BR"));
      if (at >= 0) {
        ranges.push({ a: at, b: at + q.length, claim: c });
        break;
      }
    }
  }
  if (ranges.length === 0) return [{ text }];
  ranges.sort((x, y) => x.a - y.a);
  const parts: TextPart[] = [];
  let pos = 0;
  for (const r of ranges) {
    if (r.a < pos) continue; // sobreposta: fica a primeira
    if (r.a > pos) parts.push({ text: text.slice(pos, r.a) });
    parts.push({ text: text.slice(r.a, r.b), claim: r.claim });
    pos = r.b;
  }
  if (pos < text.length) parts.push({ text: text.slice(pos) });
  return parts;
}

/* ------------------------------- horário de Brasília ------------------------------- */

const WEEKDAYS = ["domingo", "segunda-feira", "terça-feira", "quarta-feira", "quinta-feira", "sexta-feira", "sábado"];
const MONTHS = ["janeiro", "fevereiro", "março", "abril", "maio", "junho", "julho", "agosto", "setembro", "outubro", "novembro", "dezembro"];
/** Brasília é UTC−3 o ano todo (sem horário de verão desde 2019). */
const BRT_OFFSET_MS = -3 * 3600_000;

export interface BrtParts {
  weekday: string;
  day: number;
  month: string;
  /** "20h" ou "20h30" */
  time: string;
  /** dia civil em Brasília, para comparar "hoje"/"amanhã" */
  dayKey: number;
  /** "24/10" */
  dayMonth: string;
}

/** Formata sem Intl (servidor e navegador dão exatamente o mesmo texto: sem divergência de hidratação). */
export function brtParts(ms: number): BrtParts {
  const d = new Date(ms + BRT_OFFSET_MS);
  const h = d.getUTCHours();
  const m = d.getUTCMinutes();
  return {
    weekday: WEEKDAYS[d.getUTCDay()],
    day: d.getUTCDate(),
    month: MONTHS[d.getUTCMonth()],
    time: m ? `${h}h${String(m).padStart(2, "0")}` : `${h}h`,
    dayKey: Math.floor((ms + BRT_OFFSET_MS) / 86_400_000),
    dayMonth: `${String(d.getUTCDate()).padStart(2, "0")}/${String(d.getUTCMonth() + 1).padStart(2, "0")}`,
  };
}

/**
 * Texto do placar antes do debate começar. Sem `now` (renderização no servidor/CDN e primeiro
 * render do cliente) assume "hoje", para não depender do relógio e não divergir na hidratação.
 * Horário já passado e debate ainda parado: "começa em breve".
 */
export function preDebateText(startsAt: string | null, now: number | null): string {
  const start = startsAt ? Date.parse(startsAt) : NaN;
  if (!Number.isFinite(start)) return "Pré-debate";
  if (now != null && start <= now) return "Pré-debate · começa em breve";
  const when = brtParts(start);
  if (now == null || brtParts(now).dayKey === when.dayKey) return `Pré-debate · começa às ${when.time}`;
  return `Pré-debate · ${when.dayMonth} às ${when.time}`;
}
