import { test } from "node:test";
import assert from "node:assert/strict";
import {
  buildSpeakerMaps,
  type Candidate,
  type Claim,
  type ClaimReview,
  type Proposal,
  type Quality,
  type Segment,
  type Turn,
  type TurnQuality,
  type Verdict,
} from "@debate/shared";
import {
  METHOD_CHANGES,
  METRICS_V2,
  applyReviews,
  biggestDirectChanges,
  changedVerdicts,
  computeScoreboardV2,
  proposalsByCandidate,
  questionKind,
  turnDirect,
  type CandidateScoreV2,
} from "./score-v2";

const cands: Candidate[] = [
  { id: "lula", name: "Lula", color: "#c00" },
  { id: "flavio", name: "Flávio", color: "#00c" },
];
const maps = buildSpeakerMaps([]);

const close = (actual: number | null, expected: number, eps = 1e-6) => {
  assert.ok(actual != null && Math.abs(actual - expected) < eps, `esperado ~${expected}, veio ${actual}`);
};

let nextId = 1;

const tq = (q: Partial<TurnQuality> = {}): TurnQuality => ({
  question_source: "mediador",
  question_parts: ["segurança"],
  parts_answered: 1,
  answer_quote: "",
  evasion: 0,
  evasion_type: null,
  clarity: 5,
  substance: 5,
  personal_attack: false,
  summary: "",
  ...q,
});

/** Turno de `durS` segundos; `q === null` = ainda sem nota. */
const turn = (person: string, durS: number, q: Partial<TurnQuality> | null = {}, over: Partial<Turn> = {}): Turn => ({
  id: nextId++,
  person,
  segment_ids: [],
  start_ms: 0,
  end_ms: durS * 1000,
  question: "Pergunta?",
  quality: q === null ? null : tq(q),
  proposals: [],
  status: q === null ? "pending" : "done",
  rev: 1,
  ...over,
});

const proposal = (score: number): Proposal => ({ text: "p", quote: "p", what: true, how_much: false, how: false, when: false, score });

const seg = (who: string, durS = 10, over: Partial<Segment> = {}): Segment => ({
  id: nextId++,
  speaker_label: null,
  speaker_override: who,
  speaker_ai: null,
  start_ms: 0,
  end_ms: durS * 1000,
  text: "",
  sentences: [],
  quality: null,
  analysis_status: "pending",
  rev: 1,
  ...over,
});

const claim = (segment: Segment, verdict: Verdict, over: Partial<Claim> = {}): Claim => ({
  id: nextId++,
  segment_id: segment.id,
  start_ms: 0,
  quote: "",
  claim: "",
  duplicate_of: null,
  status: "done",
  verdict,
  explanation: null,
  sources: [],
  confidence: null,
  check_ms: null,
  edited_by_editor: false,
  rev: 1,
  ...over,
});

const review = (c: Claim, verdict: Verdict, over: Partial<ClaimReview> = {}): ClaimReview => ({
  claim_id: c.id,
  verdict,
  explanation: "revisada",
  sources: [],
  confidence: null,
  parts: [],
  changed: verdict !== c.verdict,
  reason: verdict !== c.verdict ? "motivo" : null,
  ...over,
});

const score = (turns: Turn[], claims: Claim[] = [], reviews: ClaimReview[] = [], segments: Segment[] = [], who = "lula"): CandidateScoreV2 =>
  computeScoreboardV2(cands, turns, claims, reviews, maps, segments).find((s) => s.candidate.id === who)!;

test("pesos da v2 somam 100", () => {
  assert.equal(METRICS_V2.reduce((a, m) => a + m.weight, 0), 100);
  assert.equal(METHOD_CHANGES.length, 5);
});

// ---------- respostas diretas ----------

test("direct: responde tudo e sem evasão vs. evasão alta", () => {
  // 20 s de turno, d = 100 → (100·20 + 20·50) / 40 = 75
  close(score([turn("lula", 20, { evasion: 0 })]).metrics.direct.value, 75);
  // evasão 10 derruba para 0 → (0 + 1000) / 40 = 25
  close(score([turn("lula", 20, { evasion: 10 })]).metrics.direct.value, 25);
});

test("direct: parte da pergunta respondida e evasão multiplicam", () => {
  // 1 de 2 partes e evasão 4: 0,5 · 0,6 · 100 = 30 → (30·20 + 1000) / 40 = 40
  const t = turn("lula", 20, { question_parts: ["a", "b"], parts_answered: 1, evasion: 4 });
  close(score([t]).metrics.direct.value, 40);
});

test("direct: turno sem pergunta não entra", () => {
  const s = score([turn("lula", 20, { question_parts: [], question_source: "nenhuma", parts_answered: 0, evasion: 10 })]);
  assert.equal(s.metrics.direct.value, null);
  assert.equal(s.metrics.direct.n, 0);
  assert.equal(s.metrics.direct.weight, 0);
  // os outros critérios do turno continuam valendo
  assert.equal(s.turns, 1);
  assert.ok(s.metrics.substance.value != null);
});

test("turnos pesam pela duração limitada a [5, 180] s", () => {
  // 1 s vira 5 s; 600 s vira 180 s
  const short = turn("lula", 1, { evasion: 10 }); // d = 0
  const long = turn("lula", 600, { evasion: 0 }); // d = 100
  // (0·5 + 100·180 + 20·50) / (5 + 180 + 20) = 19000 / 205
  close(score([short, long]).metrics.direct.value, 19000 / 205);
});

test("turno pendente não entra; turno de outro candidato também não", () => {
  const s = score([turn("lula", 20, null), turn("flavio", 20, { evasion: 0 })]);
  assert.equal(s.turns, 0);
  assert.equal(s.metrics.direct.value, null);
  assert.equal(s.overall, null);
});

// ---------- substância, clareza, respeito ----------

test("substância e clareza: nota · 10, encolhida para 50 com 20 s", () => {
  const s = score([turn("lula", 20, { substance: 10, clarity: 0 })]);
  close(s.metrics.substance.value, 75);
  close(s.metrics.clarity.value, 25);
});

test("respeito: ataque pessoal reduz pelo tempo, com prior de 20 s", () => {
  close(score([turn("lula", 20, { personal_attack: false })]).metrics.respect.value, 100);
  // 20 s de ataque em 20 s: 100·(1 − 20/40) = 50
  close(score([turn("lula", 20, { personal_attack: true })]).metrics.respect.value, 50);
});

// ---------- propostas ----------

test("propostas: média score/4 com 2 fictícias de 50 e peso 10·n/(n+2)", () => {
  const t = turn("lula", 20, {}, { proposals: [proposal(4), proposal(4)] });
  const s = score([t]);
  // n = 2: (100 + 100 + 2·50) / 4 = 75
  close(s.metrics.proposals.value, 75);
  assert.equal(s.metrics.proposals.n, 2);
  close(s.metrics.proposals.weight, 10 * (2 / 4));

  const one = score([turn("lula", 20, {}, { proposals: [proposal(0)] })]);
  close(one.metrics.proposals.value, (0 + 100) / 3);
  close(one.metrics.proposals.weight, 10 / 3);
});

test("propostas: sem propostas a métrica sai da nota", () => {
  const s = score([turn("lula", 20, {})]);
  assert.equal(s.metrics.proposals.value, null);
  assert.equal(s.metrics.proposals.weight, 0);
  // nota = média ponderada só das outras: direct 75 (30), substance 50 (10), clarity 50 (10), respect 100·(1−0)=100 (5) e veracidade 50 (peso 0)
  close(s.overall, (75 * 30 + 50 * 10 + 50 * 10 + 100 * 5) / 55);
});

test("propostas ficam fora do cálculo quando o turno não foi concluído", () => {
  const t = turn("lula", 20, null, { proposals: [proposal(4)] });
  assert.equal(score([t]).metrics.proposals.n, 0);
});

// ---------- veracidade com revisão ----------

test("a revisão substitui o veredito da checagem na veracidade", () => {
  const s1 = seg("lula");
  const c = claim(s1, "falso");
  const turns = [turn("lula", 20, {})];
  // v1: falso (0, conta como 2), confiança nula → (0 + 3·50) / (2 + 3) = 30
  close(score(turns, [c], [], [s1]).metrics.veracity.value, 30);
  // revisado para verdadeiro → (100 + 150) / 4 = 62,5
  const rev = score(turns, [c], [review(c, "verdadeiro")], [s1]);
  close(rev.metrics.veracity.value, 62.5);
  assert.equal(rev.verdicts.verdadeiro, 1);
  assert.equal(rev.verdicts.falso, 0);
  // a confiança também vem da revisão
  const lowConf = score(turns, [c], [review(c, "verdadeiro", { confidence: 0 })], [s1]);
  // cw = 0,25 → (0,25·100 + 150) / (0,25 + 3)
  close(lowConf.metrics.veracity.value, 175 / 3.25);
});

test("revisão para sem_dados tira a checagem da média, mas ela segue contada", () => {
  const s1 = seg("lula");
  const c = claim(s1, "falso");
  const s = score([turn("lula", 20, {})], [c], [review(c, "sem_dados")], [s1]);
  close(s.metrics.veracity.value, 50);
  assert.equal(s.metrics.veracity.n, 0);
  assert.equal(s.verdicts.sem_dados, 1);
});

test("applyReviews: só troca checagens concluídas e mantém identidade com cache", () => {
  const s1 = seg("lula");
  const done = claim(s1, "falso");
  const pending = claim(s1, "falso", { status: "pending", verdict: null });
  const cache = new WeakMap<Claim, Claim>();
  const reviews = [review(done, "impreciso"), review(pending, "verdadeiro")];
  const a = applyReviews([done, pending], reviews, cache);
  assert.equal(a[0].verdict, "impreciso");
  assert.equal(a[1], pending);
  const b = applyReviews([done, pending], reviews, cache);
  assert.equal(b[0], a[0]);
  assert.equal(done.verdict, "falso"); // original intacto
  const sameRef = [done];
  assert.equal(applyReviews(sameRef, [], cache), sameRef);
});

// ---------- tempo de fala e nota final ----------

test("tempo de fala soma todas as falas do candidato", () => {
  const segs = [seg("lula", 10), seg("lula", 5), seg("flavio", 7)];
  assert.equal(score([], [], [], segs).speakMs, 15_000);
  assert.equal(score([], [], [], segs, "flavio").speakMs, 7_000);
});

test("nota final é a média ponderada das métricas disponíveis", () => {
  const s = score([turn("lula", 20, { evasion: 0 }, { proposals: [proposal(4)] })]);
  const m = s.metrics;
  let acc = 0;
  let w = 0;
  for (const def of METRICS_V2) {
    const v = m[def.key];
    if (v.value == null || v.weight <= 0) continue;
    acc += v.value * v.weight;
    w += v.weight;
  }
  close(s.overall, acc / w);
});

// ---------- "o que mudou" ----------

test("biggestDirectChanges compara a média da v1 nas falas com a v2 do turno", () => {
  const q = (over: Partial<Quality>): Quality => ({
    score: 5,
    answered_question: true,
    clarity: 5,
    evasion: 0,
    substance: 5,
    personal_attack: false,
    summary: "",
    question: "Qual?",
    ...over,
  });
  const a = seg("lula", 10, { quality: q({ answered_question: true, evasion: 0 }), analysis_status: "done" }); // v1 = 100
  const b = seg("flavio", 10, { quality: q({ answered_question: true, evasion: 0 }), analysis_status: "done" });
  const tA = turn("lula", 10, { evasion: 8 }, { segment_ids: [a.id], start_ms: 0 }); // v2 = 20: delta −80
  const tB = turn("flavio", 10, { evasion: 0 }, { segment_ids: [b.id], start_ms: 1000 }); // v2 = 100: delta 0
  const tNo = turn("lula", 10, { question_parts: [], evasion: 9 }, { segment_ids: [a.id] }); // sem pergunta: fora
  const out = biggestDirectChanges([tB, tNo, tA], [a, b], 5);
  assert.equal(out.length, 2);
  assert.equal(out[0].turn, tA);
  close(out[0].v1, 100);
  close(out[0].v2, 20);
  close(out[0].delta, -80);
});

test("changedVerdicts lista só mudanças reais, na ordem do debate", () => {
  const s1 = seg("lula");
  const a = claim(s1, "falso", { start_ms: 2000 });
  const b = claim(s1, "verdadeiro", { start_ms: 1000 });
  const c = claim(s1, "verdadeiro", { start_ms: 3000 });
  const out = changedVerdicts([a, b, c], [review(a, "impreciso"), review(b, "enganoso"), review(c, "verdadeiro")]);
  assert.deepEqual(out.map((x) => x.claim.id), [b.id, a.id]);
});

test("proposalsByCandidate separa as mais concretas das mais vagas sem repetir", () => {
  const props = [4, 3, 3, 2, 1, 1, 0, 0, 4].map(proposal);
  const t = turn("lula", 20, {}, { proposals: props });
  const [lula, flavio] = proposalsByCandidate(cands, [t], 3);
  assert.equal(lula.total, 9);
  assert.deepEqual(lula.concrete.map((i) => i.proposal.score), [4, 4, 3]);
  assert.deepEqual(lula.vague.map((i) => i.proposal.score), [0, 0, 1]);
  assert.equal(flavio.total, 0);
  // com poucas propostas não há lista de vagas
  const [few] = proposalsByCandidate(cands, [turn("lula", 20, {}, { proposals: [proposal(1), proposal(2)] })], 3);
  assert.equal(few.vague.length, 0);
});

// ---------- robustez e editor ----------

test("applyReviews: checagem editada pela redação não é revisada (o editor vence)", () => {
  const s1 = seg("lula");
  const c = claim(s1, "falso", { edited_by_editor: true });
  const out = applyReviews([c], [review(c, "verdadeiro")]);
  assert.equal(out[0], c);
  const score1 = score([turn("lula", 20, {})], [c], [review(c, "verdadeiro")], [s1]);
  assert.equal(score1.verdicts.falso, 1);
  assert.equal(changedVerdicts([c], [review(c, "verdadeiro")]).length, 0);
});

test("applyReviews: revisão malformada não derruba nem troca o veredito", () => {
  const s1 = seg("lula");
  const c = claim(s1, "falso", { explanation: "v1" });
  const bad = { ...review(c, "verdadeiro"), verdict: "talvez", sources: null, explanation: null } as unknown as ClaimReview;
  assert.equal(applyReviews([c], [bad])[0], c);
  const partial = { ...review(c, "verdadeiro"), sources: null, explanation: null, confidence: undefined } as unknown as ClaimReview;
  const out = applyReviews([c], [partial])[0];
  assert.equal(out.verdict, "verdadeiro");
  assert.equal(out.explanation, "v1");
  assert.deepEqual(out.sources, []);
  assert.equal(out.confidence, null);
});

test("turnos e propostas malformados não quebram o placar", () => {
  const broken = turn("lula", 20, { question_parts: null as unknown as string[], substance: "x" as unknown as number, clarity: NaN });
  const noQuality = { ...turn("lula", 20, {}), quality: { evasion: undefined } as unknown as TurnQuality };
  const badProps = turn("lula", 20, {}, { proposals: [null, { score: "alto" }, undefined, proposal(4)] as unknown as Proposal[] });
  const notArray = turn("lula", 20, {}, { proposals: null as unknown as Proposal[] });
  const s = score([broken, noQuality, badProps, notArray]);
  assert.equal(s.metrics.proposals.n, 1);
  assert.ok(s.overall != null && Number.isFinite(s.overall));
  const [lula] = proposalsByCandidate(cands, [badProps, notArray]);
  assert.equal(lula.total, 2); // objetos entram (a tela trata o resto), null/undefined não
});

// ---------- v2 ao vivo e formatos de debate ----------

test("turno que não está done não entra (pendente, erro, obsoleto), nem com nota", () => {
  const ok = turn("lula", 20, { evasion: 0 });
  const extras = (["pending", "error", "obsolete"] as const).map((status) =>
    turn("lula", 20, { evasion: 10, substance: 0, clarity: 0, personal_attack: true }, { status, proposals: [proposal(4)] }),
  );
  const s = score([ok, ...extras]);
  assert.equal(s.turns, 1);
  close(s.metrics.direct.value, 75);
  close(s.metrics.respect.value, 100);
  assert.equal(s.metrics.proposals.n, 0);
  assert.equal(proposalsByCandidate(cands, extras)[0].total, 0);
  assert.equal(biggestDirectChanges(extras, []).length, 0);
});

test("jornalista e eleitor contam como mediador em respostas diretas; nenhuma fica de fora", () => {
  for (const src of ["mediador", "jornalista", "eleitor"] as const) {
    assert.equal(questionKind({ question_source: src }), "mediador");
    close(turnDirect(tq({ question_source: src, evasion: 0 })), 100);
  }
  assert.equal(questionKind({ question_source: "adversario" }), "adversario");
  close(turnDirect(tq({ question_source: "adversario", question_from: "flavio", evasion: 0 })), 100);
  // considerações finais: "nenhuma" fora de respostas diretas, mesmo que o modelo tenha deixado partes
  assert.equal(turnDirect(tq({ question_source: "nenhuma", question_parts: ["tema"], evasion: 9 })), null);
  const s = score([turn("lula", 20, { question_source: "nenhuma", question_parts: ["tema"], block: "consideracoes_finais" })]);
  assert.equal(s.metrics.direct.n, 0);
  assert.equal(s.turns, 1);
  // turno antigo, sem question_source, segue contando
  assert.ok(turnDirect({ ...tq(), question_source: undefined } as unknown as TurnQuality) != null);
});

test("placar com três candidatos e falas de jornalista e eleitor", () => {
  const three: Candidate[] = [...cands, { id: "ciro", name: "Ciro", color: "#0a0" }];
  const turns = [
    turn("lula", 20, { question_source: "jornalista", evasion: 0 }),
    turn("flavio", 20, { question_source: "eleitor", evasion: 10 }),
    turn("ciro", 20, { question_source: "adversario", question_from: "lula", evasion: 0 }),
  ];
  const segs = [seg("lula", 10), seg("flavio", 10), seg("ciro", 10), seg("jornalista", 30), seg("eleitor", 30), seg("mediador", 30)];
  const out = computeScoreboardV2(three, turns, [], [], maps, segs);
  assert.equal(out.length, 3);
  close(out[0].metrics.direct.value, 75);
  close(out[1].metrics.direct.value, 25);
  close(out[2].metrics.direct.value, 75);
  // quem pergunta nunca soma tempo de fala de candidato
  assert.deepEqual(out.map((o) => o.speakMs), [10_000, 10_000, 10_000]);
});

test("direct: pergunta do adversário vale metade do peso da métrica; a do mediador, peso cheio", () => {
  close(score([turn("lula", 20, { question_source: "mediador" })]).metrics.direct.weight, 30);
  const adv = score([turn("lula", 20, { question_source: "adversario" })]);
  close(adv.metrics.direct.value, 75);
  close(adv.metrics.direct.weight, 15);
  // 20 s do mediador + 60 s do adversário: 30 · (20 + 0,5·60) / 80
  close(score([turn("lula", 20, { question_source: "mediador" }), turn("lula", 60, { question_source: "adversario" })]).metrics.direct.weight, (30 * 50) / 80);
});
