import { resolveSpeaker, type Candidate, type Claim, type Segment, type Verdict } from "@debate/shared";

export interface CandidateScore {
  candidate: Candidate;
  avg: number | null;
  evaluated: number;
  verdicts: Record<Verdict, number>;
  checked: number;
}

const EMPTY = (): Record<Verdict, number> => ({
  verdadeiro: 0,
  falso: 0,
  impreciso: 0,
  enganoso: 0,
  sem_dados: 0,
});

/**
 * Placar calculado na leitura (corrigir o falante corrige o placar).
 * Duplicadas e ocultas não contam; só checagens concluídas (done) com veredito.
 */
export function computeScoreboard(
  candidates: Candidate[],
  segments: Segment[],
  claims: Claim[],
  speakerMap: Map<string, string>,
): CandidateScore[] {
  const segById = new Map(segments.map((s) => [s.id, s]));
  return candidates.map((candidate) => {
    let sum = 0;
    let evaluated = 0;
    for (const seg of segments) {
      if (!seg.quality || seg.analysis_status !== "done") continue;
      if (resolveSpeaker(seg, speakerMap) !== candidate.id) continue;
      sum += seg.quality.score;
      evaluated++;
    }
    const verdicts = EMPTY();
    let checked = 0;
    for (const c of claims) {
      if (c.status !== "done" || !c.verdict || c.duplicate_of != null) continue;
      const seg = segById.get(c.segment_id);
      if (!seg || resolveSpeaker(seg, speakerMap) !== candidate.id) continue;
      verdicts[c.verdict]++;
      checked++;
    }
    return { candidate, avg: evaluated ? sum / evaluated : null, evaluated, verdicts, checked };
  });
}
