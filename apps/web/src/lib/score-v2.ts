import { VERDICT_LABEL, resolveSpeaker, type Candidate, type Claim, type ClaimReview, type Proposal, type Quality, type Segment, type SpeakerMaps, type Turn } from "@debate/shared";
import {
  VERACITY_K,
  VERACITY_PRIOR,
  VERACITY_WEIGHT_K,
  claimTruth,
  isEvaluated,
  num,
  wAdd,
  wAvg,
  type CandidateScore,
  type MetricDef,
  type MetricValue,
  type Weighted,
} from "./score";

/**
 * Placar da análise v2 (ver docs/analise-v2.md, seção 2). Mesma ideia da v1, mas a unidade é o
 * turno inteiro (resposta a uma pergunta) e não cada fala, e as checagens usam o veredito revisado.
 */

export type MetricKeyV2 = "veracity" | "direct" | "substance" | "proposals" | "clarity" | "respect";

export const METRICS_V2: MetricDef<MetricKeyV2>[] = [
  {
    key: "veracity",
    label: "Veracidade",
    weight: 35,
    unit: "checagem",
    help: "Média dos vereditos revisados: verdadeiro vale 1, impreciso 0,75, enganoso e falso 0, e mentira pesa mais na média: enganoso conta como 1,5 checagem e falso como 2. “Sem dados” fica de fora, e vereditos com pouca confiança pesam menos. Entram 3 “checagens fictícias” de nota 50, que puxam amostras pequenas para o meio. O peso dela na nota cresce com o número de checagens: quem não tem nenhuma aparece com 50, mas esse 50 não entra na nota.",
  },
  {
    key: "direct",
    label: "Respostas diretas",
    weight: 30,
    unit: "turno",
    help: "Só entram os turnos que respondem a uma pergunta. A nota é a fração das partes da pergunta que foram respondidas, reduzida pelo quanto o candidato fugiu do assunto (de 0 a 10). Responder só uma de duas partes, ou responder depois de desviar, rende menos. Turno sem pergunta não entra. Turnos pesam pela duração, de 5 s a 180 s, e 20 s fictícios de nota 50 puxam poucos turnos para o meio.",
  },
  {
    key: "substance",
    label: "Substância",
    weight: 10,
    unit: "turno",
    help: "Quanto o turno traz dados, propostas e fatos concretos em vez de slogans (nota de 0 a 10 vezes 10). Turnos pesam pela duração, de 5 s a 180 s, e 20 s fictícios de nota 50 puxam poucos turnos para o meio.",
  },
  {
    key: "proposals",
    label: "Propostas",
    weight: 10,
    unit: "proposta",
    help: "Cada proposta ou promessa ganha até 4 pontos: diz o que fazer, quanto ou qual a meta, como (ou de onde vem o dinheiro) e até quando. A nota é a média das propostas do candidato, com 2 propostas fictícias de nota 50. O peso na nota cresce com o número de propostas; quem não fez nenhuma fica sem esta nota, sem ser punido.",
  },
  {
    key: "clarity",
    label: "Clareza",
    weight: 10,
    unit: "turno",
    help: "Quão clara e compreensível foi a resposta (nota de 0 a 10 vezes 10). Turnos pesam pela duração, de 5 s a 180 s, e 20 s fictícios de nota 50 puxam poucos turnos para o meio.",
  },
  {
    key: "respect",
    label: "Respeito",
    weight: 5,
    unit: "turno",
    help: "100 menos a fração do tempo avaliado em turnos com ataque pessoal. Turnos pesam pela duração, de 5 s a 180 s, e 20 s fictícios sem ataque puxam poucos turnos para 100.",
  },
];

/** O que muda no método, da v1 para a v2 (modal "O que mudou"). */
export const METHOD_CHANGES: { title: string; body: string }[] = [
  {
    title: "Nota por resposta inteira",
    body: "Antes, cada pedaço de fala recebia uma nota. Agora o que o candidato diz em resposta a uma pergunta, do começo até a vez passar, vira um turno só e recebe uma nota. Uma resposta longa que demora a chegar ao ponto deixa de ser vista em pedaços soltos.",
  },
  {
    title: "A pergunta certa",
    body: "A pergunta é a de quem conduz o debate (mediador, jornalista ou eleitor), mesmo na réplica e na tréplica. Avisos de tempo e chamadas (“candidato, o senhor tem 2 minutos”) não contam como pergunta. Num confronto direto, a pergunta é a provocação do adversário. Sem nenhuma das duas, como nas considerações finais, o turno não entra em respostas diretas.",
  },
  {
    title: "Rubrica de evasão",
    body: "A evasão agora tem uma escala com nome: de 0 a 2 responde logo e direto; de 3 a 5 responde depois de desviar ou só em parte; de 6 a 8 fala de outro assunto e toca no tema de passagem; 9 e 10 não toca. Quando há evasão, a nota diz o tipo (contra-ataque, adiamento, troca de tema ou generalidade) e mostra o trecho que responde, ou que não respondeu.",
  },
  {
    title: "Propostas",
    body: "Promessas e propostas passam a ter nota própria, de 0 a 4: o quê, quanto ou meta, como (ou de onde vem o dinheiro) e prazo. Proposta vaga, sem número nem prazo, vale pouco; proposta que diz tudo isso vale muito.",
  },
  {
    title: "Checagens revisadas",
    body: "Cada checagem foi revisada: afirmações compostas são divididas em fatos, a explicação precisa sustentar o veredito, afirmações irmãs não podem se contradizer e veredito falso ou enganoso sem fonte vira “sem dados”. Quando o veredito muda, o cartão mostra o selo “revisado” e o motivo.",
  },
];

/* --------------------------------- parâmetros --------------------------------- */

/** Peso de cada turno: duração em segundos, limitada a [5, 180]. */
const MIN_WEIGHT_S = 5;
const MAX_WEIGHT_S = 180;
/** Segundos fictícios de nota 50 (respeito: de ataque zero) que encolhem poucos turnos. A v1 usa 60 s. */
export const TURN_PRIOR_W_S = 20;
/** Propostas fictícias de nota 50. */
export const PROPOSAL_PRIOR_N = 2;
const PROPOSAL_PRIOR_VALUE = 50;
/** Fração do peso de respostas diretas que um turno com pergunta do adversário carrega (a do mediador vale 1): no confronto a pergunta costuma ser retórica. */
export const ADVERSARY_DIRECT_SHARE = 0.5;

const weightOf = (def: MetricKeyV2) => METRICS_V2.find((m) => m.key === def)!.weight;

/** Peso do turno pela duração em segundos, limitado a [5, 180]. */
export function turnWeight(t: Pick<Turn, "start_ms" | "end_ms">): number {
  const dur = (t.end_ms - t.start_ms) / 1000;
  return Number.isFinite(dur) ? Math.min(MAX_WEIGHT_S, Math.max(MIN_WEIGHT_S, dur)) : MIN_WEIGHT_S;
}

/** Turno avaliado: concluído e com nota. */
export function isTurnEvaluated(t: Turn): t is Turn & { quality: NonNullable<Turn["quality"]> } {
  return t.status === "done" && !!t.quality;
}

/**
 * Quem pergunta, para a nota de respostas diretas: jornalista e eleitor valem como o mediador (só mudam
 * o rótulo); `nenhuma` (considerações finais, fala solta) fica fora; adversário continua adversário.
 * Turno antigo, sem `question_source`, conta como pergunta do mediador.
 */
export function questionKind(q: Pick<NonNullable<Turn["quality"]>, "question_source">): "mediador" | "adversario" | "nenhuma" {
  const s = q.question_source as string | undefined;
  if (s === "nenhuma") return "nenhuma";
  if (s === "adversario") return "adversario";
  return "mediador";
}

/**
 * Respostas diretas do turno (0–100): fração das partes da pergunta respondidas × (1 − evasão/10).
 * null quando o turno não tem pergunta (sem partes, ou `question_source` "nenhuma"): não entra na métrica.
 */
export function turnDirect(q: NonNullable<Turn["quality"]>): number | null {
  if (questionKind(q) === "nenhuma") return null;
  const parts = Array.isArray(q.question_parts) ? q.question_parts.length : 0;
  if (parts === 0) return null;
  const answered = num(q.parts_answered, 0, parts) ?? 0;
  const evasion = num(q.evasion, 0, 10) ?? 0;
  return (answered / parts) * (1 - evasion / 10) * 100;
}

/* ------------------------------ checagens revisadas ------------------------------ */

/** Veredito conhecido? (a revisão vem de um modelo: um valor fora da lista não pode chegar ao selo.) */
const isVerdict = (v: unknown): v is Claim["verdict"] & string => typeof v === "string" && v in VERDICT_LABEL;

/**
 * Troca o veredito, a explicação, as fontes e a confiança das checagens concluídas pelos da revisão.
 * Checagens sem revisão, as que não terminaram e as editadas pela redação (o editor vence) ficam como estão. `cache` mantém a identidade
 * dos objetos entre chamadas (os cartões da lista são memoizados): passe sempre o mesmo WeakMap
 * enquanto as revisões forem as mesmas.
 */
export function applyReviews(claims: Claim[], reviews: ClaimReview[], cache?: WeakMap<Claim, Claim>): Claim[] {
  if (reviews.length === 0) return claims;
  const byId = new Map(reviews.map((r) => [r.claim_id, r]));
  return claims.map((c) => {
    const r = byId.get(c.id);
    if (!r || c.status !== "done" || !c.verdict || c.edited_by_editor || !isVerdict(r.verdict)) return c;
    const hit = cache?.get(c);
    if (hit) return hit;
    const out: Claim = {
      ...c,
      verdict: r.verdict,
      explanation: typeof r.explanation === "string" ? r.explanation : c.explanation,
      sources: Array.isArray(r.sources) ? r.sources : c.sources,
      confidence: typeof r.confidence === "number" ? r.confidence : null,
    };
    cache?.set(c, out);
    return out;
  });
}

/* ------------------------------------ placar ------------------------------------ */

export interface CandidateScoreV2 extends CandidateScore {
  metrics: Record<MetricKeyV2, MetricValue>;
  /** Quantidade de turnos avaliados. */
  turns: number;
}

/**
 * Placar v2. Turnos `done` com `quality`; checagens com o veredito da revisão quando houver
 * (mesma regra de duplicadas e de confiança da v1, via `claimTruth`).
 *
 * - Respostas diretas: por turno com pergunta, `(partes respondidas / partes) · (1 − evasão/10) · 100`.
 * - Substância e clareza: nota · 10. Respeito: 100 · (1 − tempo com ataque / (tempo + P)).
 * - Turnos pesam pela duração [5 s, 180 s]; P = 20 s fictícios de nota 50 encolhem poucos turnos.
 * - Propostas: média de score/4 · 100 com 2 propostas fictícias de nota 50, peso efetivo 10 · n / (n + 2).
 *   Sem propostas, a métrica é null e sai da nota.
 * - Veracidade: como na v1, peso 35 · Σcw / (Σcw + 3).
 * - Nota final: média ponderada das métricas disponíveis.
 *
 * `segments` entra só para saber quem disse cada checagem (as checagens apontam para a fala, não para o
 * turno) e para o tempo de fala, que continua somando todas as falas do candidato.
 */
export function computeScoreboardV2(
  candidates: Candidate[],
  turns: Turn[],
  claims: Claim[],
  reviews: ClaimReview[],
  speakerMaps: SpeakerMaps,
  segments: Segment[],
): CandidateScoreV2[] {
  const segById = new Map(segments.map((s) => [s.id, s]));
  const effective = applyReviews(claims, reviews);

  return candidates.map((candidate) => {
    const direct: Weighted = { sum: 0, w: 0, n: 0 };
    let adversaryW = 0;
    const substance: Weighted = { sum: 0, w: 0, n: 0 };
    const clarity: Weighted = { sum: 0, w: 0, n: 0 };
    let attackW = 0;
    let totalW = 0;
    let evaluated = 0;
    let propSum = 0;
    let propN = 0;

    for (const t of turns) {
      if (t.person !== candidate.id || t.status !== "done") continue;
      if (Array.isArray(t.proposals)) {
        for (const p of t.proposals as (Proposal | null)[]) {
          const sc = num(p?.score, 0, 4);
          if (sc == null) continue;
          propSum += (sc / 4) * 100;
          propN++;
        }
      }
      if (!isTurnEvaluated(t)) continue;
      const q = t.quality;
      evaluated++;
      const w = turnWeight(t);
      const d = turnDirect(q);
      if (d != null) {
        wAdd(direct, d, w);
        if (questionKind(q) === "adversario") adversaryW += w;
      }
      const sub = num(q.substance, 0, 10);
      if (sub != null) wAdd(substance, sub * 10, w);
      const cl = num(q.clarity, 0, 10);
      if (cl != null) wAdd(clarity, cl * 10, w);
      totalW += w;
      if (q.personal_attack) attackW += w;
    }

    let speakMs = 0;
    for (const seg of segments) {
      if (resolveSpeaker(seg, speakerMaps) === candidate.id) speakMs += Math.max(0, seg.end_ms - seg.start_ms);
    }

    const { verdicts, truthSum, truthW, truthN, checked, failed } = claimTruth(effective, segById, speakerMaps, candidate.id);
    const veracity = truthN > 0 || evaluated > 0 ? (truthSum + VERACITY_K * VERACITY_PRIOR) / (truthW + VERACITY_K) : null;
    const directV = wAvg(direct, TURN_PRIOR_W_S);
    const substanceV = wAvg(substance, TURN_PRIOR_W_S);
    const clarityV = wAvg(clarity, TURN_PRIOR_W_S);
    const respect = totalW > 0 ? 100 * (1 - attackW / (totalW + TURN_PRIOR_W_S)) : null;
    const proposalsV = propN > 0 ? (propSum + PROPOSAL_PRIOR_N * PROPOSAL_PRIOR_VALUE) / (propN + PROPOSAL_PRIOR_N) : null;
    const fixedW = (key: MetricKeyV2, value: number | null) => (value == null ? 0 : weightOf(key));

    const metrics: Record<MetricKeyV2, MetricValue> = {
      veracity: { value: veracity, n: truthN, weight: veracity == null ? 0 : (weightOf("veracity") * truthW) / (truthW + VERACITY_WEIGHT_K) },
      // Peso cheio só com perguntas do mediador; as do adversário contam ADVERSARY_DIRECT_SHARE.
      direct: {
        value: directV,
        n: direct.n,
        weight: directV == null ? 0 : (weightOf("direct") * (direct.w - (1 - ADVERSARY_DIRECT_SHARE) * adversaryW)) / direct.w,
      },
      substance: { value: substanceV, n: substance.n, weight: fixedW("substance", substanceV) },
      proposals: { value: proposalsV, n: propN, weight: proposalsV == null ? 0 : (weightOf("proposals") * propN) / (propN + PROPOSAL_PRIOR_N) },
      clarity: { value: clarityV, n: clarity.n, weight: fixedW("clarity", clarityV) },
      respect: { value: respect, n: evaluated, weight: fixedW("respect", respect) },
    };

    let wsum = 0;
    let acc = 0;
    for (const m of METRICS_V2) {
      const { value, weight } = metrics[m.key];
      if (value == null || weight <= 0) continue;
      acc += value * weight;
      wsum += weight;
    }
    return { candidate, metrics, overall: wsum ? acc / wsum : null, speakMs, checked, failed, evaluated, verdicts, turns: evaluated };
  });
}

/* ------------------------------ "O que mudou" (v1 → v2) ------------------------------ */

/** Diferença de uma métrica entre as versões (null quando uma delas não tem valor, ou na métrica nova). */
export function metricDelta(v1: number | null | undefined, v2: number | null | undefined): number | null {
  return v1 == null || v2 == null ? null : v2 - v1;
}

/** Respostas diretas de uma fala na v1 (0–100), como em `computeScoreboard`. */
function segmentDirectV1(q: Quality): number {
  const evasion = num(q.evasion, 0, 10) ?? 0;
  const noEvasion = 1 - evasion / 10;
  const hasQuestion = typeof q.question === "string" && q.question.trim() !== "";
  return (hasQuestion ? 0.5 * (q.answered_question ? 1 : 0) + 0.5 * noEvasion : noEvasion) * 100;
}

/** Média da v1 nas falas do turno (ponderada pela duração, [3 s, 60 s]); null se nenhuma fala foi avaliada. */
export function turnDirectV1(turn: Pick<Turn, "segment_ids">, segById: Map<number, Segment>): number | null {
  let sum = 0;
  let w = 0;
  for (const id of turn.segment_ids) {
    const seg = segById.get(id);
    if (!seg || !isEvaluated(seg)) continue;
    const dur = (seg.end_ms - seg.start_ms) / 1000;
    const sw = Number.isFinite(dur) ? Math.min(60, Math.max(3, dur)) : 3;
    sum += segmentDirectV1(seg.quality) * sw;
    w += sw;
  }
  return w > 0 ? sum / w : null;
}

export interface DirectChange {
  turn: Turn & { quality: NonNullable<Turn["quality"]> };
  v1: number;
  v2: number;
  delta: number;
}

/** Os turnos com pergunta em que "respostas diretas" mais mudou da v1 para a v2 (maior diferença em pontos, para cima ou para baixo). */
export function biggestDirectChanges(turns: Turn[], segments: Segment[], limit = 5): DirectChange[] {
  const segById = new Map(segments.map((s) => [s.id, s]));
  const out: DirectChange[] = [];
  for (const t of turns) {
    if (!isTurnEvaluated(t)) continue;
    const v2 = turnDirect(t.quality);
    const v1 = turnDirectV1(t, segById);
    if (v2 == null || v1 == null) continue;
    out.push({ turn: t, v1, v2, delta: v2 - v1 });
  }
  out.sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta) || a.turn.start_ms - b.turn.start_ms);
  return out.slice(0, limit);
}

export interface VerdictChange {
  claim: Claim;
  review: ClaimReview;
}

/** Checagens cujo veredito mudou na revisão, na ordem do debate. */
export function changedVerdicts(claims: Claim[], reviews: ClaimReview[]): VerdictChange[] {
  const claimById = new Map(claims.map((c) => [c.id, c]));
  const out: VerdictChange[] = [];
  for (const r of reviews) {
    const c = claimById.get(r.claim_id);
    if (!c || !r.changed || c.edited_by_editor || c.status !== "done" || !c.verdict || !isVerdict(r.verdict) || c.verdict === r.verdict) continue;
    out.push({ claim: c, review: r });
  }
  return out.sort((a, b) => a.claim.start_ms - b.claim.start_ms || a.claim.id - b.claim.id);
}

export interface ProposalItem {
  proposal: Proposal;
  turn: Turn;
}

export interface CandidateProposals {
  candidate: Candidate;
  total: number;
  /** As mais concretas (maior nota primeiro), até `limit`. */
  concrete: ProposalItem[];
  /** As mais vagas (menor nota primeiro), até `limit`, sem repetir as de `concrete`. Vazio quando há `limit` propostas ou menos. */
  vague: ProposalItem[];
}

export function proposalsByCandidate(candidates: Candidate[], turns: Turn[], limit = 5): CandidateProposals[] {
  return candidates.map((candidate) => {
    const all: ProposalItem[] = [];
    for (const t of turns) {
      if (t.person !== candidate.id || t.status !== "done" || !Array.isArray(t.proposals)) continue;
      for (const proposal of t.proposals) if (proposal && typeof proposal === "object") all.push({ proposal, turn: t });
    }
    const sc = (i: ProposalItem) => num(i.proposal.score, 0, 4) ?? 0;
    const byConcrete = [...all].sort((a, b) => sc(b) - sc(a) || a.turn.start_ms - b.turn.start_ms);
    const concrete = byConcrete.slice(0, limit);
    const vague = byConcrete.slice(limit).reverse().slice(0, limit);
    return { candidate, total: all.length, concrete, vague };
  });
}
