import { test } from "node:test";
import assert from "node:assert/strict";
import { buildSpeakerMaps, type Candidate, type Claim, type Quality, type Segment, type Verdict } from "@debate/shared";
import { computeHeadline, computeScoreboard, type CandidateScore, type MetricKey } from "./score";

const cands: Candidate[] = [
  { id: "lula", name: "Lula", color: "#c00" },
  { id: "bolsonaro", name: "Bolsonaro", color: "#00c" },
];
const maps = buildSpeakerMaps([]);

const close = (actual: number | null, expected: number, eps = 1e-6) => {
  assert.ok(actual != null && Math.abs(actual - expected) < eps, `esperado ~${expected}, veio ${actual}`);
};

const quality = (q: Partial<Quality> = {}): Quality => ({
  score: 5,
  answered_question: true,
  clarity: 5,
  evasion: 0,
  substance: 5,
  personal_attack: false,
  summary: "",
  question: "Qual é a sua proposta?",
  ...q,
});

let nextId = 1;
/** Fala de `durS` segundos atribuída a `who` (via override do editor). */
const seg = (who: string | null, durS: number, q: Partial<Quality> | null = {}, over: Partial<Segment> = {}): Segment => ({
  id: nextId++,
  speaker_label: null,
  speaker_override: who,
  speaker_ai: null,
  start_ms: 0,
  end_ms: durS * 1000,
  text: "",
  sentences: [],
  quality: q === null ? null : quality(q),
  analysis_status: q === null ? "pending" : "done",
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

const score = (segments: Segment[], claims: Claim[] = [], who = "lula"): CandidateScore =>
  computeScoreboard(cands, segments, claims, maps).find((s) => s.candidate.id === who)!;

// ---------- respostas diretas ----------

test("direct: evasiva sem resposta vs. direta, com pergunta", () => {
  // d = 0 → (0·60 + 60·50) / (60 + 60) = 25
  close(score([seg("lula", 60, { answered_question: false, evasion: 10 })]).metrics.direct.value, 25);
  // d = 100 → (100·60 + 3000) / 120 = 75
  close(score([seg("lula", 60, { answered_question: true, evasion: 0 })]).metrics.direct.value, 75);
});

test("direct: sem pergunta identificável conta só a evasão", () => {
  // evasion 4 → d = 60, mesmo com answered_question false → (3600 + 3000) / 120 = 55
  close(score([seg("lula", 60, { question: null, answered_question: false, evasion: 4 })]).metrics.direct.value, 55);
  close(score([seg("lula", 60, { question: "  ", answered_question: false, evasion: 4 })]).metrics.direct.value, 55);
});

test("direct: evasion malformado é tratado como 0", () => {
  const bad = (v: unknown) => score([seg("lula", 60, { question: null, evasion: v as number })]).metrics.direct.value;
  close(bad("muito"), 75);
  close(bad(NaN), 75);
  close(bad(undefined), 75);
});

// ---------- encolhimento ----------

test("encolhimento: uma fala evasiva curta não zera 'diretas'", () => {
  const v = score([seg("lula", 10, { answered_question: false, evasion: 10 })]).metrics.direct.value!;
  assert.ok(v > 0 && v < 50, `veio ${v}`);
  close(v, 3000 / 70);
});

test("encolhimento: com muito tempo de fala converge para a média crua", () => {
  const segs = Array.from({ length: 20 }, () => seg("lula", 60, { answered_question: false, evasion: 10 }));
  const v = score(segs).metrics.direct.value!;
  close(v, 3000 / 1260);
  assert.ok(v < 3);
});

test("encolhimento: substância e clareza usam o mesmo prior; durações limitadas a [3, 60]", () => {
  // 120 s contam como 60 s: (100·60 + 3000)/120 = 75
  const s = score([seg("lula", 120, { substance: 10, clarity: 10 })]);
  close(s.metrics.substance.value, 75);
  close(s.metrics.clarity.value, 75);
  // 1 s conta como 3 s: (0·3 + 3000)/63
  close(score([seg("lula", 1, { substance: 0 })]).metrics.substance.value, 3000 / 63);
});

test("respeito: puxa para 100; ataque pessoal reduz", () => {
  close(score([seg("lula", 60)]).metrics.respect.value, 100);
  // 100·(1 − 60/120) = 50
  close(score([seg("lula", 60, { personal_attack: true })]).metrics.respect.value, 50);
  // 100·(1 − 60/(600+60)) com 10 falas de 60 s, 1 com ataque
  const segs = [seg("lula", 60, { personal_attack: true }), ...Array.from({ length: 9 }, () => seg("lula", 60))];
  close(score(segs).metrics.respect.value, 100 * (1 - 60 / 660));
});

test("métrica sem falas fica null (o prior não cria nota do nada)", () => {
  const none = score([seg("bolsonaro", 30)]);
  for (const k of ["veracity", "direct", "substance", "clarity", "respect"] as MetricKey[]) {
    assert.equal(none.metrics[k].value, null, k);
    assert.equal(none.metrics[k].weight, 0, k);
  }
  assert.equal(none.overall, null);
  // fala ainda não avaliada
  const pending = score([seg("lula", 30, null)]);
  assert.equal(pending.metrics.direct.value, null);
  assert.equal(pending.metrics.veracity.value, null);
  assert.equal(pending.overall, null);
  // substância ausente (análises antigas): só ela fica null; n continua a contagem de falas
  const noSub = score([seg("lula", 30, { substance: undefined })]);
  assert.equal(noSub.metrics.substance.value, null);
  assert.equal(noSub.metrics.substance.n, 0);
  assert.equal(noSub.metrics.direct.n, 1);
  assert.equal(noSub.metrics.respect.n, 1);
});

// ---------- veracidade ----------

test("veracidade: prior com poucas checagens; sem_dados ignorado", () => {
  const s1 = seg("lula", 30);
  const one = score([s1], [claim(s1, "verdadeiro")]).metrics.veracity;
  close(one.value, (100 + 150) / 4);
  assert.equal(one.n, 1);
  const withNoData = score([s1], [claim(s1, "verdadeiro"), claim(s1, "sem_dados")]);
  close(withNoData.metrics.veracity.value, 62.5);
  assert.equal(withNoData.metrics.veracity.n, 1);
  assert.equal(withNoData.verdicts.sem_dados, 1);
  // falso conta como 2 checagens: (0 + 150)/(2 + 3)
  close(score([s1], [claim(s1, "falso")]).metrics.veracity.value, 30);
  // enganoso vale 0 e conta como 1,5: 150/4,5
  close(score([s1], [claim(s1, "enganoso")]).metrics.veracity.value, 150 / 4.5);
});

test("veracidade: sem checagem mas com fala avaliada mostra 50", () => {
  const v = score([seg("lula", 30)]).metrics.veracity;
  close(v.value, 50);
  assert.equal(v.n, 0);
});

test("veracidade: confiança baixa pesa menos que alta", () => {
  const s1 = seg("lula", 30);
  // falso com pouca confiança (0,25 · 2) + verdadeiro com certeza: Σcw = 1,5
  const lowFalse = score([s1], [claim(s1, "falso", { confidence: 0.25 }), claim(s1, "verdadeiro", { confidence: 1 })]);
  close(lowFalse.metrics.veracity.value, (100 + 150) / 4.5);
  const lowTrue = score([s1], [claim(s1, "verdadeiro", { confidence: 0.25 }), claim(s1, "falso", { confidence: 1 })]);
  close(lowTrue.metrics.veracity.value, (25 + 150) / 5.25);
  assert.ok(lowFalse.metrics.veracity.value! > lowTrue.metrics.veracity.value!);
  assert.equal(lowFalse.metrics.veracity.n, 2);
});

test("veracidade: confiança abaixo do mínimo vale 0,25; null e malformado valem 1", () => {
  const s1 = seg("lula", 30);
  const w = (confidence: unknown) => score([s1], [claim(s1, "verdadeiro", { confidence: confidence as number })]).metrics.veracity;
  // peso efetivo = 40·Σcw/(Σcw+3); com um verdadeiro, Σcw = cw
  close(w(0.05).weight, (40 * 0.25) / 3.25);
  close(w(0).weight, (40 * 0.25) / 3.25);
  close(w(0.5).weight, (40 * 0.5) / 3.5);
  close(w(null).weight, 10);
  close(w("alta").weight, 10);
  close(w(NaN).weight, 10);
  close(w(Infinity).weight, 10);
  close(w(7).weight, 10); // acima de 1 é limitado a 1
});

// ---------- peso efetivo ----------

test("peso efetivo: sem checagem a veracidade sai da nota e as demais são renormalizadas", () => {
  const s = score([seg("lula", 60, { answered_question: false, evasion: 10, substance: 10, clarity: 0 })]);
  assert.equal(s.metrics.veracity.weight, 0);
  close(s.metrics.veracity.value, 50);
  // direct 25, substance 75, clarity 25, respect 100
  const expected = (25 * 25 + 75 * 20 + 25 * 10 + 100 * 5) / 60;
  close(s.overall, expected);
  assert.equal(s.metrics.direct.weight, 25);
  assert.equal(s.metrics.respect.weight, 5);
});

test("peso efetivo: cresce com as checagens, rumo a 40", () => {
  const s1 = seg("lula", 30);
  const weightFor = (n: number) =>
    score([s1], Array.from({ length: n }, () => claim(s1, "verdadeiro"))).metrics.veracity.weight;
  close(weightFor(0), 0);
  close(weightFor(1), 10);
  close(weightFor(3), 20);
  close(weightFor(5), 25);
  close(weightFor(30), (40 * 30) / 33);
  assert.ok(weightFor(30) > 36 && weightFor(30) < 40);
  assert.ok(weightFor(1) < weightFor(2) && weightFor(2) < weightFor(5));
});

test("peso efetivo: só checagens, sem falas avaliadas, a nota é a veracidade", () => {
  const s1 = seg("lula", 30, null);
  const s = score([s1], [claim(s1, "verdadeiro")]);
  close(s.metrics.veracity.value, 62.5);
  close(s.overall, 62.5);
});

// ---------- slogan vs dados ----------

test("slogan vs dados: o vago fica abaixo do que ficaria na fórmula antiga e abaixo de quem traz dados", () => {
  // Vago: 6 falas de 60 s, evasão 8, não respondeu, substância 1, clareza 4, sem ataque, zero checagens.
  const vague = Array.from({ length: 6 }, () => seg("lula", 60, { answered_question: false, evasion: 8, substance: 1, clarity: 4 }));
  // Com dados: 6 falas de 60 s, evasão 1, respondeu, substância 8, clareza 8, 5 verdadeiras.
  const data = Array.from({ length: 6 }, () => seg("bolsonaro", 60, { answered_question: true, evasion: 1, substance: 8, clarity: 8 }));
  const claims = Array.from({ length: 5 }, () => claim(data[0], "verdadeiro"));
  const [a, b] = computeScoreboard(cands, [...vague, ...data], claims, maps);

  // Fórmula antiga (cru, sem encolhimento; veracidade 50 com peso 40):
  // direct = 0,5·0 + 0,5·0,2 = 10; substância 10; clareza 40; respeito 100
  const oldOverall = (50 * 40 + 10 * 25 + 10 * 20 + 40 * 10 + 100 * 5) / 100;
  close(oldOverall, 33.5);

  // Fórmula nova: encolhimento com 360 s de fala → (v·360 + 3000)/420
  const direct = (10 * 360 + 3000) / 420;
  const substance = (10 * 360 + 3000) / 420;
  const clarity = (40 * 360 + 3000) / 420;
  const newOverall = (direct * 25 + substance * 20 + clarity * 10 + 100 * 5) / 60;
  close(a.metrics.direct.value, direct);
  close(a.metrics.veracity.value, 50);
  assert.equal(a.metrics.veracity.weight, 0);
  close(a.overall, newOverall);
  assert.ok(a.overall! < oldOverall, `${a.overall} deveria ser < ${oldOverall}`);

  // Com dados: veracidade (500 + 150)/8 = 81,25 com peso 25
  const dDirect = (95 * 360 + 3000) / 420;
  const dSub = (80 * 360 + 3000) / 420;
  const dataOverall = (81.25 * 25 + dDirect * 25 + dSub * 20 + dSub * 10 + 100 * 5) / 85;
  close(b.metrics.veracity.value, 81.25);
  close(b.metrics.veracity.weight, 25);
  close(b.overall, dataOverall);
  assert.ok(b.overall! > a.overall!);
});

// ---------- dedupe, ocultas, erro, falantes ----------

test("dedupe: repetir a própria verdadeira não conta de novo; falsa conta; repetir a de outro conta", () => {
  const sa = seg("lula", 30);
  const sb = seg("lula", 30);
  const sc = seg("bolsonaro", 30);
  const orig = claim(sa, "verdadeiro");
  // própria verdadeira repetida: fora
  assert.equal(score([sa, sb], [orig, claim(sb, "verdadeiro", { duplicate_of: orig.id })]).metrics.veracity.n, 1);
  // própria falsa repetida: conta de novo
  const origF = claim(sa, "falso");
  const f = score([sa, sb], [origF, claim(sb, "falso", { duplicate_of: origF.id })]);
  assert.equal(f.metrics.veracity.n, 2);
  assert.equal(f.verdicts.falso, 2);
  // própria enganosa repetida: conta
  const origE = claim(sa, "enganoso");
  assert.equal(score([sa, sb], [origE, claim(sb, "enganoso", { duplicate_of: origE.id })]).metrics.veracity.n, 2);
  // repetir a verdadeira de outro: conta para quem repetiu
  const origB = claim(sc, "verdadeiro");
  const rep = claim(sb, "verdadeiro", { duplicate_of: origB.id });
  const [lula, bolsonaro] = computeScoreboard(cands, [sa, sb, sc], [origB, rep], maps);
  assert.equal(lula.metrics.veracity.n, 1);
  assert.equal(bolsonaro.metrics.veracity.n, 1);
  // original ausente: quem repetiu responde
  assert.equal(score([sb], [claim(sb, "verdadeiro", { duplicate_of: 99999 })]).metrics.veracity.n, 1);
});

test("checagem oculta, pendente ou com erro fica fora; erro é contado em failed", () => {
  const s1 = seg("lula", 30);
  const s = score(
    [s1],
    [
      claim(s1, "verdadeiro", { status: "hidden" }),
      claim(s1, "verdadeiro", { status: "error" }),
      claim(s1, "verdadeiro", { status: "pending", verdict: null }),
      claim(s1, "falso"),
    ],
  );
  assert.equal(s.metrics.veracity.n, 1);
  assert.equal(s.checked, 1);
  assert.equal(s.failed, 1);
  // original com erro/oculta: a repetição não é "duplicata da própria" e conta
  const origErr = claim(s1, "verdadeiro", { status: "error" });
  assert.equal(score([s1], [origErr, claim(s1, "verdadeiro", { duplicate_of: origErr.id })]).metrics.veracity.n, 1);
});

test("falas de mediador, jornalista, eleitor, outro, intervalo e falante null ficam fora", () => {
  const segs = [seg("mediador", 60), seg("jornalista", 60), seg("eleitor", 60), seg("outro", 60), seg("intervalo", 60), seg(null, 60), seg("lula", 30)];
  const m = computeScoreboard(cands, segs, [claim(segs[0], "falso")], maps);
  assert.equal(m[0].evaluated, 1);
  assert.equal(m[0].speakMs, 30_000);
  assert.equal(m[0].metrics.veracity.n, 0);
  assert.equal(m[1].evaluated, 0);
  assert.equal(m[1].speakMs, 0);
});

test("falante vem do mapa de rótulos quando não há override", () => {
  const mp = buildSpeakerMaps([{ label: "A", person: "lula", source: "ai" }]);
  const s = seg(null, 30, {}, { speaker_label: "A" });
  assert.equal(computeScoreboard(cands, [s], [], mp)[0].evaluated, 1);
});

// ---------- manchete ----------

const segsFor = (who: string, n: number, q: Partial<Quality>) => Array.from({ length: n }, () => seg(who, 30, q));

test("computeHeadline: aguardando com menos de 3 falas avaliadas", () => {
  const segs = [...segsFor("lula", 2, {}), ...segsFor("bolsonaro", 5, { evasion: 9, substance: 0 })];
  assert.deepEqual(computeHeadline(computeScoreboard(cands, segs, [], maps)), { kind: "waiting" });
  // um só candidato com nota
  assert.deepEqual(computeHeadline(computeScoreboard(cands, segsFor("lula", 5, {}), [], maps)), { kind: "waiting" });
  assert.deepEqual(computeHeadline([]), { kind: "waiting" });
});

test("computeHeadline: debate parado (idle) vira pré-debate com o horário previsto", () => {
  const few = [...segsFor("lula", 2, {}), ...segsFor("bolsonaro", 5, {})];
  const sc = computeScoreboard(cands, few, [], maps);
  assert.deepEqual(computeHeadline(sc, "idle", "2026-10-24T23:00:00Z"), { kind: "pre", startsAt: "2026-10-24T23:00:00Z" });
  assert.deepEqual(computeHeadline([], "idle"), { kind: "pre", startsAt: null });
  // ao vivo continua "waiting"
  assert.deepEqual(computeHeadline(sc, "live", "2026-10-24T23:00:00Z"), { kind: "waiting" });
  // encerrado sem avaliações suficientes: nunca "avaliando as primeiras falas"
  assert.deepEqual(computeHeadline(sc, "ended"), { kind: "insufficient" });
  // idle com avaliações suficientes (ex.: reprocessamento) mostra o placar normalmente
  const same = [...segsFor("lula", 4, {}), ...segsFor("bolsonaro", 4, {})];
  assert.deepEqual(computeHeadline(computeScoreboard(cands, same, [], maps), "idle"), { kind: "tie" });
});

test("computeHeadline: empate técnico e liderança", () => {
  const same = [...segsFor("lula", 4, {}), ...segsFor("bolsonaro", 4, {})];
  assert.deepEqual(computeHeadline(computeScoreboard(cands, same, [], maps)), { kind: "tie" });

  const lead = [
    ...segsFor("lula", 6, { evasion: 0, substance: 9, clarity: 9 }),
    ...segsFor("bolsonaro", 6, { answered_question: false, evasion: 9, substance: 1, clarity: 3 }),
  ];
  const h = computeHeadline(computeScoreboard(cands, lead, [], maps));
  assert.equal(h.kind, "lead");
  if (h.kind === "lead") {
    assert.equal(h.leader.candidate.id, "lula");
    assert.ok(h.diff >= 3);
  }
});
