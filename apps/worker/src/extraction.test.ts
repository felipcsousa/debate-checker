import { test } from "node:test";
import assert from "node:assert/strict";
import { planClaimRows, type ExtractedClaim } from "./analysis.ts";
import { extractionPrompt } from "./prompts.ts";

const userText = (msgs: ReturnType<typeof extractionPrompt>): string => msgs.find((m) => m.role === "user")!.content as string;

test("extractionPrompt: traz a pergunta (cortada em 700) e as falas anteriores como contexto", () => {
  const question = "Como o senhor explica o déficit?";
  const t = userText(extractionPrompt("Candidato X", "[0] Sim.", [], 4, question + "x".repeat(800), [{ who: "Mediador", text: "Próxima pergunta." }]));
  assert.ok(t.includes("CONTEXTO ANTERIOR (não extraia daqui"));
  assert.ok(t.includes(`"${question}${"x".repeat(700 - question.length)}"`));
  assert.ok(t.includes("- Mediador: Próxima pergunta."));
  assert.ok(t.includes("até o máximo de 4"));
});

test("extractionPrompt sem pergunta nem falas anteriores: marca como não identificada", () => {
  const t = userText(extractionPrompt("X", "[0] a", [], 4, null, []));
  assert.ok(t.includes("(não identificada)"));
  assert.ok(t.includes("(sem contexto anterior)"));
});

const sentences = [
  { i: 0, start_ms: 1000, text: "O desemprego caiu para 5,8%." },
  { i: 1, start_ms: 4000, text: "Ele recebeu 134 milhões de Fulano." },
];
const claim = (c: Partial<ExtractedClaim>): ExtractedClaim => ({ sentence_index: 0, quote: "", claim: "afirmação", duplicate_of: null, ...c });

test("planClaimRows: acha a frase pelo índice ou pela citação; índice inexistente vai para missing", () => {
  const { rows, missing } = planClaimRows(
    [
      claim({ sentence_index: 0, quote: "caiu para 5,8%", claim: "O desemprego caiu para 5,8%." }),
      claim({ sentence_index: 9, quote: "recebeu 134 milhões", claim: "Fulano pagou 134 milhões." }),
      claim({ sentence_index: 7, quote: "não está no trecho", claim: "Outra coisa." }),
    ],
    sentences,
    [],
    4,
  );
  assert.deepEqual(missing, [7]);
  assert.deepEqual(
    rows.map((r) => [r.startMs, r.quote]),
    [
      [1000, "caiu para 5,8%"],
      [4000, "recebeu 134 milhões"],
    ],
  );
});

test("planClaimRows: citação que não bate com a frase vira a frase inteira", () => {
  const { rows } = planClaimRows([claim({ sentence_index: 1, quote: "texto inventado" })], sentences, [], 4);
  assert.equal(rows[0]!.quote, "Ele recebeu 134 milhões de Fulano.");
});

test("planClaimRows: repetida no trecho entra uma vez; respeita o máximo", () => {
  const found = [claim({ claim: "A inflação caiu." }), claim({ claim: "a inflação  caiu." }), claim({ claim: "B." }), claim({ claim: "C." })];
  assert.deepEqual(
    planClaimRows(found, sentences, [], 3).rows.map((r) => r.claim),
    ["A inflação caiu.", "B."],
  );
});

test("planClaimRows: duplicata pelo id marcado (se existe entre as conhecidas) ou pelo mesmo texto", () => {
  const known = [
    { id: 10, claim: "Fulano recebeu 134 milhões." },
    { id: 11, claim: "fulano recebeu 134 milhões." },
    { id: 12, claim: "O desemprego caiu." },
  ];
  const { rows } = planClaimRows(
    [
      claim({ claim: "Fulano  recebeu 134 milhões." }),
      claim({ claim: "Desemprego em queda.", duplicate_of: 12 }),
      claim({ claim: "Outra.", duplicate_of: 99 }),
    ],
    sentences,
    known,
    4,
  );
  assert.deepEqual(
    rows.map((r) => r.duplicateOf),
    [10, 12, null],
  );
});
