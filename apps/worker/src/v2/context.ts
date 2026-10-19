// Análise v2: contexto de um turno (o que quem pergunta disse antes, as falas dos adversários e o texto do turno).
// Função pura. A PERGUNTA não é escolhida aqui: o modelo a identifica a partir destas linhas (docs/analise-v2.md, 1.2 e 4.2).

import { ASKER_ROLES, resolveSpeaker, type AskerRole, type Candidate, type SpeakerMaps } from "@debate/shared";
import { buildTurns, sortedSegments, type DraftTurn, type TurnSegment } from "./turns.ts";

/** Janela em que as falas de quem pergunta (e os turnos dos adversários) antes do turno ainda valem como contexto. */
export const MEDIATOR_WINDOW_MS = 6 * 60_000;
export const MEDIATOR_MAX_LINES = 8;
/** No máximo um turno por OUTRO candidato, e no máximo isto no total (os mais recentes). */
export const OPPONENT_MAX_LINES = 3;
/** Limite de caracteres de cada linha de contexto (quem pergunta e adversários). */
export const CONTEXT_LINE_MAX = 1200;
/** Acima disto o texto do turno perde o meio. */
export const TURN_TEXT_MAX = 12_000;

export interface AskerLine {
  start_ms: number;
  /** mediador, jornalista ou eleitor */
  role: AskerRole;
  text: string;
}

export interface OpponentLine {
  /** id do outro candidato */
  person: string;
  text: string;
}

export interface TurnContext {
  /** últimas falas de quem pergunta (mediador, jornalista, eleitor) antes do turno, em ordem cronológica, SEM filtro de tamanho */
  askerLines: AskerLine[];
  /** o último turno de cada OUTRO candidato que terminou antes deste, em ordem cronológica (até OPPONENT_MAX_LINES): contexto, não pergunta */
  opponentLines: OpponentLine[];
  /** texto completo do turno */
  text: string;
}

const join = (segs: readonly TurnSegment[]) => segs.map((s) => s.text.trim()).filter(Boolean).join(" ");

/** Mantém o começo (fala de quem pergunta: a pergunta costuma vir primeiro). */
function head(s: string, max: number): string {
  return s.length > max ? s.slice(0, max).trimEnd() + "…" : s;
}

/** Mantém o fim (fala do adversário: a provocação costuma vir por último). */
function tail(s: string, max: number): string {
  return s.length > max ? "…" + s.slice(s.length - max).trimStart() : s;
}

/** Texto longo demais: corta o meio e marca "[…]". */
export function clipMiddle(s: string, max = TURN_TEXT_MAX): string {
  if (s.length <= max) return s;
  const half = Math.floor((max - 7) / 2);
  return `${s.slice(0, half).trimEnd()} […] ${s.slice(s.length - half).trimStart()}`;
}

const isAsker = (p: string | null): p is AskerRole => p !== null && (ASKER_ROLES as readonly string[]).includes(p);

/**
 * `allTurns` (opcional) evita reagrupar as falas a cada turno quando quem chama já tem o agrupamento do debate.
 */
export function turnContext(
  turn: DraftTurn,
  allSegments: readonly TurnSegment[],
  maps: SpeakerMaps,
  candidates: readonly Candidate[],
  allTurns?: readonly DraftTurn[],
): TurnContext {
  const sorted = sortedSegments(allSegments);
  const byId = new Map(sorted.map((s) => [s.id, s]));

  const askerLines: AskerLine[] = [];
  for (const s of sorted) {
    if (s.start_ms >= turn.start_ms || s.start_ms < turn.start_ms - MEDIATOR_WINDOW_MS) continue;
    const role = resolveSpeaker(s, maps);
    if (!isAsker(role)) continue;
    const text = head(s.text.trim(), CONTEXT_LINE_MAX);
    if (text) askerLines.push({ start_ms: s.start_ms, role, text });
  }

  // último turno de cada outro candidato que terminou antes deste começar (e dentro da mesma janela), cronológico
  const lastByPerson = new Map<string, DraftTurn>();
  for (const t of allTurns ?? buildTurns(sorted, maps, candidates)) {
    if (t.person === turn.person || t.end_ms > turn.start_ms || t.end_ms < turn.start_ms - MEDIATOR_WINDOW_MS) continue;
    const cur = lastByPerson.get(t.person);
    if (!cur || t.end_ms >= cur.end_ms) lastByPerson.set(t.person, t);
  }
  const opponentLines: OpponentLine[] = [...lastByPerson.values()]
    .sort((a, b) => a.end_ms - b.end_ms || a.start_ms - b.start_ms)
    .map((t) => ({ person: t.person, text: join(t.segment_ids.map((id) => byId.get(id)).filter((x): x is TurnSegment => !!x)) }))
    .filter((l) => l.text)
    .slice(-OPPONENT_MAX_LINES)
    .map((l) => ({ person: l.person, text: tail(l.text, CONTEXT_LINE_MAX) }));

  const text = clipMiddle(join(turn.segment_ids.map((id) => byId.get(id)).filter((s): s is TurnSegment => !!s)));
  return { askerLines: askerLines.slice(-MEDIATOR_MAX_LINES), opponentLines, text };
}

// ---------- "pergunta atual" marcada pelo editor (docs/analise-v2.md, 4.3) ----------

/** O que a escolha da marca precisa de uma linha de `question_marks`. */
export interface MarkLike {
  id?: number;
  at_ms: number;
  question: string | null;
}

/**
 * A pergunta em vigor para um turno: o texto da ÚLTIMA marca com `at_ms <= turn.end_ms` (o editor costuma digitar enquanto
 * o candidato já responde). Marca sem texto ("voltar ao automático") ou nenhuma marca anterior → null.
 * Não depende da ordem do array: ordena por at_ms (empate pelo id).
 */
export function pickQuestionMark(marks: readonly MarkLike[], turnEndMs: number): string | null {
  let best: MarkLike | null = null;
  for (const m of marks) {
    if (m.at_ms > turnEndMs) continue;
    if (!best || m.at_ms > best.at_ms || (m.at_ms === best.at_ms && (m.id ?? 0) >= (best.id ?? 0))) best = m;
  }
  const q = best?.question?.trim();
  return q ? q : null;
}
