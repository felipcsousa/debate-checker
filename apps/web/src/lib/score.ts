import { resolveSpeaker, type Candidate, type Claim, type Quality, type Segment, type Verdict } from "@debate/shared";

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
    help: "Média dos vereditos das checagens: verdadeiro vale 1, impreciso 0,5, enganoso 0,25 e falso 0. “Sem dados” fica de fora.",
  },
  {
    key: "direct",
    label: "Respostas diretas",
    weight: 25,
    unit: "fala",
    help: "Por fala: metade pela resposta à pergunta feita e metade pela ausência de evasão.",
  },
  {
    key: "substance",
    label: "Substância",
    weight: 20,
    unit: "fala",
    help: "Quanto a fala traz dados, propostas e fatos concretos em vez de slogans (nota de 0 a 10 vezes 10).",
  },
  {
    key: "clarity",
    label: "Clareza",
    weight: 10,
    unit: "fala",
    help: "Quão clara e compreensível foi a fala (nota de 0 a 10 vezes 10).",
  },
  {
    key: "respect",
    label: "Respeito",
    weight: 5,
    unit: "fala",
    help: "100 menos a fração de falas com ataque pessoal.",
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

const avg = (xs: number[]): number | null => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);

export function isEvaluated(seg: Segment): seg is Segment & { quality: Quality } {
  return seg.analysis_status === "done" && !!seg.quality;
}

export function isCountedClaim(c: Claim): boolean {
  return c.status === "done" && !!c.verdict && c.duplicate_of == null;
}

/**
 * Placar calculado na leitura (corrigir o falante corrige o placar). Só segmentos
 * `done` com `quality`; só checagens `done`, não ocultas e não duplicadas.
 */
export function computeScoreboard(
  candidates: Candidate[],
  segments: Segment[],
  claims: Claim[],
  speakerMap: Map<string, string>,
  editorLabels?: ReadonlySet<string>,
): CandidateScore[] {
  const segById = new Map(segments.map((s) => [s.id, s]));
  return candidates.map((candidate) => {
    const direct: number[] = [];
    const substance: number[] = [];
    const clarity: number[] = [];
    let attacks = 0;
    let evaluated = 0;
    let speakMs = 0;

    for (const seg of segments) {
      // Só o próprio candidato: "mediador", "outro", "intervalo" e falante incerto (null) nunca contam.
      if (resolveSpeaker(seg, speakerMap, editorLabels) !== candidate.id) continue;
      speakMs += Math.max(0, seg.end_ms - seg.start_ms);
      if (!isEvaluated(seg)) continue;
      const q = seg.quality;
      evaluated++;
      const evasion = num(q.evasion, 0, 10);
      const d = 0.5 * (q.answered_question ? 1 : 0) + 0.5 * (1 - (evasion ?? 0) / 10);
      direct.push(d * 100);
      const sub = num(q.substance, 0, 10);
      if (sub != null) substance.push(sub * 10);
      const cl = num(q.clarity, 0, 10);
      if (cl != null) clarity.push(cl * 10);
      if (q.personal_attack) attacks++;
    }

    const verdicts = emptyVerdicts();
    const truth: number[] = [];
    let checked = 0;
    for (const c of claims) {
      if (c.status === "hidden" || !isCountedClaim(c)) continue;
      const seg = segById.get(c.segment_id);
      if (!seg || resolveSpeaker(seg, speakerMap, editorLabels) !== candidate.id) continue;
      verdicts[c.verdict!]++;
      checked++;
      const v = VERDICT_VALUE[c.verdict!];
      if (v != null) truth.push(v * 100);
    }

    const metrics: Record<MetricKey, MetricValue> = {
      veracity: { value: avg(truth), n: truth.length },
      direct: { value: avg(direct), n: direct.length },
      substance: { value: avg(substance), n: substance.length },
      clarity: { value: avg(clarity), n: clarity.length },
      respect: { value: evaluated ? 100 * (1 - attacks / evaluated) : null, n: evaluated },
    };

    let wsum = 0;
    let acc = 0;
    for (const m of METRICS) {
      const v = metrics[m.key].value;
      if (v == null) continue;
      acc += v * m.weight;
      wsum += m.weight;
    }
    return { candidate, metrics, overall: wsum ? acc / wsum : null, speakMs, checked, evaluated, verdicts };
  });
}

export type Headline =
  | { kind: "waiting" }
  | { kind: "tie" }
  | { kind: "lead"; leader: CandidateScore; diff: number };

/** Manchete do placar: quem lidera e por quantos pontos (diferença < 3 = empate técnico). */
export function computeHeadline(scores: CandidateScore[]): Headline {
  const ranked = scores.filter((s) => s.overall != null).sort((a, b) => b.overall! - a.overall!);
  if (ranked.length === 0) return { kind: "waiting" };
  if (ranked.length === 1) return { kind: "waiting" };
  // Compara as notas como são exibidas (arredondadas), para a manchete bater com a barra.
  const diff = Math.round(ranked[0].overall!) - Math.round(ranked[1].overall!);
  if (diff < 3) return { kind: "tie" };
  return { kind: "lead", leader: ranked[0], diff };
}
