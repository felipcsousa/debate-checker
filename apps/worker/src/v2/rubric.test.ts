import { test } from "node:test";
import assert from "node:assert/strict";
import { CANDS } from "./fixtures.ts";
import { finalizeEvaluation } from "./rubric.ts";
import { turnSchema } from "./schemas.ts";

const base = { question: "Por que o senhor mentiu sobre o imposto?", question_source: "adversario", question_from: "Flávio", question_parts: ["imposto"], parts_answered: 1, answer_quote: "não menti", evasion: 3, clarity: 5, substance: 5, summary: "ok" };
const FOUR = [...CANDS, { id: "ciro", name: "Ciro Gomes", color: "#0a0" }];
const fin = (o: object, person = "lula", editor: string | null = null, cands = FOUR) => finalizeEvaluation(turnSchema.parse({ ...base, ...o }), person, cands, editor);

test("finalizeEvaluation: question_from de adversário vira o id do candidato (nome, sobrenome ou id)", () => {
  assert.equal(fin({}).quality.question_from, "flavio");
  assert.equal(fin({ question_from: "Candidato Ciro Gomes" }).quality.question_from, "ciro");
  assert.equal(fin({ question_from: "ciro" }).quality.question_from, "ciro");
  assert.equal(fin({ question_from: "FLÁVIO" }).quality.question_from, "flavio");
});

test("finalizeEvaluation: nome que não casa, ambíguo ou o próprio candidato do turno viram null", () => {
  assert.equal(fin({ question_from: "Fulano de Tal" }).quality.question_from, null);
  assert.equal(fin({ question_from: "Lula" }, "lula").quality.question_from, null);
  assert.equal(fin({ question_from: "Lula e Flávio" }).quality.question_from, null);
  assert.equal(fin({ question_from: null }).quality.question_from, null);
});

test("finalizeEvaluation: papéis ficam como o papel; sem pergunta fica null", () => {
  assert.equal(fin({ question_source: "jornalista", question_from: "Maria" }).quality.question_from, "jornalista");
  assert.equal(fin({ question: null, question_source: "nenhuma" }).quality.question_from, null);
});

test("finalizeEvaluation: question_by_editor só com marca, pergunta e fonte de quem pergunta", () => {
  const q = "Qual o seu plano para a saúde?";
  assert.equal(fin({ question_source: "mediador" }, "lula", q).quality.question_by_editor, true);
  assert.equal(fin({ question_source: "eleitor" }, "lula", q).quality.question_by_editor, true);
  assert.equal(fin({ question_source: "mediador" }, "lula", null).quality.question_by_editor, false); // sem marca
  assert.equal(fin({ question: null, question_source: "nenhuma" }, "lula", q).quality.question_by_editor, false); // modelo não devolveu pergunta
  assert.equal(fin({}, "lula", q).quality.question_by_editor, false); // confronto: a pergunta é do adversário
  assert.equal(fin({ question_source: "mediador", block: "consideracoes_finais" }, "lula", q).quality.question_by_editor, false);
});
