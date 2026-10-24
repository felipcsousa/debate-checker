import { resolveSpeaker, type Candidate, type DebateStatus, type SpeakerMaps, type Claim, type Quality, type Segment, type Verdict } from "@debate/shared";

export type MetricKey = "veracity" | "direct" | "substance" | "clarity" | "respect";

export interface MetricDef<K extends string = MetricKey> {
  key: K;
  label: string;
  weight: number;
  /** Unidade da base exibida sob o valor ("8 checagens", "12 falas"; na v2, "turnos" e "propostas"). */
  unit: "checagem" | "fala" | "turno" | "proposta";
  help: string;
}

export const METRICS: MetricDef[] = [
  {
    key: "veracity",
    label: "Veracidade",
    weight: 40,
    unit: "checagem",
    help: "Média dos vereditos: verdadeiro vale 1, impreciso 0,75, enganoso e falso 0, e mentira pesa mais na média: enganoso conta como 1,5 checagem e falso como 2. “Sem dados” fica de fora, e vereditos com pouca confiança pesam menos. Entram 3 “checagens fictícias” de nota 50, que puxam amostras pequenas para o meio. O peso dela na nota cresce com o número de checagens: quem não tem nenhuma aparece com 50, mas esse 50 não entra na nota. Repetir uma afirmação falsa ou enganosa que o próprio candidato já fez conta de novo; repetir uma verdadeira, não.",
  },
  {
    key: "direct",
    label: "Respostas diretas",
    weight: 25,
    unit: "fala",
    help: "Por fala: metade pela resposta à pergunta feita e metade pela ausência de evasão. Sem pergunta identificável, conta só a evasão. Falas pesam pela duração, de 3 s a 60 s, e 60 s fictícios de nota 50 puxam poucas falas para o meio.",
  },
  {
    key: "substance",
    label: "Substância",
    weight: 20,
    unit: "fala",
    help: "Quanto a fala traz dados, propostas e fatos concretos em vez de slogans (nota de 0 a 10 vezes 10). Falas pesam pela duração, de 3 s a 60 s, e 60 s fictícios de nota 50 puxam poucas falas para o meio.",
  },
  {
    key: "clarity",
    label: "Clareza",
    weight: 10,
    unit: "fala",
    help: "Quão clara e compreensível foi a fala (nota de 0 a 10 vezes 10). Falas pesam pela duração, de 3 s a 60 s, e 60 s fictícios de nota 50 puxam poucas falas para o meio.",
  },
  {
    key: "respect",
    label: "Respeito",
    weight: 5,
    unit: "fala",
    help: "100 menos a fração do tempo avaliado em falas com ataque pessoal. Falas pesam pela duração, de 3 s a 60 s, e 60 s fictícios sem ataque puxam poucas falas para 100.",
  },
];

export interface MetricValue {
  /** 0–100, ou null quando ainda não há base. */
  value: number | null;
  /** Quantidade de checagens/falas que entraram no cálculo. */
  n: number;
  /** Peso efetivo na nota final (0 quando value é null; na veracidade, cai com poucas checagens). */
  weight: number;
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

export const VERDICT_VALUE: Record<Verdict, number | null> = {
  verdadeiro: 1,
  impreciso: 0.75,
  enganoso: 0,
  falso: 0,
  sem_dados: null,
};

/** Quantas checagens cada veredito vale na média: mentira pesa mais que verdade, e falso mais que enganoso. */
export const VERDICT_WEIGHT: Record<Verdict, number> = {
  verdadeiro: 1,
  impreciso: 1,
  enganoso: 1.5,
  falso: 2,
  sem_dados: 0,
};

export const emptyVerdicts = (): Record<Verdict, number> => ({
  verdadeiro: 0,
  falso: 0,
  impreciso: 0,
  enganoso: 0,
  sem_dados: 0,
});

/** Número finito dentro do intervalo, ou null (dados do modelo podem vir malformados). */
export function num(v: unknown, min: number, max: number): number | null {
  if (typeof v !== "number" || !Number.isFinite(v)) return null;
  return Math.min(max, Math.max(min, v));
}

/** Veracidade: média encolhida para a nota neutra, como se houvesse K checagens fictícias de nota PRIOR. */
export const VERACITY_PRIOR = 50;
export const VERACITY_K = 3;
/** Peso mínimo de uma checagem com confiança baixa (confiança nula = análises antigas, peso cheio). */
export const CONF_MIN_WEIGHT = 0.25;
/** Peso efetivo da veracidade na nota: base · r, com r = Σcw / (Σcw + VERACITY_WEIGHT_K). */
export const VERACITY_WEIGHT_K = 3;
/** Direct/substância/clareza/respeito: segundos fictícios de nota 50 (respeito: de ataque zero) que encolhem poucas falas. */
const METRIC_PRIOR_W_S = 60;
/** Peso de cada fala nas métricas de qualidade: duração em segundos, limitada a [3, 60]. */
const MIN_WEIGHT_S = 3;
const MAX_WEIGHT_S = 60;
/** Mínimo de falas avaliadas de cada um dos dois primeiros para a manchete apontar líder/empate. */
export const MIN_SEGMENTS = 3;

export interface Weighted {
  sum: number;
  w: number;
  n: number;
}
export const wAdd = (a: Weighted, v: number, w: number) => {
  a.sum += v * w;
  a.w += w;
  a.n++;
};
/** Média ponderada encolhida para 50; sem nenhuma fala (w = 0) continua null: o prior não cria nota do nada. */
export const wAvg = (a: Weighted, priorW = METRIC_PRIOR_W_S): number | null => (a.w > 0 ? (a.sum + priorW * 50) / (a.w + priorW) : null);

export function isEvaluated(seg: Segment): seg is Segment & { quality: Quality } {
  return seg.analysis_status === "done" && !!seg.quality;
}

/** Checagem pronta para contar (concluída, com veredito, não oculta). */
export function isFinishedClaim(c: Claim): boolean {
  return c.status === "done" && !!c.verdict;
}

export interface ClaimTruth {
  verdicts: Record<Verdict, number>;
  /** Σ cw·valor·100, Σ cw e quantidade de vereditos que entram na veracidade (sem "sem dados"). */
  truthSum: number;
  truthW: number;
  truthN: number;
  checked: number;
  failed: number;
}

/**
 * Parte da veracidade de um candidato: percorre as checagens dele, descarta ocultas, conta erros
 * e aplica a regra de duplicadas (repetir a afirmação de outro falante conta como original; repetir
 * a própria só conta de novo se for falsa ou enganosa). Compartilhada com o placar v2.
 */
export function claimTruth(claims: Claim[], segById: Map<number, Segment>, speakerMaps: SpeakerMaps, candidateId: string): ClaimTruth {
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

  const verdicts = emptyVerdicts();
  let truthSum = 0;
  let truthW = 0;
  let truthN = 0;
  let checked = 0;
  let failed = 0;
  for (const c of claims) {
    if (c.status === "hidden") continue;
    const seg = segById.get(c.segment_id);
    if (!seg || resolveSpeaker(seg, speakerMaps) !== candidateId) continue;
    if (c.status === "error") {
      failed++;
      continue;
    }
    if (!counts(c, candidateId)) continue;
    verdicts[c.verdict!]++;
    checked++;
    const v = VERDICT_VALUE[c.verdict!];
    if (v != null) {
      const conf = num(c.confidence, 0, 1);
      const cw = (conf == null ? 1 : Math.max(CONF_MIN_WEIGHT, conf)) * VERDICT_WEIGHT[c.verdict!];
      truthSum += cw * v * 100;
      truthW += cw;
      truthN++;
    }
  }
  return { verdicts, truthSum, truthW, truthN, checked, failed };
}

/**
 * Placar calculado na leitura (corrigir o falante corrige o placar). Só segmentos
 * `done` com `quality`; só checagens `done` e não ocultas. Duplicadas: repetir a
 * afirmação de outro falante conta como original; repetir a própria só conta de
 * novo se for falsa ou enganosa.
 *
 * Veracidade = (Σ cw·valor·100 + K·50) / (Σ cw + K), K = VERACITY_K, onde cw é a confiança do
 * veredito limitada a [CONF_MIN_WEIGHT, 1] (nula = 1). Seu peso na nota é 40·r, r = Σcw / (Σcw + VERACITY_WEIGHT_K):
 * sem checagem ela sai da nota e as outras métricas são renormalizadas. Racional: promessas não são
 * checáveis, então quem fala de propostas não é punido, mas quem não se expõe também não ganha nota
 * neutra cheia; substância e respostas diretas passam a decidir.
 * Direct, substância e clareza = (Σ v·w + P·50) / (Σ w + P); respeito = 100·(1 − ataque / (tempo + P)),
 * com P = METRIC_PRIOR_W_S. Sem nenhuma fala na métrica, o valor é null.
 */
export function computeScoreboard(
  candidates: Candidate[],
  segments: Segment[],
  claims: Claim[],
  speakerMaps: SpeakerMaps,
): CandidateScore[] {
  const segById = new Map(segments.map((s) => [s.id, s]));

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

    const { verdicts, truthSum, truthW, truthN, checked, failed } = claimTruth(claims, segById, speakerMaps, candidate.id);
    // Sem nenhuma checagem, quem falou exibe a nota neutra, mas ela não entra na nota final (peso 0).
    const veracity = truthN > 0 || evaluated > 0 ? (truthSum + VERACITY_K * VERACITY_PRIOR) / (truthW + VERACITY_K) : null;
    const base = (key: MetricKey) => METRICS.find((m) => m.key === key)!.weight;
    const fixedW = (key: MetricKey, value: number | null) => (value == null ? 0 : base(key));
    const directV = wAvg(direct);
    const substanceV = wAvg(substance);
    const clarityV = wAvg(clarity);
    const respect = totalW > 0 ? 100 * (1 - attackW / (totalW + METRIC_PRIOR_W_S)) : null;

    const metrics: Record<MetricKey, MetricValue> = {
      veracity: { value: veracity, n: truthN, weight: veracity == null ? 0 : (base("veracity") * truthW) / (truthW + VERACITY_WEIGHT_K) },
      direct: { value: directV, n: direct.n, weight: fixedW("direct", directV) },
      substance: { value: substanceV, n: substance.n, weight: fixedW("substance", substanceV) },
      clarity: { value: clarityV, n: clarity.n, weight: fixedW("clarity", clarityV) },
      respect: { value: respect, n: evaluated, weight: fixedW("respect", respect) },
    };

    let wsum = 0;
    let acc = 0;
    for (const m of METRICS) {
      const { value, weight } = metrics[m.key];
      if (value == null || weight <= 0) continue;
      acc += value * weight;
      wsum += weight;
    }
    return { candidate, metrics, overall: wsum ? acc / wsum : null, speakMs, checked, failed, evaluated, verdicts };
  });
}

export type Headline =
  /** debate ainda não começou (status "idle"): o horário previsto vem em `startsAt` */
  | { kind: "pre"; startsAt: string | null }
  /** ao vivo, mas sem falas avaliadas o bastante */
  | { kind: "waiting" }
  /** debate encerrado sem falas avaliadas o bastante para um placar */
  | { kind: "insufficient" }
  | { kind: "tie" }
  | { kind: "lead"; leader: CandidateScore; diff: number };

/**
 * Manchete do placar: quem lidera e por quantos pontos. Precisa de 2+ candidatos com nota e de
 * ao menos MIN_SEGMENTS falas avaliadas nos dois primeiros; o limite de empate técnico é
 * max(3, 10 / raiz(n)), com n = menor número de falas avaliadas entre os dois. Sem isso, a manchete
 * é "pre" se o debate está parado (idle), "insufficient" se já acabou ou "waiting" se está no ar.
 */
export function computeHeadline(scores: CandidateScore[], status?: DebateStatus, startsAt: string | null = null): Headline {
  const waiting: Headline = status === "idle" ? { kind: "pre", startsAt } : status === "ended" ? { kind: "insufficient" } : { kind: "waiting" };
  const ranked = scores.filter((s) => s.overall != null).sort((a, b) => b.overall! - a.overall!);
  if (ranked.length < 2) return waiting;
  const [first, second] = ranked;
  const nMin = Math.min(first.evaluated, second.evaluated);
  if (nMin < MIN_SEGMENTS) return waiting;
  // Compara as notas como são exibidas (arredondadas), para a manchete bater com a barra.
  const diff = Math.round(first.overall!) - Math.round(second.overall!);
  if (diff < Math.max(3, 10 / Math.sqrt(nMin))) return { kind: "tie" };
  return { kind: "lead", leader: first, diff };
}
