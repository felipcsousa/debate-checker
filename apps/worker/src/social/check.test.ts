import { test } from "node:test";
import assert from "node:assert/strict";
import type { z } from "zod";
import type { chatJson } from "../llm.ts";
import type { reviewWithModel } from "../v2/review.ts";
import { factSchema } from "../analysis.ts";
import { factcheckPrompt } from "../prompts.ts";
import { finalizeFirstPass, postFactcheckPrompt, runAiCheck, withAttempts } from "./check.ts";

const SRC = { title: "IBGE", url: "https://www.ibge.gov.br/pnad" };
const CIT = [{ url: "https://www.ibge.gov.br/pnad", title: "PNAD" }];

test("finalizeFirstPass: mantém só fontes que a busca devolveu", () => {
  const r = finalizeFirstPass({ verdict: "verdadeiro", explanation: " Confirmado. ", sources: [SRC, { title: "inventada", url: "https://inventado.example/x" }], confidence: 0.8 }, CIT);
  assert.deepEqual(r.sources, [{ title: "IBGE", url: "https://www.ibge.gov.br/pnad" }]);
  assert.equal(r.verdict, "verdadeiro");
  assert.equal(r.explanation, "Confirmado.");
  assert.equal(r.noSource, false);
});

test("finalizeFirstPass: sem fonte verificável, qualquer veredito vira sem_dados com confiança limitada", () => {
  const r = finalizeFirstPass({ verdict: "falso", explanation: "Não é verdade.", sources: [SRC], confidence: 0.9 }, []);
  assert.equal(r.verdict, "sem_dados");
  assert.equal(r.noSource, true);
  assert.equal(r.confidence, 0.3);
  assert.match(r.explanation, /^Não foi possível confirmar fontes confiáveis para esta afirmação\. Não é verdade\./);
  // sem_dados sem fonte continua sem_dados e não é marcado como regra aplicada
  assert.equal(finalizeFirstPass({ verdict: "sem_dados", explanation: "x", sources: [], confidence: null }, []).noSource, false);
});

test("postFactcheckPrompt: é o factcheckPrompt da v1, só com 'em debate' trocado por publicação", () => {
  const v1 = factcheckPrompt("Fulano", "O PIB cresceu 3%", "PIB cresceu 3");
  const post = postFactcheckPrompt("Fulano", "O PIB cresceu 3%", "PIB cresceu 3");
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

test("runAiCheck: checagem v1 + revisão v2; o resultado final é o da revisão", async () => {
  process.env.MODEL_FACTCHECK = "checador";
  const chat = fakeChat({ verdict: "verdadeiro", explanation: "Bate com a PNAD.", sources: [SRC], confidence: 0.8 });
  let reviewed: { claim: string; verdict: string | null; sources: number } | null = null;
  const review = (async (c: { claim: string; verdict: string | null; sources: unknown[] }) => {
    reviewed = { claim: c.claim, verdict: c.verdict, sources: c.sources.length };
    return { verdict: "impreciso", explanation: "Dois fatos, um errado.", sources: [SRC], confidence: 0.7, parts: [{ fact: "a", verdict: "verdadeiro" }, { fact: "b", verdict: "falso" }], changed: true, reason: "um dos fatos está errado" };
  }) as unknown as typeof reviewWithModel;
  const { result, note } = await runAiCheck({ id: 5, claim: "O desemprego caiu a 5,6%", who: "Candidato Fulano", quote: "caiu a 5,6" }, { chatJson: chat.fn, reviewWithModel: review });
  assert.equal(chat.seen[0]!.model, "checador");
  assert.ok(chat.seen[0]!.web, "a checagem usa busca na web");
  assert.ok(chat.seen[0]!.signal, "e tem prazo por tentativa");
  assert.deepEqual(reviewed, { claim: "O desemprego caiu a 5,6%", verdict: "verdadeiro", sources: 1 });
  assert.equal(result.verdict, "impreciso");
  assert.equal(result.parts.length, 2);
  assert.match(note!, /de "verdadeiro" para "impreciso": um dos fatos está errado/);
});

test("runAiCheck: se a revisão falha, vale a primeira checagem (com nota); se a checagem falha, lança", async () => {
  process.env.MODEL_FACTCHECK = "checador";
  const ok = fakeChat({ verdict: "falso", explanation: "Contradito.", sources: [SRC], confidence: 0.9 });
  const badReview = (async () => { throw new Error("timeout"); }) as unknown as typeof reviewWithModel;
  const { result, note } = await runAiCheck({ id: 1, claim: "x claim", who: "w", quote: "q" }, { chatJson: ok.fn, reviewWithModel: badReview });
  assert.equal(result.verdict, "falso");
  assert.deepEqual(result.parts, []);
  assert.match(note!, /Revisão v2 indisponível \(timeout\)/);

  const badChat = (async () => { throw new Error("sem rede"); }) as unknown as typeof chatJson;
  await assert.rejects(runAiCheck({ id: 1, claim: "x claim", who: "w", quote: "q" }, { chatJson: badChat, reviewWithModel: badReview }), /sem rede/);
});

test("factSchema da v1 é o mesmo usado aqui", () => {
  assert.equal(factSchema.parse({ verdict: "Sem Dados", explanation: "x" }).verdict, "sem_dados");
});
