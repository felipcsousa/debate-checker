import { test } from "node:test";
import assert from "node:assert/strict";
import type { z } from "zod";
import type { chatJson } from "../llm.ts";
import type { reviewWithModel } from "../v2/review.ts";
import { applySourceRule, factSchema } from "../analysis.ts";
import { factcheckPrompt, headlinePrompt } from "../prompts.ts";
import { HEADLINE_MAX, POST_CONTEXT, cutHeadline, runAiCheck, withAttempts, type CheckDeps } from "./check.ts";

const SRC = { title: "IBGE", url: "https://www.ibge.gov.br/pnad" };
const CIT = [{ url: "https://www.ibge.gov.br/pnad", title: "PNAD" }];

test("applySourceRule: mantém só fontes que a busca devolveu", () => {
  const r = applySourceRule({ verdict: "verdadeiro", explanation: " Confirmado. ", sources: [SRC, { title: "inventada", url: "https://inventado.example/x" }], confidence: 0.8 }, CIT);
  assert.deepEqual(r.sources, [{ title: "IBGE", url: "https://www.ibge.gov.br/pnad" }]);
  assert.equal(r.verdict, "verdadeiro");
  assert.equal(r.explanation, "Confirmado.");
  assert.equal(r.noSource, false);
});

test("applySourceRule: sem fonte verificável, qualquer veredito vira sem_dados com confiança limitada", () => {
  const r = applySourceRule({ verdict: "falso", explanation: "Não é verdade.", sources: [SRC], confidence: 0.9 }, []);
  assert.equal(r.verdict, "sem_dados");
  assert.equal(r.noSource, true);
  assert.equal(r.confidence, 0.3);
  assert.match(r.explanation, /^Não foi possível confirmar fontes confiáveis para esta afirmação\. Não é verdade\./);
  // sem_dados sem fonte continua sem_dados e não é marcado como regra aplicada
  assert.equal(applySourceRule({ verdict: "sem_dados", explanation: "x", sources: [], confidence: null }, []).noSource, false);
});

test("factcheckPrompt com POST_CONTEXT: é o prompt da v1, só com 'em debate' trocado por publicação", () => {
  const v1 = factcheckPrompt("Fulano", "O PIB cresceu 3%", "PIB cresceu 3");
  const post = factcheckPrompt("Fulano", "O PIB cresceu 3%", "PIB cresceu 3", POST_CONTEXT);
  assert.match(v1[1]!.content, /feita por Fulano em debate\)/);
  assert.match(post[1]!.content, /feita por Fulano em publicação nas redes sociais\)/);
  assert.equal(post[0]!.content, v1[0]!.content);
  assert.match(post[1]!.content, /Não chute: sem fonte confiável, use "sem_dados"/);
});

test("withAttempts: uma retentativa; na segunda falha lança o último erro", async () => {
  let n = 0;
  assert.equal(await withAttempts(async () => (++n === 1 ? Promise.reject(new Error("falhou")) : "ok"), "t"), "ok");
  assert.equal(n, 2);
  let m = 0;
  await assert.rejects(withAttempts(async () => { m++; throw new Error(`erro ${m}`); }, "t"), /erro 2/);
  assert.equal(m, 2);
});

function fakeChat(payload: unknown, citations = CIT) {
  const seen: { model: string; web: unknown; signal: boolean }[] = [];
  const fn = (async (schema: z.ZodType<unknown>, o: { model: string; webSearch?: unknown; signal?: AbortSignal }) => {
    seen.push({ model: o.model, web: o.webSearch, signal: !!o.signal });
    return { data: schema.parse(payload), citations, model: o.model, provider: null };
  }) as unknown as typeof chatJson;
  return { fn, seen };
}

const okHeadline: CheckDeps["headline"] = async () => "Título sugerido";

test("runAiCheck: checagem v1 + revisão v2; o resultado final é o da revisão", async () => {
  process.env.MODEL_FACTCHECK = "checador";
  const chat = fakeChat({ verdict: "verdadeiro", explanation: "Bate com a PNAD.", sources: [SRC], confidence: 0.8 });
  let reviewed: { claim: string; verdict: string | null; sources: number } | null = null;
  const review = (async (c: { claim: string; verdict: string | null; sources: unknown[] }) => {
    reviewed = { claim: c.claim, verdict: c.verdict, sources: c.sources.length };
    return { verdict: "impreciso", explanation: "Dois fatos, um errado.", sources: [SRC], confidence: 0.7, parts: [{ fact: "a", verdict: "verdadeiro" }, { fact: "b", verdict: "falso" }], changed: true, reason: "um dos fatos está errado" };
  }) as unknown as typeof reviewWithModel;
  const { result, note } = await runAiCheck({ id: 5, claim: "O desemprego caiu a 5,6%", who: "Candidato Fulano", quote: "caiu a 5,6" }, { chatJson: chat.fn, reviewWithModel: review, headline: okHeadline });
  assert.equal(chat.seen[0]!.model, "checador");
  assert.ok(chat.seen[0]!.web, "a checagem usa busca na web");
  assert.ok(chat.seen[0]!.signal, "e tem prazo por tentativa");
  assert.deepEqual(reviewed, { claim: "O desemprego caiu a 5,6%", verdict: "verdadeiro", sources: 1 });
  assert.equal(result.verdict, "impreciso");
  assert.equal(result.parts.length, 2);
  assert.match(note!, /de "verdadeiro" para "impreciso": um dos fatos está errado/);
  assert.equal(result.headline, "Título sugerido");
});

test("runAiCheck: se a revisão falha, vale a primeira checagem (com nota); se a checagem falha, lança", async () => {
  process.env.MODEL_FACTCHECK = "checador";
  const ok = fakeChat({ verdict: "falso", explanation: "Contradito.", sources: [SRC], confidence: 0.9 });
  const badReview = (async () => { throw new Error("timeout"); }) as unknown as typeof reviewWithModel;
  const { result, note } = await runAiCheck({ id: 1, claim: "x claim", who: "w", quote: "q" }, { chatJson: ok.fn, reviewWithModel: badReview, headline: okHeadline });
  assert.equal(result.verdict, "falso");
  assert.deepEqual(result.parts, []);
  assert.match(note!, /Revisão v2 indisponível \(timeout\)/);

  const badChat = (async () => { throw new Error("sem rede"); }) as unknown as typeof chatJson;
  await assert.rejects(runAiCheck({ id: 1, claim: "x claim", who: "w", quote: "q" }, { chatJson: badChat, reviewWithModel: badReview, headline: okHeadline }), /sem rede/);
});

const REVIEW_CHANGED = (async () => ({ verdict: "falso", explanation: "Contradito pela PNAD.", sources: [SRC], confidence: 0.8, parts: [], changed: true, reason: "dado desatualizado" })) as unknown as typeof reviewWithModel;
const INPUT = { id: 7, claim: "O desemprego caiu a 5,6%", who: "Candidato Fulano", quote: "caiu a 5,6" };

test("runAiCheck: o título é gerado depois da revisão, com o veredito FINAL", async () => {
  process.env.MODEL_FACTCHECK = "checador";
  const chat = fakeChat({ verdict: "verdadeiro", explanation: "Bate com a PNAD.", sources: [SRC], confidence: 0.8 });
  const seen: { who: string; claim: string; verdict: string; explanation: string; signal: boolean }[] = [];
  const headline: CheckDeps["headline"] = async (i, signal) => {
    seen.push({ ...i, signal: !!signal });
    return `  Dado de ${i.verdict}  `;
  };
  const { result, note } = await runAiCheck(INPUT, { chatJson: chat.fn, reviewWithModel: REVIEW_CHANGED, headline });
  assert.deepEqual(seen, [{ who: "Candidato Fulano", claim: "O desemprego caiu a 5,6%", verdict: "falso", explanation: "Contradito pela PNAD.", signal: true }]);
  assert.equal(result.headline, "Dado de falso");
  assert.doesNotMatch(note!, /Título/);
});

test("runAiCheck: título gerado também quando o veredito final é sem_dados", async () => {
  process.env.MODEL_FACTCHECK = "checador";
  const chat = fakeChat({ verdict: "sem_dados", explanation: "Sem fonte.", sources: [], confidence: null }, []);
  const review = (async () => { throw new Error("fora do ar"); }) as unknown as typeof reviewWithModel;
  let verdict = "";
  const { result } = await runAiCheck(INPUT, { chatJson: chat.fn, reviewWithModel: review, headline: async (i) => ((verdict = i.verdict), "Não há dados confiáveis") });
  assert.equal(verdict, "sem_dados");
  assert.equal(result.headline, "Não há dados confiáveis");
});

test("runAiCheck: falha do título não derruba a checagem; título null e nota", async () => {
  process.env.MODEL_FACTCHECK = "checador";
  const chat = fakeChat({ verdict: "verdadeiro", explanation: "Bate.", sources: [SRC], confidence: 0.8 });
  const { result, note } = await runAiCheck(INPUT, { chatJson: chat.fn, reviewWithModel: REVIEW_CHANGED, headline: async () => { throw new Error("timeout"); } });
  assert.equal(result.verdict, "falso");
  assert.equal(result.headline, null);
  assert.match(note!, /Revisão v2 mudou o veredito/);
  assert.match(note!, /Título não gerado \(timeout\)\./);
  const ok = fakeChat({ verdict: "falso", explanation: "x", sources: [SRC], confidence: 0.8 });
  const sem = await runAiCheck(INPUT, { chatJson: ok.fn, reviewWithModel: (async () => { throw new Error("x"); }) as unknown as typeof reviewWithModel, headline: async () => "  " });
  assert.equal(sem.result.headline, null);
  assert.match(sem.note!, /Título não gerado \(resposta vazia\)/);
});

test("runAiCheck: título longo é cortado em 140 caracteres", async () => {
  process.env.MODEL_FACTCHECK = "checador";
  const chat = fakeChat({ verdict: "verdadeiro", explanation: "Bate.", sources: [SRC], confidence: 0.8 });
  const { result } = await runAiCheck(INPUT, { chatJson: chat.fn, reviewWithModel: REVIEW_CHANGED, headline: async () => "a".repeat(300) });
  assert.equal(result.headline!.length, HEADLINE_MAX);
});

test("cutHeadline: no limite fica igual; acima, corta na última palavra e fecha com reticências", () => {
  const exact = "x".repeat(HEADLINE_MAX);
  assert.equal(cutHeadline(exact), exact);
  const long = "palavra ".repeat(40).trim(); // 319 caracteres
  const cut = cutHeadline(long);
  assert.ok(cut.length <= HEADLINE_MAX);
  assert.ok(cut.endsWith("palavra…"), cut.slice(-20)); // não corta uma palavra ao meio
  assert.equal(cutHeadline("um dois, três quatro", 12), "um dois…"); // sem vírgula ou espaço pendurado antes das reticências
  const one = cutHeadline("a".repeat(300));
  assert.equal(one.length, HEADLINE_MAX);
  assert.ok(one.endsWith("…"));
});

test("runAiCheck: encerramento durante o título interrompe em vez de gravar sem título", async () => {
  process.env.MODEL_FACTCHECK = "checador";
  const chat = fakeChat({ verdict: "verdadeiro", explanation: "Bate.", sources: [SRC], confidence: 0.8 });
  const ac = new AbortController();
  await assert.rejects(runAiCheck(INPUT, { chatJson: chat.fn, reviewWithModel: REVIEW_CHANGED, headline: async () => { ac.abort(); throw new Error("abortado"); } }, ac.signal), /abortado/);
});

test("headlinePrompt: pede JSON com o veredito dado, sem reavaliar", () => {
  const m = headlinePrompt("Fulano", "O PIB cresceu 3%", "impreciso", "Cresceu 2,9%.");
  assert.match(m[0]!.content, /APENAS com um objeto JSON/);
  assert.match(m[1]!.content, /Veredito já decidido: "impreciso"/);
  assert.match(m[1]!.content, /\{"headline": "..."\}/);
});

test("factSchema da v1 é o mesmo usado aqui", () => {
  assert.equal(factSchema.parse({ verdict: "Sem Dados", explanation: "x" }).verdict, "sem_dados");
});
