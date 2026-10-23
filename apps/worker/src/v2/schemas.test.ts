import { test } from "node:test";
import assert from "node:assert/strict";
import { LIMITS, MAX_PROPOSALS, reviewSchema, turnSchema } from "./schemas.ts";
import { reviewPrompt, turnPrompt } from "./prompts.ts";

const base = {
  question: "Qual a sua proposta para segurança e maioridade penal?",
  question_source: "mediador",
  question_parts: ["segurança", "maioridade penal"],
  parts_answered: 1,
  answer_quote: "vou reforçar a polícia",
  evasion: 4,
  evasion_type: "troca_de_tema",
  clarity: 7,
  substance: 5,
  personal_attack: false,
  summary: "Responde só à parte de segurança.",
  proposals: [],
};

test("turnSchema: caminho feliz", () => {
  const r = turnSchema.parse(base);
  assert.equal(r.question, base.question);
  assert.equal(r.quality.parts_answered, 1);
  assert.equal(r.quality.evasion_type, "troca_de_tema");
  assert.equal(r.quality.answer_quote, "vou reforçar a polícia");
});

test("turnSchema: números limitados ao intervalo (e aceitos como texto)", () => {
  const r = turnSchema.parse({ ...base, evasion: 14, clarity: -3, substance: "8" });
  assert.equal(r.quality.evasion, 10);
  assert.equal(r.quality.clarity, 0);
  assert.equal(r.quality.substance, 8);
});

test("turnSchema: parts_answered limitado a question_parts.length", () => {
  assert.equal(turnSchema.parse({ ...base, parts_answered: 5 }).quality.parts_answered, 2);
  assert.equal(turnSchema.parse({ ...base, parts_answered: -1 }).quality.parts_answered, 0);
});

test("turnSchema: evasion_type inválido vira null; evasão ≤ 2 também", () => {
  assert.equal(turnSchema.parse({ ...base, evasion_type: "fugiu", evasion: 2 }).quality.evasion_type, null);
  assert.equal(turnSchema.parse({ ...base, evasion_type: "null", evasion: 1 }).quality.evasion_type, null);
  assert.equal(turnSchema.parse({ ...base, evasion: 2, evasion_type: "adiamento" }).quality.evasion_type, null);
  assert.equal(turnSchema.parse({ ...base, evasion: 3, evasion_type: "Contra-ataque" }).quality.evasion_type, "contra_ataque");
});

test("turnSchema: evasão > 2 com tipo ausente ou inválido cai em 'generalidade'", () => {
  assert.equal(turnSchema.parse({ ...base, evasion_type: "fugiu" }).quality.evasion_type, "generalidade");
  assert.equal(turnSchema.parse({ ...base, evasion_type: null }).quality.evasion_type, "generalidade");
  const { evasion_type: _t, ...semTipo } = base;
  assert.equal(turnSchema.parse(semTipo).quality.evasion_type, "generalidade");
});

test("turnSchema: tetos de tamanho (partes ≤ 6 de ≤ 200, resumo ≤ 400, citação ≤ 600)", () => {
  const r = turnSchema.parse({
    ...base,
    question_parts: Array.from({ length: 9 }, (_, i) => `parte ${i} ` + "x".repeat(500)),
    parts_answered: 9,
    summary: "s".repeat(900),
    answer_quote: "q".repeat(2000),
  });
  assert.equal(r.quality.question_parts.length, LIMITS.parts);
  assert.ok(r.quality.question_parts.every((p) => p.length <= LIMITS.part));
  assert.equal(r.quality.parts_answered, LIMITS.parts);
  assert.equal(r.quality.summary.length, LIMITS.summary);
  assert.equal(r.quality.answer_quote.length, LIMITS.quote);
});

test("reviewSchema: tetos (explicação ≤ 1200, motivo ≤ 300, fatos ≤ 8 de ≤ 300)", () => {
  const r = reviewSchema.parse({
    verdict: "falso",
    explanation: "e".repeat(5000),
    reason: "r".repeat(1000),
    parts: Array.from({ length: 12 }, () => ({ fact: "f".repeat(900), verdict: "falso" })),
  });
  assert.equal(r.explanation.length, LIMITS.explanation);
  assert.equal(r.reason!.length, LIMITS.reason);
  assert.equal(r.parts.length, LIMITS.facts);
  assert.ok(r.parts.every((p) => p.fact.length <= LIMITS.fact));
});

test("turnSchema: sem pergunta zera partes, respondidas e citação (não existe 'sem pergunta → respondeu')", () => {
  const r = turnSchema.parse({ ...base, question: null, question_source: "nenhuma", parts_answered: 2, answer_quote: "texto" });
  assert.equal(r.question, null);
  assert.deepEqual(r.quality.question_parts, []);
  assert.equal(r.quality.parts_answered, 0);
  assert.equal(r.quality.answer_quote, "");
  assert.equal(r.quality.question_source, "nenhuma");
});

test("turnSchema: pergunta vazia ou 'null' vira sem pergunta; fonte desconhecida cai em 'nenhuma'", () => {
  assert.equal(turnSchema.parse({ ...base, question: "null" }).quality.question_source, "nenhuma");
  // fonte inválida COM pergunta: a pergunta fica e a fonte vira "mediador"
  const inval = turnSchema.parse({ ...base, question_source: "plateia" });
  assert.equal(inval.quality.question_source, "mediador");
  assert.equal(inval.question, base.question);
  assert.equal(inval.quality.question_parts.length, 2);
  // fonte inválida SEM pergunta: nenhuma
  assert.equal(turnSchema.parse({ ...base, question: null, question_source: "plateia" }).quality.question_source, "nenhuma");
  // "nenhuma" explícita apaga a pergunta
  assert.equal(turnSchema.parse({ ...base, question_source: "nenhuma" }).question, null);
  assert.equal(turnSchema.parse({ ...base, question_source: "adversário" }).quality.question_source, "adversario");
});

test("turnSchema: answer_quote vazio quando nenhuma parte foi respondida", () => {
  assert.equal(turnSchema.parse({ ...base, parts_answered: 0, answer_quote: "algo" }).quality.answer_quote, "");
});

test("turnSchema: score da proposta é a soma dos quatro booleanos; máximo de 6 e descarta sem texto", () => {
  const prop = (i: number, flags: Partial<Record<"what" | "how_much" | "how" | "when", boolean | string>> = {}) => ({ text: `proposta ${i}`, quote: "q", what: false, how_much: false, how: false, when: false, ...flags });
  const r = turnSchema.parse({
    ...base,
    proposals: [prop(1, { what: true, how_much: true, how: true, when: true }), prop(2, { what: "true", when: true }), { ...prop(3), text: "  " }, prop(4), prop(5), prop(6), prop(7), prop(8)],
  });
  assert.equal(r.proposals.length, MAX_PROPOSALS);
  assert.deepEqual(r.proposals.slice(0, 2).map((p) => p.score), [4, 2]);
  assert.equal(r.proposals[2]!.text, "proposta 4");
  // o score que o modelo mandar é ignorado
  assert.equal(turnSchema.parse({ ...base, proposals: [{ ...prop(1), score: 4 }] }).proposals[0]!.score, 0);
});

test("turnSchema: rejeita sem evasão ou sem resumo", () => {
  const { evasion: _e, ...semEvasao } = base;
  assert.equal(turnSchema.safeParse(semEvasao).success, false);
  assert.equal(turnSchema.safeParse({ ...base, summary: "" }).success, false);
});

test("reviewSchema: normaliza vereditos, aceita porcentagem e campos ausentes", () => {
  const r = reviewSchema.parse({ verdict: " Sem dados ", explanation: "x", confidence: 80, parts: [{ fact: "a", verdict: "Verdadeiro" }], reason: "null" });
  assert.equal(r.verdict, "sem_dados");
  assert.equal(r.confidence, 0.8);
  assert.equal(r.parts[0]!.verdict, "verdadeiro");
  assert.equal(r.reason, null);
  assert.deepEqual(r.sources, []);
  assert.equal(reviewSchema.safeParse({ verdict: "talvez", explanation: "x" }).success, false);
});

test("reviewSchema: central é opcional e aceita booleano ou string", () => {
  const r = reviewSchema.parse({
    verdict: "falso",
    explanation: "x",
    parts: [{ fact: "a", verdict: "falso", central: true }, { fact: "b", verdict: "verdadeiro", central: "false" }, { fact: "c", verdict: "verdadeiro", central: "sim" }, { fact: "d", verdict: "verdadeiro" }],
  });
  assert.deepEqual(r.parts.map((p) => p.central), [true, false, undefined, undefined]);
  assert.equal("central" in r.parts[3]!, false);
});

const promptCtx = {
  candidateNames: ["Lula", "Flávio"],
  turnStartMs: 180_000,
  askerLines: [{ start_ms: 60_000, role: "mediador" as const, text: "Candidato Lula, 2 minutos." }],
  opponentLines: [{ name: "Flávio", text: "Você mentiu." }],
  text: "Minha resposta.",
};

test("turnPrompt: traz a rubrica literal, as falas de quem pergunta com o papel e os adversários com o nome", () => {
  const msgs = turnPrompt("Candidato Lula", promptCtx);
  const user = msgs[1]!.content;
  assert.match(user, /\| 9–10 \| Não toca na pergunta: contra-ataca, adia \("daqui a pouco a gente fala"\) ou faz campanha \|/);
  assert.match(user, /\(2 min antes\) Mediador: Candidato Lula, 2 minutos\./);
  assert.match(user, /- Flávio: Você mentiu\./);
  assert.match(user, /Candidatos do debate: Lula; Flávio/);
  assert.match(user, /"question_source": "mediador\|jornalista\|eleitor\|adversario\|nenhuma"/);
  assert.match(user, /consideracoes_finais/);
  assert.match(user, /direito_de_resposta/);
  // regras de confronto direto mantidas, em termos de "outro candidato" (vale com 3 ou mais candidatos)
  assert.match(user, /Em confronto direto entre candidatos, a pergunta é a de outro candidato no turno anterior/);
  assert.match(user, /Só há pergunta a responder quando um ADVERSÁRIO perguntou ou acusou/);
  // sem marca nem formato, essas seções não aparecem
  assert.ok(!user.includes("PERGUNTA EM VIGOR"));
  assert.ok(!user.includes("Formato do debate"));
});

test("turnPrompt e reviewPrompt: genéricos (debate eleitoral, não só presidencial) e com o título do debate", () => {
  const sys = turnPrompt("Candidato Lula", promptCtx)[0]!.content;
  assert.match(sys, /em debate eleitoral/);
  assert.ok(!/presidencial/.test(sys));
  const user = turnPrompt("Candidato Lula", { ...promptCtx, debateTitle: "Debate para governador de SP", candidateNames: ["Ana", "Bia", "Caio"] })[1]!.content;
  assert.match(user, /^Debate: Debate para governador de SP\nCandidatos do debate: Ana; Bia; Caio/);
  assert.ok(!/ao adversário|do adversário/.test(user));
  const rev = reviewPrompt("Candidato Lula", { claim: "x", quote: "x", verdict: "falso", explanation: null, sources: [] }, [])[0]!.content;
  assert.match(rev, /de um debate eleitoral\./);
  assert.ok(!/presidencial/.test(rev));
});

test("turnPrompt: papéis jornalista e eleitor; PERGUNTA EM VIGOR e formato do debate do editor", () => {
  const user = turnPrompt("Candidato Lula", {
    ...promptCtx,
    askerLines: [
      { start_ms: 100_000, role: "jornalista", text: "Qual o seu plano?" },
      { start_ms: 150_000, role: "eleitor", text: "E a saúde?" },
    ],
    currentQuestion: "Como o senhor vai reduzir a fila do SUS?",
    formatHint: "x".repeat(3000),
  })[1]!.content;
  assert.match(user, /Jornalista: Qual o seu plano\?/);
  assert.match(user, /Eleitor: E a saúde\?/);
  assert.match(user, /PERGUNTA EM VIGOR \(informada pelo editor\): "Como o senhor vai reduzir a fila do SUS\?"/);
  assert.match(user, /na dúvida, "mediador"/);
  const hint = /Formato do debate \(informado pelo editor\): (x+…?)/.exec(user)!;
  assert.ok(hint[1]!.length <= 2001, "formato limitado a 2000 caracteres");
});

test("turnSchema: question_source aceita jornalista e eleitor; question_from segue o papel", () => {
  const j = turnSchema.parse({ ...base, question_source: "Jornalista", question_from: "Fulano da Folha" });
  assert.equal(j.quality.question_source, "jornalista");
  assert.equal(j.quality.question_from, "jornalista");
  assert.equal(j.quality.block, "pergunta");
  assert.equal(turnSchema.parse({ ...base, question_source: "eleitor" }).quality.question_from, "eleitor");
});

test("turnSchema: adversario guarda o nome em question_from (o id sai em rubric.ts); sem nome fica null", () => {
  const a = turnSchema.parse({ ...base, question_source: "adversario", question_from: " Flávio ", block: "confronto" });
  assert.equal(a.quality.question_from, "Flávio");
  assert.equal(a.quality.block, "confronto");
  assert.equal(turnSchema.parse({ ...base, question_source: "adversario", question_from: "nenhum" }).quality.question_from, null);
  assert.equal(turnSchema.parse({ ...base, question_source: "adversario" }).quality.block, "confronto");
});

test("turnSchema: nenhuma -> question_from null; considerações finais nunca têm pergunta", () => {
  const n = turnSchema.parse({ ...base, question: null, question_source: "nenhuma", question_from: "Flávio" });
  assert.equal(n.quality.question_from, null);
  assert.equal(n.quality.block, "outro");
  const f = turnSchema.parse({ ...base, block: "Considerações finais" });
  assert.equal(f.quality.block, "consideracoes_finais");
  assert.equal(f.question, null);
  assert.equal(f.quality.question_source, "nenhuma");
  assert.equal(f.quality.question_from, null);
  assert.deepEqual(f.quality.question_parts, []);
  assert.equal(f.quality.parts_answered, 0);
});

test("turnSchema: block normalizado (acentos, espaços) e inválido deduzido da fonte", () => {
  assert.equal(turnSchema.parse({ ...base, block: "Direito de Resposta", question_source: "adversario", question_from: "Flávio" }).quality.block, "direito_de_resposta");
  assert.equal(turnSchema.parse({ ...base, block: "debate" }).quality.block, "pergunta");
  assert.equal(turnSchema.parse({ ...base, block: 7, question: null, question_source: "nenhuma" }).quality.block, "outro");
});
