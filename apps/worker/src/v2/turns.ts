// Análise v2: agrupa as falas (segments) em TURNOS, isto é, o que um candidato disse até a vez passar.
// Função pura (sem banco nem rede); ver docs/analise-v2.md, seção 1.1.

import { ASKER_ROLES, BREAK, resolveSpeaker, type Candidate, type SpeakerMaps } from "@debate/shared";

/** O mínimo que precisamos de um segmento (SegmentRow do banco satisfaz). */
export interface TurnSegment {
  id: number;
  speaker_label: string | null;
  speaker_override: string | null;
  speaker_ai: string | null;
  /** motivo da atribuição por fala da IA; não nulo = a IA já tentou (mesmo sem decidir) */
  speaker_ai_reason?: string | null;
  start_ms: number;
  end_ms: number;
  text: string;
}

export interface DraftTurn {
  /** id do candidato */
  person: string;
  segment_ids: number[];
  start_ms: number;
  end_ms: number;
}

/** Fala "de verdade": ≥ 12 palavras ou ≥ 6 s. Abaixo disso é interjeição ("Mentira!", "Tá certo."). */
export const REAL_SPEECH_WORDS = 12;
export const REAL_SPEECH_MS = 6000;
/** Silêncio maior que isto entre falas do mesmo candidato fecha o turno. */
export const TURN_GAP_MS = 30_000;

export function wordCount(text: string): number {
  const t = text.trim();
  return t ? t.split(/\s+/).length : 0;
}

/** Fala "de verdade" (≥ 12 palavras ou ≥ 6 s), em oposição a interjeição curta. */
export function isRealSpeech(seg: Pick<TurnSegment, "start_ms" | "end_ms" | "text">): boolean {
  return wordCount(seg.text) >= REAL_SPEECH_WORDS || seg.end_ms - seg.start_ms >= REAL_SPEECH_MS;
}

/** Segmentos em ordem cronológica (empate pelo id). Não altera o array recebido. */
export function sortedSegments<T extends Pick<TurnSegment, "id" | "start_ms">>(segments: readonly T[]): T[] {
  return [...segments].sort((a, b) => a.start_ms - b.start_ms || a.id - b.id);
}

/**
 * Agrupa as falas em turnos de candidatos.
 * - Ignora intervalo (BREAK) e falas sem falante, sem quebrar o turno em aberto (o silêncio > 30 s é que o fecha).
 * - Um turno é uma sequência de falas do MESMO candidato. Fecha quando o mediador (ou outra pessoa, ou o outro
 *   candidato) fala "de verdade", ou quando passa mais de 30 s de silêncio entre as falas do candidato.
 * - Interjeição curta de outra pessoa no meio não fecha o turno nem entra nele.
 * - Exceção deliberada: se o mediador (ou jornalista ou eleitor) falou (mesmo curto, ex.: "Candidato Flávio, 2 minutos") ou alguém falou de verdade
 *   depois da última fala do turno, a vez passou; então uma fala curta de candidato ("Sim.", "Vou vetar.") já abre o
 *   turno dele. Sem isso (nenhum turno aberto e ninguém passou a vez), fala curta de candidato é interjeição e não
 *   abre turno.
 */
export function buildTurns(segments: readonly TurnSegment[], maps: SpeakerMaps, candidates: readonly Candidate[]): DraftTurn[] {
  const ids = new Set(candidates.map((c) => c.id));
  const out: DraftTurn[] = [];
  // turno em aberto; mediatorSince = houve fala do mediador depois da última fala dele?
  const st: { cur: DraftTurn | null; mediatorSince: boolean } = { cur: null, mediatorSince: false };

  const close = () => {
    if (st.cur) out.push(st.cur);
    st.cur = null; // mediatorSince fica: a vez ainda está em aberto para quem falar a seguir
  };
  const open = (person: string, seg: TurnSegment) => {
    st.cur = { person, segment_ids: [seg.id], start_ms: seg.start_ms, end_ms: seg.end_ms };
    st.mediatorSince = false;
  };

  for (const seg of sortedSegments(segments)) {
    const person = resolveSpeaker(seg, maps);
    if (person === null || person === BREAK) continue;
    const real = isRealSpeech(seg);

    if (!ids.has(person)) {
      // mediador, jornalista, eleitor ou outra pessoa: fala de verdade fecha o turno; qualquer fala de quem pergunta passa a vez
      if (real) close();
      if (real || (ASKER_ROLES as readonly string[]).includes(person)) st.mediatorSince = true;
      continue;
    }

    const cur = st.cur;
    if (cur && cur.person === person) {
      if (seg.start_ms - cur.end_ms > TURN_GAP_MS) {
        close();
        open(person, seg);
      } else {
        cur.segment_ids.push(seg.id);
        cur.end_ms = Math.max(cur.end_ms, seg.end_ms);
        st.mediatorSince = false;
      }
      continue;
    }

    // candidato diferente do turno aberto (ou nenhum turno aberto): só assume a vez com fala de verdade ou depois de
    // alguém passar a palavra; senão é interjeição curta e é ignorada
    if (real || st.mediatorSince) {
      close();
      open(person, seg);
    }
  }
  close();
  return out;
}
