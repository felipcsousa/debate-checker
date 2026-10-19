import { test } from "node:test";
import assert from "node:assert/strict";
import type { z } from "zod";
import type { chatJson } from "../llm.ts";
import { extractPostClaims, findLiteralQuote, mapExtraction, normalizeHarm, postExtractionSchema } from "./extract.ts";
import { postExtractionPrompt } from "./prompts.ts";

const TEXT = "Nosso governo gerou 2,5 milhões de empregos em 2024. O Brasil é o melhor país do mundo!\nA inflação ficou em 4,2% no ano passado, a menor em uma década.";

test("postExtractionSchema: aceita números como texto, dano em variações e lista nula", () => {
  const out = postExtractionSchema.parse({ claims: [{ quote: "q", claim: "afirmação longa", checkworthiness: "8,5", harm: "Médio", topic: null }, { quote: "q2", claim: "outra afirmação", checkworthiness: 42, harm: "ALTO" }] });
  assert.equal(out.claims[0]!.checkworthiness, 8.5);
  assert.equal(out.claims[0]!.harm, "medio");
  assert.equal(out.claims[1]!.checkworthiness, 10);
  assert.equal(out.claims[1]!.harm, "alto");
  assert.deepEqual(postExtractionSchema.parse({ claims: null }).claims, []);
  assert.throws(() => postExtractionSchema.parse({ claims: [{ quote: "q", claim: "x", checkworthiness: 5, harm: "alto" }] })); // claim curto demais
});

test("normalizeHarm: desconhecido vira médio", () => {
  assert.equal(normalizeHarm("baixa"), "baixo");
  assert.equal(normalizeHarm("high"), "alto");
  assert.equal(normalizeHarm(undefined), "medio");
  assert.equal(normalizeHarm("sei lá"), "medio");
});

test("findLiteralQuote: trecho exato, ignorando caixa/acento/espaços, ou a frase mais parecida", () => {
  assert.equal(findLiteralQuote("gerou 2,5 milhões de empregos em 2024", TEXT), "gerou 2,5 milhões de empregos em 2024");
  // caixa, acento e quebra de linha diferentes: devolve o trecho como está no original
  assert.equal(findLiteralQuote("GEROU 2,5 MILHOES  de empregos", TEXT), "gerou 2,5 milhões de empregos");
  // paráfrase: cai na frase mais parecida
  assert.equal(findLiteralQuote("A inflação foi de 4,2% no ano passado, menor em dez anos", TEXT), "A inflação ficou em 4,2% no ano passado, a menor em uma década.");
  // inventada
  assert.equal(findLiteralQuote("O desemprego caiu a 5%", TEXT), null);
  assert.equal(findLiteralQuote("", TEXT), null);
});

test("mapExtraction: citação literal garantida, sem repetição, ordenada por checabilidade e limitada", () => {
  const out = postExtractionSchema.parse({
    claims: [
      { quote: "O Brasil é o melhor país do mundo!", claim: "O Brasil é o melhor país do mundo", checkworthiness: 2, harm: "baixo" },
      { quote: "gerou 2,5 milhões de empregos em 2024", claim: "O governo gerou 2,5 milhões de empregos em 2024", checkworthiness: 9, harm: "alto", topic: "economia" },
      { quote: "GEROU 2,5 milhões de empregos em 2024", claim: "Repetida com outra caixa", checkworthiness: 9, harm: "alto" },
      { quote: "frase que o modelo inventou do nada", claim: "Afirmação sem lastro no texto original", checkworthiness: 10, harm: "alto" },
    ],
  });
  const r = mapExtraction(out, TEXT, null);
  assert.deepEqual(r.map((c) => c.quote), ["gerou 2,5 milhões de empregos em 2024", "O Brasil é o melhor país do mundo!"]);
  assert.equal(r[0]!.topic, "economia");
  assert.equal(r[1]!.topic, null);
  for (const c of r) assert.ok(TEXT.includes(c.quote), "quote precisa estar no texto");
  assert.equal(mapExtraction(out, TEXT, null, 1).length, 1);
});

test("mapExtraction: a citação também pode vir da transcrição", () => {
  const out = postExtractionSchema.parse({ claims: [{ quote: "cortamos os impostos em dez por cento", claim: "O governo cortou os impostos em 10%", checkworthiness: 7, harm: "medio" }] });
  const r = mapExtraction(out, "vídeo novo!", "Hoje cortamos os impostos em dez por cento para todos.");
  assert.equal(r[0]!.quote, "cortamos os impostos em dez por cento");
});

test("mapExtraction: sem citação válida, usa a própria afirmação como busca; senão descarta", () => {
  const out = postExtractionSchema.parse({ claims: [{ quote: "", claim: "gerou 2,5 milhões de empregos em 2024", checkworthiness: 5, harm: "medio" }] });
  assert.equal(mapExtraction(out, TEXT, null)[0]!.quote, "gerou 2,5 milhões de empregos em 2024");
});

test("extractPostClaims: usa MODEL_FAST, passa texto e transcrição ao modelo e devolve o mapeamento", async () => {
  process.env.MODEL_FAST = "rapido";
  let seen = { model: "", prompt: "" };
  const fn = (async (schema: z.ZodType<unknown>, o: { model: string; messages: { content: string }[] }) => {
    seen = { model: o.model, prompt: o.messages.map((m) => m.content).join("\n") };
    return { data: schema.parse({ claims: [{ quote: "A inflação ficou em 4,2% no ano passado", claim: "A inflação do Brasil em 2025 ficou em 4,2%", checkworthiness: 8, harm: "medio", topic: "economia" }] }), citations: [], model: o.model, provider: null };
  }) as unknown as typeof chatJson;
  const r = await extractPostClaims({ who: "Candidato a presidente Fulano", platform: "Bluesky", postedAt: "2026-10-01T00:00:00.000Z", text: TEXT, transcript: "e ainda falou de saúde" }, { chatJson: fn });
  assert.equal(seen.model, "rapido");
  assert.match(seen.prompt, /Candidato a presidente Fulano/);
  assert.match(seen.prompt, /TRANSCRIÇÃO DO VÍDEO\/ÁUDIO:\ne ainda falou de saúde/);
  assert.equal(r.length, 1);
  assert.equal(r[0]!.checkworthiness, 8);
});

test("postExtractionPrompt: pede no máximo 6 afirmações e as mesmas regras de imparcialidade da v1", () => {
  const m = postExtractionPrompt({ who: "X", platform: "x", postedAt: null, text: "t", transcript: null });
  assert.match(m[0]!.content, /imparcial e apartidário/);
  assert.match(m[1]!.content, /Máximo de 6 afirmações/);
  assert.match(m[1]!.content, /NÃO extraia: opiniões, promessas/);
});
