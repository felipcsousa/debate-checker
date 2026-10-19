import { test } from "node:test";
import assert from "node:assert/strict";
import { clipMiddle, pickQuestionMark, turnContext, CONTEXT_LINE_MAX, MEDIATOR_MAX_LINES, OPPONENT_MAX_LINES, TURN_TEXT_MAX } from "./context.ts";
import { buildTurns } from "./turns.ts";
import { CANDS, MAPS, seg } from "./fixtures.ts";

const w = (n: number, p = "w") => Array.from({ length: n }, (_, i) => `${p}${i}`).join(" ");

test("turnContext: inclui a fala curta do mediador e NÃO usa a fala do adversário como pergunta do mediador", () => {
  const segs = [
    seg("mediador", 0, 20, "Qual a sua proposta para a segurança pública e a maioridade penal? " + w(15), 1),
    seg("flavio", 21, 50, "Eu vou dizer o que eu penso. " + w(40, "f"), 2),
    seg("mediador", 51, 53, "Candidato Lula, 2 minutos.", 3), // curta
    seg("lula", 54, 90, w(60, "l"), 4),
  ];
  const turn = buildTurns(segs, MAPS, CANDS).find((t) => t.person === "lula")!;
  const ctx = turnContext(turn, segs, MAPS, CANDS);
  assert.equal(ctx.askerLines.length, 2);
  assert.ok(ctx.askerLines[0]!.text.startsWith("Qual a sua proposta"));
  assert.equal(ctx.askerLines[1]!.text, "Candidato Lula, 2 minutos.");
  assert.ok(ctx.askerLines.every((l) => !l.text.includes("f0")), "fala do adversário fora das linhas do mediador");
  assert.deepEqual(ctx.askerLines.map((l) => l.role), ["mediador", "mediador"]);
  assert.equal(ctx.opponentLines.length, 1);
  assert.equal(ctx.opponentLines[0]!.person, "flavio");
  assert.match(ctx.opponentLines[0]!.text, /^Eu vou dizer/);
  assert.equal(ctx.text, w(60, "l"));
});

test("turnContext: janela de 6 min, no máximo 8 falas e cada linha limitada a 1200 caracteres", () => {
  const segs = [seg("mediador", 0, 10, "Muito antiga.", 1)];
  for (let i = 0; i < 10; i++) segs.push(seg("mediador", 400 + i * 5, 402 + i * 5, `Fala ${i}. ` + "x".repeat(2000), 10 + i));
  segs.push(seg("lula", 500, 520, w(30), 99));
  const turn = buildTurns(segs, MAPS, CANDS)[0]!;
  const ctx = turnContext(turn, segs, MAPS, CANDS);
  assert.equal(ctx.askerLines.length, MEDIATOR_MAX_LINES);
  assert.ok(ctx.askerLines[0]!.text.startsWith("Fala 2."));
  assert.ok(ctx.askerLines.at(-1)!.text.startsWith("Fala 9."));
  assert.ok(ctx.askerLines.every((l) => l.text.length <= CONTEXT_LINE_MAX + 1));
  assert.ok(!ctx.askerLines.some((l) => l.text.startsWith("Muito antiga")));
});

test("turnContext: sem adversário antes, opponentLines é vazio; adversário velho demais (> 6 min) não conta", () => {
  const segs = [seg("flavio", 0, 30, w(40), 1), seg("lula", 1000, 1030, w(40), 2)];
  const turn = buildTurns(segs, MAPS, CANDS).find((t) => t.person === "lula")!;
  assert.deepEqual(turnContext(turn, segs, MAPS, CANDS).opponentLines, []);
  const first = buildTurns(segs, MAPS, CANDS)[0]!;
  assert.deepEqual(turnContext(first, segs, MAPS, CANDS).opponentLines, []);
});

test("turnContext: texto do turno acima de 12 000 caracteres perde o meio e marca […]", () => {
  const long = "a".repeat(8000) + "MEIO" + "b".repeat(8000);
  const segs = [seg("lula", 0, 60, long, 1)];
  const ctx = turnContext(buildTurns(segs, MAPS, CANDS)[0]!, segs, MAPS, CANDS);
  assert.ok(ctx.text.length <= TURN_TEXT_MAX);
  assert.ok(ctx.text.includes("[…]"));
  assert.ok(ctx.text.startsWith("aaa") && ctx.text.endsWith("bbb"));
  assert.ok(!ctx.text.includes("MEIO"));
});

test("clipMiddle: texto curto fica intacto", () => {
  assert.equal(clipMiddle("oi", 10), "oi");
});

const FOUR = [...CANDS, { id: "ciro", name: "Ciro", color: "#0a0" }, { id: "marina", name: "Marina", color: "#080" }];

test("turnContext: com 4 candidatos, um turno por OUTRO candidato, cronológico e no máximo 3", () => {
  const segs = [
    seg("flavio", 0, 30, "Primeiro do Flávio. " + w(20), 1),
    seg("ciro", 31, 60, "Ciro falando. " + w(20), 2),
    seg("flavio", 61, 90, "Segundo do Flávio. " + w(20), 3), // substitui o primeiro do Flávio
    seg("marina", 91, 120, "Marina falando. " + w(20), 4),
    seg("lula", 121, 160, w(40, "l"), 5),
  ];
  const turn = buildTurns(segs, MAPS, FOUR).find((t) => t.person === "lula")!;
  const ctx = turnContext(turn, segs, MAPS, FOUR);
  assert.deepEqual(ctx.opponentLines.map((l) => l.person), ["ciro", "flavio", "marina"]);
  assert.match(ctx.opponentLines[1]!.text, /^Segundo do Flávio/);
  assert.ok(ctx.opponentLines.length <= OPPONENT_MAX_LINES);
  // o próprio candidato nunca aparece como adversário
  const again = turnContext(buildTurns(segs, MAPS, FOUR)[0]!, segs, MAPS, FOUR);
  assert.ok(again.opponentLines.every((l) => l.person !== "flavio"));
});

test("turnContext: mais de 3 adversários mantém os 3 mais recentes", () => {
  const four = [...FOUR, { id: "zeca", name: "Zeca", color: "#000" }];
  const segs = [
    seg("flavio", 0, 30, w(20), 1),
    seg("ciro", 31, 60, w(20), 2),
    seg("marina", 61, 90, w(20), 3),
    seg("zeca", 91, 120, w(20), 4),
    seg("lula", 121, 160, w(40, "l"), 5),
  ];
  const turn = buildTurns(segs, MAPS, four).find((t) => t.person === "lula")!;
  assert.deepEqual(turnContext(turn, segs, MAPS, four).opponentLines.map((l) => l.person), ["ciro", "marina", "zeca"]);
});

test("turnContext: askerLines traz mediador, jornalista e eleitor com o papel, em ordem", () => {
  const segs = [
    seg("mediador", 0, 5, "Bloco de perguntas de jornalistas e eleitores.", 1),
    seg("jornalista", 6, 20, "Candidato Lula, o que o senhor fará pela economia? " + w(10), 2),
    seg("eleitor", 21, 30, "Eu sou do interior e quero saber sobre saúde. " + w(10), 3),
    seg("outro", 31, 33, "Aplausos.", 4), // outro não é quem pergunta
    seg("lula", 40, 80, w(40, "l"), 5),
  ];
  const turn = buildTurns(segs, MAPS, CANDS)[0]!;
  const ctx = turnContext(turn, segs, MAPS, CANDS);
  assert.deepEqual(ctx.askerLines.map((l) => l.role), ["mediador", "jornalista", "eleitor"]);
  assert.ok(ctx.askerLines.every((l) => l.text !== "Aplausos."));
});

test("pickQuestionMark: a última marca com at_ms <= fim do turno; texto vazio ou null volta ao automático", () => {
  const marks = [
    { id: 1, at_ms: 10_000, question: "Primeira pergunta?" },
    { id: 2, at_ms: 50_000, question: "Segunda pergunta?" },
    { id: 3, at_ms: 90_000, question: null }, // voltar ao automático
    { id: 4, at_ms: 120_000, question: "  Quarta?  " },
  ];
  assert.equal(pickQuestionMark(marks, 5_000), null); // nenhuma marca ainda
  assert.equal(pickQuestionMark(marks, 10_000), "Primeira pergunta?"); // at_ms == fim vale
  assert.equal(pickQuestionMark(marks, 49_999), "Primeira pergunta?");
  assert.equal(pickQuestionMark(marks, 60_000), "Segunda pergunta?"); // o editor digita enquanto o candidato responde
  assert.equal(pickQuestionMark(marks, 100_000), null);
  assert.equal(pickQuestionMark(marks, 999_000), "Quarta?");
  assert.equal(pickQuestionMark([], 1_000), null);
  // fora de ordem no array; empate de at_ms vence o maior id
  assert.equal(pickQuestionMark([...marks].reverse(), 60_000), "Segunda pergunta?");
  assert.equal(pickQuestionMark([{ id: 7, at_ms: 5, question: "a" }, { id: 8, at_ms: 5, question: "b" }], 9), "b");
  assert.equal(pickQuestionMark([{ id: 1, at_ms: 5, question: "   " }], 9), null);
});
