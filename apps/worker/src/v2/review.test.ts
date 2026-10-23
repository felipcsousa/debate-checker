import { test } from "node:test";
import assert from "node:assert/strict";
import type { Verdict } from "@debate/shared";
import {
  NO_SOURCE_REASON,
  aggregateParts,
  applyNoSourceRule,
  copyForDuplicate,
  copyV1,
  duplicateRoot,
  finalizeReview,
  findIncoherences,
  isStaleReview,
  planReviews,
  ruleOnlyReview,
  siblingsFor,
  type ReviewClaim,
} from "./review.ts";
import { reviewSchema } from "./schemas.ts";

const SRC = [{ title: "IBGE", url: "https://ibge.gov.br/x" }];
let n = 1;
function claim(o: Partial<ReviewClaim> = {}): ReviewClaim {
  const id = o.id ?? n++;
  return { id, segment_id: 1, start_ms: id * 1000, claim: `afirmação ${id}`, quote: "q", duplicate_of: null, status: "done", verdict: "verdadeiro", explanation: "porque sim", sources: SRC, confidence: 0.8, edited_by_editor: false, ...o };
}
const v = (...vs: Verdict[]) => vs.map((verdict) => ({ verdict }));

// ---------- agregação ----------
const vc = (...ps: [Verdict, boolean?][]) => ps.map(([verdict, central]) => ({ verdict, central }));
test("aggregateParts: fato central sem_dados", () => {
  assert.equal(aggregateParts(vc(["sem_dados", true], ["verdadeiro"], ["verdadeiro"]), "verdadeiro"), "sem_dados");
  assert.equal(aggregateParts(vc(["sem_dados", true], ["verdadeiro"]), "enganoso"), "sem_dados");
  assert.equal(aggregateParts(vc(["sem_dados", true], ["verdadeiro", true]), "verdadeiro"), "sem_dados");
  assert.equal(aggregateParts(vc(["sem_dados", true], ["falso", true]), "falso"), "falso");
  assert.equal(aggregateParts(v("verdadeiro", "sem_dados"), "verdadeiro"), "verdadeiro");
});

test("aggregateParts: todos verdadeiros → verdadeiro; todos falsos → falso", () => {
  assert.equal(aggregateParts(v("verdadeiro", "verdadeiro"), "impreciso"), "verdadeiro");
  assert.equal(aggregateParts(v("falso", "falso"), "impreciso"), "falso");
});

test("aggregateParts: verdadeiros com falsos ou imprecisos → impreciso (caso #110, afirmação composta)", () => {
  assert.equal(aggregateParts(v("verdadeiro", "falso"), "falso"), "impreciso");
  assert.equal(aggregateParts(v("verdadeiro", "impreciso"), "verdadeiro"), "impreciso");
  assert.equal(aggregateParts(v("verdadeiro", "verdadeiro", "falso"), "verdadeiro"), "impreciso");
});

test("aggregateParts: fato central falso com detalhes verdadeiros → falso; central verdadeiro com detalhe errado → impreciso", () => {
  const p = (verdict: Verdict, central: boolean) => ({ verdict, central });
  // número central inventado (26 milhões contra 15 milhões), quem falou e o programa corretos
  assert.equal(aggregateParts([p("falso", true), p("verdadeiro", false)], "impreciso"), "falso");
  assert.equal(aggregateParts([p("verdadeiro", false), p("falso", true), p("sem_dados", false)], "impreciso"), "falso");
  assert.equal(aggregateParts([p("enganoso", true), p("verdadeiro", false)], "impreciso"), "enganoso");
  // a PEC existe (central), a data está errada (contexto)
  assert.equal(aggregateParts([p("verdadeiro", true), p("falso", false)], "impreciso"), "impreciso");
  // dois fatos centrais divergentes continuam impreciso
  assert.equal(aggregateParts([p("verdadeiro", true), p("falso", true)], "falso"), "impreciso");
  // central impreciso com contexto falso continua impreciso
  assert.equal(aggregateParts([p("impreciso", true), p("falso", false)], "impreciso"), "impreciso");
});

test("aggregateParts: enganoso do modelo com fatos verdadeiros se mantém", () => {
  assert.equal(aggregateParts(v("verdadeiro", "verdadeiro"), "enganoso"), "enganoso");
  assert.equal(aggregateParts(v("verdadeiro", "falso"), "enganoso"), "enganoso");
  // sem fato verdadeiro, o enganoso do modelo não segura o agregado
  assert.equal(aggregateParts(v("falso", "falso"), "enganoso"), "falso");
});

test("aggregateParts: sem fatos usa o veredito do modelo; fatos sem_dados não contam", () => {
  assert.equal(aggregateParts([], "falso"), "falso");
  assert.equal(aggregateParts(v("sem_dados", "sem_dados"), "impreciso"), "sem_dados");
  // casos #122 e #124: fato confirmado + fato sem dados não rebaixa para impreciso
  assert.equal(aggregateParts(v("verdadeiro", "sem_dados"), "verdadeiro"), "verdadeiro");
  assert.equal(aggregateParts(v("verdadeiro", "falso", "sem_dados"), "falso"), "impreciso");
});

// ---------- regra sem fonte ----------
test("applyNoSourceRule: falso e enganoso sem fonte viram sem_dados; com fonte ou outros vereditos ficam", () => {
  const base = { explanation: "texto", sources: [], confidence: 0.9 };
  for (const verdict of ["falso", "enganoso"] as const) {
    const r = applyNoSourceRule({ ...base, verdict });
    assert.equal(r.verdict, "sem_dados");
    assert.equal(r.applied, true);
    assert.equal(r.confidence, 0.3);
    assert.match(r.explanation, /texto$/);
  }
  assert.equal(applyNoSourceRule({ ...base, verdict: "falso", sources: SRC }).verdict, "falso");
  for (const verdict of ["verdadeiro", "impreciso", "sem_dados"] as const) assert.equal(applyNoSourceRule({ ...base, verdict }).applied, false);
});

test("ruleOnlyReview (#158): falso sem fonte → sem_dados com o motivo da regra; sem a regra, null", () => {
  const r = ruleOnlyReview(claim({ id: 158, verdict: "falso", sources: [] }))!;
  assert.equal(r.verdict, "sem_dados");
  assert.equal(r.changed, true);
  assert.equal(r.reason, NO_SOURCE_REASON);
  assert.equal(r.reason, "veredito sem fonte que o sustente");
  assert.equal(ruleOnlyReview(claim({ verdict: "falso" })), null);
  assert.equal(ruleOnlyReview(claim({ verdict: "verdadeiro", sources: [] })), null);
});

test("finalizeReview: aplica a regra sem fonte de novo depois da agregação", () => {
  const out = reviewSchema.parse({ verdict: "falso", explanation: "não bate", parts: [{ fact: "a", verdict: "falso" }], sources: [] });
  const r = finalizeReview(claim({ verdict: "falso" }), out, []);
  assert.equal(r.verdict, "sem_dados");
  assert.equal(r.changed, true);
  assert.equal(r.reason, NO_SOURCE_REASON);
});

test("finalizeReview (#110): composta vira impreciso e usa a reason do modelo", () => {
  const out = reviewSchema.parse({
    verdict: "falso",
    explanation: "Um número confere e o outro não.",
    parts: [{ fact: "A", verdict: "verdadeiro" }, { fact: "B", verdict: "falso" }],
    sources: SRC,
    confidence: 0.7,
    reason: "Afirmação composta, com um fato correto e um incorreto.",
  });
  // o modelo disse falso, mas os fatos misturam → impreciso; a reason do modelo (sobre "falso") não vale, usamos a genérica
  const r = finalizeReview(claim({ verdict: "falso" }), out, SRC);
  assert.equal(r.verdict, "impreciso");
  assert.equal(r.changed, true);
  assert.match(r.reason!, /impreciso/);
  assert.equal(r.parts.length, 2);
});

test("finalizeReview: reason do modelo vale quando bate com o veredito final; sem mudança, reason é null", () => {
  const out = reviewSchema.parse({ verdict: "impreciso", explanation: "e", parts: [], sources: SRC, reason: "Número diferente do real." });
  const mudou = finalizeReview(claim({ verdict: "falso" }), out, SRC);
  assert.equal(mudou.reason, "Número diferente do real.");
  const igual = finalizeReview(claim({ verdict: "impreciso" }), out, SRC);
  assert.equal(igual.changed, false);
  assert.equal(igual.reason, null);
});

test("finalizeReview (#134): explicação coerente muda falso para verdadeiro", () => {
  const out = reviewSchema.parse({
    verdict: "verdadeiro",
    explanation: "A média é de 1,8, o valor citado.",
    parts: [{ fact: "média de 1,8", verdict: "verdadeiro" }],
    sources: SRC,
    reason: "A própria explicação traz 1,8, igual ao citado.",
  });
  const r = finalizeReview(claim({ id: 134, verdict: "falso" }), out, SRC);
  assert.equal(r.verdict, "verdadeiro");
  assert.equal(r.changed, true);
});

// ---------- editor, duplicata, plano ----------
test("copyV1: editor vence, nada muda", () => {
  const r = copyV1(claim({ verdict: "falso", sources: [], edited_by_editor: true }));
  assert.deepEqual([r.verdict, r.changed, r.reason], ["falso", false, null]);
});

test("copyForDuplicate: copia a original e refaz changed/reason contra a v1 da duplicata", () => {
  const orig = { verdict: "impreciso" as Verdict, explanation: "e", sources: SRC, confidence: 0.6, parts: [], changed: true, reason: "porque sim" };
  const igualV1 = copyForDuplicate(orig, claim({ verdict: "impreciso" }));
  assert.deepEqual([igualV1.changed, igualV1.reason], [false, null]);
  const difV1 = copyForDuplicate(orig, claim({ verdict: "falso" }));
  assert.deepEqual([difV1.changed, difV1.reason], [true, "porque sim"]);
});

test("planReviews: editor > duplicata > regra sem fonte > modelo; ignora o que não está done ou sem veredito", () => {
  const original = claim({ id: 1 });
  const plan = planReviews([
    original,
    claim({ id: 2, duplicate_of: 1 }),
    claim({ id: 3, edited_by_editor: true, verdict: "falso", sources: [] }),
    claim({ id: 4, verdict: "falso", sources: [] }),
    claim({ id: 5, verdict: "enganoso" }),
    claim({ id: 6, status: "hidden" }),
    claim({ id: 7, status: "error", verdict: null }),
    claim({ id: 8, duplicate_of: 6 }), // original não revisável → vai ao modelo
    claim({ id: 9, duplicate_of: 3, edited_by_editor: true }),
  ]);
  const kinds = Object.fromEntries(plan.map((p) => [p.claim.id, p.kind]));
  assert.deepEqual(kinds, { 1: "model", 2: "duplicate", 3: "editor", 4: "rule", 5: "model", 8: "model", 9: "editor" });
});

test("siblingsFor: mesma fala e falas até 3 min antes; sem a própria, sem não concluídas, no máximo 12", () => {
  const c = claim({ id: 89, segment_id: 10, start_ms: 600_000 });
  const all = [
    c,
    claim({ id: 88, segment_id: 10, start_ms: 590_000 }), // mesma fala
    claim({ id: 90, segment_id: 10, start_ms: 610_000 }), // mesma fala, depois
    claim({ id: 91, segment_id: 9, start_ms: 450_000 }), // 2,5 min antes
    claim({ id: 92, segment_id: 8, start_ms: 400_000 }), // 3,3 min antes: fora
    claim({ id: 93, segment_id: 11, start_ms: 650_000 }), // depois e outra fala: fora
    claim({ id: 94, segment_id: 10, start_ms: 595_000, status: "pending", verdict: null }),
  ];
  assert.deepEqual(siblingsFor(c, all).map((s) => s.id), [91, 88, 90]);
  const many = [c, ...Array.from({ length: 20 }, (_, i) => claim({ id: 200 + i, segment_id: 10, start_ms: 600_000 + i }))];
  assert.equal(siblingsFor(c, many).length, 12);
});

// ---------- regra sem fonte antes da duplicata ----------
test("planReviews: regra sem fonte vem antes da cópia de duplicata (editor continua primeiro)", () => {
  const plan = planReviews([
    claim({ id: 1 }),
    claim({ id: 2, duplicate_of: 1, verdict: "falso", sources: [] }), // duplicata, mas falso sem fonte: regra
    claim({ id: 3, duplicate_of: 1, verdict: "falso", sources: [], edited_by_editor: true }), // editor vence a regra
    claim({ id: 4, duplicate_of: 1 }), // duplicata normal
  ]);
  assert.deepEqual(Object.fromEntries(plan.map((p) => [p.claim.id, p.kind])), { 1: "model", 2: "rule", 3: "editor", 4: "duplicate" });
});

// ---------- cadeias de duplicatas ----------
test("planReviews/duplicateRoot: cadeia resolve pela raiz; ciclo e original fora do conjunto viram modelo", () => {
  const plan = planReviews([
    claim({ id: 1 }),
    claim({ id: 2, duplicate_of: 1 }),
    claim({ id: 3, duplicate_of: 2 }),
    claim({ id: 10, duplicate_of: 11 }),
    claim({ id: 11, duplicate_of: 10 }),
    claim({ id: 20, duplicate_of: 99 }),
  ]);
  const by = Object.fromEntries(plan.map((p) => [p.claim.id, p]));
  assert.deepEqual([by[2]!.kind, by[2]!.root, by[3]!.kind, by[3]!.root], ["duplicate", 1, "duplicate", 1]);
  assert.equal(by[10]!.kind, "model");
  assert.equal(by[11]!.kind, "model");
  assert.equal(by[20]!.kind, "model");
  assert.equal(duplicateRoot(claim({ id: 5 }), new Map()), null);
});

// ---------- agregação explica e limita a confiança ----------
test("finalizeReview: veredito agregado acrescenta frase neutra e limita a confiança a 0,7", () => {
  const out = reviewSchema.parse({
    verdict: "falso",
    explanation: "Um número confere e o outro não.",
    parts: [{ fact: "A", verdict: "verdadeiro" }, { fact: "B", verdict: "falso" }],
    sources: SRC,
    confidence: 0.95,
  });
  const r = finalizeReview(claim({ verdict: "falso" }), out, SRC);
  assert.equal(r.verdict, "impreciso");
  assert.match(r.explanation, /Um número confere e o outro não\. Como a afirmação reúne fatos com vereditos diferentes, o veredito geral é impreciso\./);
  assert.equal(r.confidence, 0.7);
  // sem override, nada é acrescentado e a confiança fica
  const same = finalizeReview(claim({ verdict: "verdadeiro" }), reviewSchema.parse({ verdict: "verdadeiro", explanation: "ok.", parts: [{ fact: "A", verdict: "verdadeiro" }], sources: SRC, confidence: 0.95 }), SRC);
  assert.equal(same.explanation, "ok.");
  assert.equal(same.confidence, 0.95);
});

// ---------- falso/enganoso exige fonte ACHADA na revisão ----------
test("finalizeReview: falso/enganoso sem fonte achada na revisão cai na regra, mesmo com fontes na v1", () => {
  const out = reviewSchema.parse({ verdict: "falso", explanation: "Não bate.", parts: [{ fact: "A", verdict: "falso" }], sources: [] });
  const r = finalizeReview(claim({ verdict: "falso", sources: SRC }), out, []);
  assert.equal(r.verdict, "sem_dados");
  assert.equal(r.reason, NO_SOURCE_REASON);
  assert.deepEqual(r.sources, SRC); // as fontes da v1 ficam registradas
  // com fonte achada, segue falso
  assert.equal(finalizeReview(claim({ verdict: "falso", sources: SRC }), out, SRC).verdict, "falso");
  // verdadeiro sem fonte achada não é barrado pela regra
  const ok = reviewSchema.parse({ verdict: "verdadeiro", explanation: "Confere.", parts: [], sources: [] });
  assert.equal(finalizeReview(claim({ verdict: "verdadeiro" }), ok, []).verdict, "verdadeiro");
});

// ---------- revisão velha ----------
test("isStaleReview: v1 mudou depois da revisão", () => {
  const rev = (verdict: Verdict, changed: boolean, explanation = "e") => ({ verdict, explanation, changed });
  const p = (c: ReviewClaim, kind: "model" | "editor" | "rule") => ({ claim: c, kind });
  // modelo: changed tem que bater com o veredito v1 atual
  assert.equal(isStaleReview(p(claim({ verdict: "falso" }), "model"), rev("impreciso", true)), false);
  assert.equal(isStaleReview(p(claim({ verdict: "impreciso" }), "model"), rev("impreciso", true)), true); // v1 agora já é impreciso
  assert.equal(isStaleReview(p(claim({ verdict: "falso" }), "model"), rev("verdadeiro", false)), true); // v1 mudou para falso
  // editor: tem que ser cópia da v1 atual
  const ed = claim({ verdict: "falso", explanation: "texto do editor", edited_by_editor: true });
  assert.equal(isStaleReview(p(ed, "editor"), rev("falso", false, "texto do editor")), false);
  assert.equal(isStaleReview(p(ed, "editor"), rev("falso", false, "outro texto")), true); // era revisão do modelo, claim foi editada
  assert.equal(isStaleReview(p(ed, "editor"), rev("verdadeiro", true, "texto do editor")), true);
  // regra
  assert.equal(isStaleReview(p(claim({ verdict: "falso", sources: [] }), "rule"), rev("sem_dados", true)), false);
  assert.equal(isStaleReview(p(claim({ verdict: "falso", sources: [] }), "rule"), rev("falso", false)), true);
});

// ---------- coerência ----------
test("findIncoherences: mesma fala, texto idêntico ou duplicata, vereditos diferentes", () => {
  const it = (id: number, o: Partial<{ segment_id: number; claim: string; duplicate_of: number | null; verdict: Verdict }> = {}) => ({ id, segment_id: 1, claim: `fato ${id}`, duplicate_of: null, verdict: "verdadeiro" as Verdict, ...o });
  const pares = findIncoherences([
    it(88, { claim: "O desemprego caiu para 5,6%.", verdict: "verdadeiro" }),
    it(89, { claim: "o desemprego caiu para 5,6 %", verdict: "falso" }), // texto idêntico depois de normalizar
    it(90, { verdict: "falso" }),
    it(91, { duplicate_of: 90, verdict: "verdadeiro" }), // duplicata com veredito diferente
    it(92, { segment_id: 2, claim: "O desemprego caiu para 5,6%.", verdict: "falso" }), // outra fala: ignora
    it(93, { duplicate_of: 90, verdict: "falso" }), // igual ao 90: ok
  ]);
  assert.deepEqual(pares.map(([a, b]) => [a.id, b.id]), [[88, 89], [90, 91], [91, 93]]);
});
