import { test } from "node:test";
import assert from "node:assert/strict";
import { buildSpeakerMaps } from "@debate/shared";
import { CANDS, MAPS, seg, words } from "./fixtures.ts";
import { buildTurns, isRealSpeech, type TurnSegment } from "./turns.ts";

test("isRealSpeech: 12 palavras ou 6 s", () => {
  assert.equal(isRealSpeech(seg("lula", 0, 2, words(11))), false);
  assert.equal(isRealSpeech(seg("lula", 0, 2, words(12))), true);
  assert.equal(isRealSpeech(seg("lula", 0, 6, words(3))), true);
  assert.equal(isRealSpeech(seg("lula", 0, 5.9, words(3))), false);
});

test("buildTurns: falas fatiadas do mesmo candidato viram 1 turno", () => {
  const segs = [seg("mediador", 0, 10), seg("lula", 12, 30, words(30), 101), seg("lula", 30.5, 50, words(30), 102), seg("lula", 51, 70, words(30), 103)];
  const t = buildTurns(segs, MAPS, CANDS);
  assert.equal(t.length, 1);
  assert.deepEqual(t[0], { person: "lula", segment_ids: [101, 102, 103], start_ms: 12_000, end_ms: 70_000 });
});

test("buildTurns: ordena por start_ms mesmo com a entrada embaralhada", () => {
  const a = seg("lula", 10, 30, words(30), 1);
  const b = seg("lula", 31, 50, words(30), 2);
  const t = buildTurns([b, a], MAPS, CANDS);
  assert.deepEqual(t[0]?.segment_ids, [1, 2]);
});

test("buildTurns: interjeição curta de outro não quebra o turno nem entra nele", () => {
  const segs = [
    seg("lula", 0, 20, words(40), 1),
    seg("flavio", 20, 22, "Mentira!", 2), // curta
    seg("mediador", 22, 23, "Respeite o tempo.", 3), // curta
    seg("lula", 24, 40, words(40), 4),
  ];
  const t = buildTurns(segs, MAPS, CANDS);
  assert.equal(t.length, 1);
  assert.deepEqual(t[0]?.segment_ids, [1, 4]);
});

test("buildTurns: fala longa do mediador quebra o turno", () => {
  const segs = [seg("lula", 0, 20, words(40), 1), seg("mediador", 21, 40, words(40), 2), seg("lula", 41, 60, words(40), 3)];
  const t = buildTurns(segs, MAPS, CANDS);
  assert.deepEqual(t.map((x) => x.segment_ids), [[1], [3]]);
});

test("buildTurns: fala de verdade do outro candidato quebra o turno (por palavras ou por duração)", () => {
  const porPalavras = buildTurns([seg("lula", 0, 20, words(40), 1), seg("flavio", 21, 23, words(15), 2)], MAPS, CANDS);
  assert.deepEqual(porPalavras.map((x) => [x.person, x.segment_ids]), [["lula", [1]], ["flavio", [2]]]);
  const porDuracao = buildTurns([seg("lula", 0, 20, words(40), 1), seg("flavio", 21, 28, words(3), 2)], MAPS, CANDS);
  assert.equal(porDuracao.length, 2);
});

test("buildTurns: silêncio maior que 30 s entre falas do candidato fecha o turno", () => {
  const segs = [seg("lula", 0, 20, words(40), 1), seg("lula", 50, 70, words(40), 2), seg("lula", 100.5, 120, words(40), 3)];
  const t = buildTurns(segs, MAPS, CANDS);
  // 20 → 50 = 30 s (não passa); 70 → 100,5 = 30,5 s (passa)
  assert.deepEqual(t.map((x) => x.segment_ids), [[1, 2], [3]]);
});

test("buildTurns: intervalo e falante nulo são ignorados sem quebrar o turno", () => {
  const segs = [seg("lula", 0, 20, words(40), 1), seg("intervalo", 21, 30, words(40), 2), seg(null, 30, 40, words(40), 3), seg("lula", 41, 60, words(40), 4)];
  const t = buildTurns(segs, MAPS, CANDS);
  assert.equal(t.length, 1);
  assert.deepEqual(t[0]?.segment_ids, [1, 4]);
});

test("buildTurns: só candidatos entram (mediador e 'outro' não viram turno)", () => {
  const segs = [seg("mediador", 0, 20, words(40)), seg("outro", 21, 40, words(40))];
  assert.deepEqual(buildTurns(segs, MAPS, CANDS), []);
});

test("buildTurns: depois de o mediador passar a palavra (mesmo curto), fala curta do outro candidato abre o turno dele", () => {
  const segs = [seg("lula", 0, 30, words(60), 1), seg("mediador", 31, 33, "Candidato Flávio, 2 minutos.", 2), seg("flavio", 34, 35, "Vou vetar.", 3)];
  const t = buildTurns(segs, MAPS, CANDS);
  assert.deepEqual(t.map((x) => [x.person, x.segment_ids]), [["lula", [1]], ["flavio", [3]]]);
});

test("buildTurns: resolve o falante pelo mapa de rótulos quando não há override", () => {
  const maps = buildSpeakerMaps([{ label: "A", person: "lula", source: "ai" }]);
  const s: TurnSegment = { id: 1, speaker_label: "A", speaker_override: null, speaker_ai: null, start_ms: 0, end_ms: 20_000, text: words(30) };
  assert.equal(buildTurns([s], maps, CANDS)[0]?.person, "lula");
});

test("buildTurns: fala curta de candidato sem ninguém ter passado a vez não abre turno", () => {
  const segs = [seg("flavio", 0, 2, "Boa noite.", 1), seg("lula", 3, 30, words(40), 2)];
  assert.deepEqual(buildTurns(segs, MAPS, CANDS).map((x) => x.segment_ids), [[2]]);
});

test("buildTurns: depois de uma pergunta longa do mediador, resposta curta ('Sim.') abre o turno", () => {
  const segs = [seg("mediador", 0, 20, words(40), 1), seg("lula", 21, 22, "Sim.", 2)];
  assert.deepEqual(buildTurns(segs, MAPS, CANDS).map((x) => [x.person, x.segment_ids]), [["lula", [2]]]);
});

test("buildTurns: interjeição curta do adversário no meio do turno do outro continua sendo ignorada", () => {
  const segs = [seg("mediador", 0, 20, words(40), 1), seg("lula", 21, 50, words(40), 2), seg("flavio", 51, 52, "Não é verdade.", 3), seg("lula", 53, 70, words(40), 4)];
  assert.deepEqual(buildTurns(segs, MAPS, CANDS).map((x) => [x.person, x.segment_ids]), [["lula", [2, 4]]]);
});
