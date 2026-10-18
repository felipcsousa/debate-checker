import { resolveSpeaker, type Candidate, type SpeakerMaps, type Claim, type Quality, type Segment, type Verdict } from "@debate/shared";

export type MetricKey = "veracity" | "direct" | "substance" | "clarity" | "respect";

export interface MetricDef {
  key: MetricKey;
  label: string;
  weight: number;
  /** Unidade da base exibida sob o valor ("8 checagens", "12 falas"). */
  unit: "checagem" | "fala";
  help: string;
}

export const METRICS: MetricDef[] = [
  {
    key: "veracity",
    label: "Veracidade",
    weight: 40,
    unit: "checagem",
    help: "Média dos vereditos: verdadeiro vale 1, impreciso 0,5, enganoso 0,25 e falso 0. “Sem dados” fica de fora. Entram 3 “checagens fictícias” de nota 50, que puxam amostras pequenas para o meio; quem já falou e não tem checagem fica com 50. Repetir uma afirmação falsa ou enganosa que o próprio candidato já fez conta de novo; repetir uma verdadeira, não.",
  },
  {
    key: "direct",
    label: "Respostas diretas",
    weight: 25,
    unit: "fala",
    help: "Por fala: metade pela resposta à pergunta feita e metade pela ausência de evasão. Sem pergunta identificável, conta só a evasão. Falas pesam pela duração, de 3 s a 60 s.",
  },
  {
    key: "substance",
    label: "Substância",
    weight: 20,
    unit: "fala",
    help: "Quanto a fala traz dados, propostas e fatos concretos em vez de slogans (nota de 0 a 10 vezes 10). Falas pesam pela duração, de 3 s a 60 s.",
  },
  {
    key: "clarity",
    label: "Clareza",
    weight: 10,
    unit: "fala",
    help: "Quão clara e compreensível foi a fala (nota de 0 a 10 vezes 10). Falas pesam pela duração, de 3 s a 60 s.",
  },
  {
    key: "respect",
    label: "Respeito",
    weight: 5,
    unit: "fala",
    help: "100 menos a fração do tempo avaliado em falas com ataque pessoal. Falas pesam pela duração, de 3 s a 60 s.",
  },
];

export interface MetricValue {
  /** 0–100, ou null quando ainda não há base. */
  value: number | null;
  /** Quantidade de checagens/falas que entraram no cálculo. */
  n: number;
}

export interface CandidateScore {
  candidate: Candidate;
  metrics: Record<MetricKey, MetricValue>;
  /** Nota do debate (0–100), média ponderada das métricas disponíveis. */
  overall: number | null;
  /** Tempo de fala (todos os segmentos), em ms. */
  speakMs: number;
  checked: number;
  /** Checagens do candidato que terminaram em erro (não entram no cálculo). */
  failed: number;
  evaluated: number;
  verdicts: Record<Verdict, number>;
}

const VERDICT_VALUE: Record<Verdict, number | null> = {
  verdadeiro: 1,
  impreciso: 0.5,
  enganoso: 0.25,
  falso: 0,
  sem_dados: null,
};

const emptyVerdicts = (): Record<Verdict, number> => ({
  verdadeiro: 0,
  falso: 0,
  impreciso: 0,
  enganoso: 0,
  sem_dados: 0,
});

/** Número finito dentro do intervalo, ou null (dados do modelo podem vir malformados). */
function num(v: unknown, min: number, max: number): number | null {
  if (typeof v !== "number" || !Number.isFinite(v)) return null;
  return Math.min(max, Math.max(min, v));
}

/** Veracidade: média encolhida para a nota neutra, como se houvesse K checagens fictícias de nota PRIOR. */
const VERACITY_PRIOR = 50;
const VERACITY_K = 3;
/** Peso de cada fala nas métricas de qualidade: duração em segundos, limitada a [3, 60]. */
const MIN_WEIGHT_S = 3;
const MAX_WEIGHT_S = 60;
/** Mínimo de falas avaliadas de cada um dos dois primeiros para a manchete apontar líder/empate. */
const MIN_SEGMENTS = 3;

interface Weighted {
  sum: number;
  w: number;
  n: number;
}
const wAdd = (a: Weighted, v: number, w: number) => {
  a.sum += v * w;
  a.w += w;
  a.n++;
};
const wAvg = (a: Weighted): number | null => (a.w > 0 ? a.sum / a.w : null);

export function isEvaluated(seg: Segment): seg is Segment & { quality: Quality } {
  return seg.analysis_status === "done" && !!seg.quality;
}

/** Checagem pronta para contar (concluída, com veredito, não oculta). */
function isFinishedClaim(c: Claim): boolean {
  return c.status === "done" && !!c.verdict;
}

/**
 * Placar calculado na leitura (corrigir o falante corrige o placar). Só segmentos
 * `done` com `quality`; só checagens `done` e não ocultas. Duplicadas: repetir a
 * afirmação de outro falante conta como original; repetir a própria só conta de
 * novo se for falsa ou enganosa.
 */
export function computeScoreboard(
  candidates: Candidate[],
  segments: Segment[],
  claims: Claim[],
  speakerMaps: SpeakerMaps,
): CandidateScore[] {
  const segById = new Map(segments.map((s) => [s.id, s]));
  const claimById = new Map(claims.map((c) => [c.id, c]));

  /** A checagem entra na conta do falante `speaker`? */
  const counts = (c: Claim, speaker: string): boolean => {
    if (!isFinishedClaim(c)) return false;
    if (c.duplicate_of == null) return true;
    const orig = claimById.get(c.duplicate_of);
    const origSeg = orig && segById.get(orig.segment_id);
    // Original ausente, fora da conta (oculta, com erro) ou de outro falante: quem repetiu responde pela afirmação.
    if (!orig || !origSeg || !isFinishedClaim(orig) || resolveSpeaker(origSeg, speakerMaps) !== speaker) return true;
    return c.verdict === "falso" || c.verdict === "enganoso";
  };

  return candidates.map((candidate) => {
    const direct: Weighted = { sum: 0, w: 0, n: 0 };
    const substance: Weighted = { sum: 0, w: 0, n: 0 };
    const clarity: Weighted = { sum: 0, w: 0, n: 0 };
    let attackW = 0;
    let totalW = 0;
    let evaluated = 0;
    let speakMs = 0;

    for (const seg of segments) {
      // Só o próprio candidato: "mediador", "outro", "intervalo" e falante incerto (null) nunca contam.
      if (resolveSpeaker(seg, speakerMaps) !== candidate.id) continue;
      speakMs += Math.max(0, seg.end_ms - seg.start_ms);
      if (!isEvaluated(seg)) continue;
      const q = seg.quality;
      evaluated++;
      const dur = (seg.end_ms - seg.start_ms) / 1000;
      const w = Number.isFinite(dur) ? Math.min(MAX_WEIGHT_S, Math.max(MIN_WEIGHT_S, dur)) : MIN_WEIGHT_S;
      const evasion = num(q.evasion, 0, 10);
      const noEvasion = 1 - (evasion ?? 0) / 10;
      // Sem pergunta identificável não há o que "responder": só a evasão pesa.
      const hasQuestion = typeof q.question === "string" && q.question.trim() !== "";
      const d = hasQuestion ? 0.5 * (q.answered_question ? 1 : 0) + 0.5 * noEvasion : noEvasion;
      wAdd(direct, d * 100, w);
      const sub = num(q.substance, 0, 10);
      if (sub != null) wAdd(substance, sub * 10, w);
      const cl = num(q.clarity, 0, 10);
      if (cl != null) wAdd(clarity, cl * 10, w);
      totalW += w;
      if (q.personal_attack) attackW += w;
    }

    const verdicts = emptyVerdicts();
    let truthSum = 0;
    let truthN = 0;
    let checked = 0;
    let failed = 0;
    for (const c of claims) {
      if (c.status === "hidden") continue;
      const seg = segById.get(c.segment_id);
      if (!seg || resolveSpeaker(seg, speakerMaps) !== candidate.id) continue;
      if (c.status === "error") {
        failed++;
        continue;
      }
      if (!counts(c, candidate.id)) continue;
      verdicts[c.verdict!]++;
      checked++;
      const v = VERDICT_VALUE[c.verdict!];
      if (v != null) {
        truthSum += v * 100;
        truthN++;
      }
    }
    // Sem nenhuma checagem, quem falou fica na nota neutra; quem não falou continua "sem nota".
    const veracity = truthN > 0 || evaluated > 0 ? (truthSum + VERACITY_K * VERACITY_PRIOR) / (truthN + VERACITY_K) : null;

    const metrics: Record<MetricKey, MetricValue> = {
      veracity: { value: veracity, n: truthN },
      direct: { value: wAvg(direct), n: direct.n },
      substance: { value: wAvg(substance), n: substance.n },
      clarity: { value: wAvg(clarity), n: clarity.n },
      respect: { value: totalW > 0 ? 100 * (1 - attackW / totalW) : null, n: evaluated },
    };

    let wsum = 0;
    let acc = 0;
    for (const m of METRICS) {
      const v = metrics[m.key].value;
      if (v == null) continue;
      acc += v * m.weight;
      wsum += m.weight;
    }
    return { candidate, metrics, overall: wsum ? acc / wsum : null, speakMs, checked, failed, evaluated, verdicts };
  });
}

export type Headline =
  | { kind: "waiting" }
  | { kind: "tie" }
  | { kind: "lead"; leader: CandidateScore; diff: number };

/**
 * Manchete do placar: quem lidera e por quantos pontos. Precisa de 2+ candidatos com nota e de
 * ao menos MIN_SEGMENTS falas avaliadas nos dois primeiros; o limite de empate técnico é
 * max(3, 10 / raiz(n)), com n = menor número de falas avaliadas entre os dois.
 */
export function computeHeadline(scores: CandidateScore[]): Headline {
  const ranked = scores.filter((s) => s.overall != null).sort((a, b) => b.overall! - a.overall!);
  if (ranked.length < 2) return { kind: "waiting" };
  const [first, second] = ranked;
  const nMin = Math.min(first.evaluated, second.evaluated);
  if (nMin < MIN_SEGMENTS) return { kind: "waiting" };
  // Compara as notas como são exibidas (arredondadas), para a manchete bater com a barra.
  const diff = Math.round(first.overall!) - Math.round(second.overall!);
  if (diff < Math.max(3, 10 / Math.sqrt(nMin))) return { kind: "tie" };
  return { kind: "lead", leader: first, diff };
}
