import { test } from "node:test";
import assert from "node:assert/strict";
import type { z } from "zod";
import type { chatJson } from "../llm.ts";
import { MATCH_MIN_SCORE, confirmMatch, decideMatch, jaccard, poolItem, rankCandidates, tokenize, worthConfirming } from "./match.ts";
import { computePriority, maxReach, postReach, reachFactor } from "./priority.ts";

/** chatJson falso: valida a resposta enlatada com o schema real e registra as chamadas. */
function fakeChat(answer: unknown) {
  const calls: { model: string; prompt: string }[] = [];
  const fn = (async (schema: z.ZodType<unknown>, o: { model: string; messages: { content: string }[] }) => {
    calls.push({ model: o.model, prompt: o.messages.map((m) => m.content).join("\n") });
    return { data: schema.parse(answer), citations: [], model: o.model, provider: null };
  }) as unknown as typeof chatJson;
  return { fn, calls };
}

test("tokenize: minúsculas, sem acento, sem stopwords, números preservados", () => {
  assert.deepEqual([...tokenize("O desemprego caiu para 5,6% em 2024, segundo o IBGE")].sort(), ["2024", "5.6", "caiu", "desemprego", "ibge"]);
  assert.deepEqual([...tokenize("Foram R$ 1.500.000 em Saúde")].sort(), ["1500000", "foram", "saude"].sort());
  assert.ok(tokenize("de a o e").size === 0);
});

test("jaccard: interseção sobre união; vazio dá 0", () => {
  assert.equal(jaccard(new Set(["a", "b"]), new Set(["b", "c"])), 1 / 3);
  assert.equal(jaccard(new Set(["a"]), new Set(["a"])), 1);
  assert.equal(jaccard(new Set(), new Set(["a"])), 0);
});

test("rankCandidates: as 8 mais parecidas, ordenadas; empate vai para a mais recente", () => {
  const pool = [
    poolItem("fact_check", 1, "O desemprego caiu para 5,6% em 2024"),
    poolItem("fact_check", 2, "A inflação subiu para 8% em 2022"),
    poolItem("debate_claim", 3, "O desemprego é de 5,6% no Brasil em 2024"),
    poolItem("fact_check", 4, "Futebol brasileiro ganhou cinco copas"),
  ];
  const r = rankCandidates("O desemprego caiu para 5,6% em 2024", pool);
  assert.deepEqual(r.map((c) => c.item.id), [1, 3]);
  assert.equal(r[0]!.score, 1);
  // nenhuma palavra em comum não vira candidata
  assert.deepEqual(rankCandidates("Chuva forte no sul", pool), []);
  // limite
  const many = Array.from({ length: 20 }, (_, i) => poolItem("fact_check", i + 1, "desemprego caiu 2024"));
  const top = rankCandidates("desemprego caiu 2024", many);
  assert.equal(top.length, 8);
  assert.equal(top[0]!.item.id, 20); // empate: a mais recente primeiro
});

test("worthConfirming: só acima de 0,2", () => {
  const c = [{ item: poolItem("fact_check", 1, "x"), score: 0.2 }, { item: poolItem("fact_check", 2, "y"), score: 0.21 }];
  assert.equal(MATCH_MIN_SCORE, 0.2);
  assert.deepEqual(worthConfirming(c).map((x) => x.item.id), [2]);
});

test("confirmMatch: sem candidata acima de 0,2 não chama o modelo", async () => {
  const { fn, calls } = fakeChat({ match: 1 });
  const r = await confirmMatch("desemprego caiu", [{ item: poolItem("fact_check", 1, "x"), score: 0.1 }], { chatJson: fn });
  assert.equal(r, null);
  assert.equal(calls.length, 0);
});

test("confirmMatch: o modelo escolhe pelo número; fora da faixa ou null = nenhuma", async () => {
  process.env.MODEL_FAST = "modelo-rapido";
  const cands = [
    { item: poolItem("fact_check", 10, "A"), score: 0.9 },
    { item: poolItem("debate_claim", 20, "B"), score: 0.5 },
  ];
  const a = fakeChat({ match: 2, reason: "mesmo número" });
  assert.equal((await confirmMatch("x", cands, { chatJson: a.fn }))!.item.id, 20);
  assert.equal(a.calls[0]!.model, "modelo-rapido");
  assert.match(a.calls[0]!.prompt, /\[1\] A\n\[2\] B/);
  assert.equal(await confirmMatch("x", cands, { chatJson: fakeChat({ match: null }).fn }), null);
  assert.equal(await confirmMatch("x", cands, { chatJson: fakeChat({ match: "null" }).fn }), null);
  assert.equal(await confirmMatch("x", cands, { chatJson: fakeChat({ match: 3 }).fn }), null);
  assert.equal(await confirmMatch("x", cands, { chatJson: fakeChat({ match: "[1]" }).fn }).then((r) => r!.item.id), 10);
});

test("decideMatch: checagem existente, afirmação de debate ou nova", async () => {
  process.env.MODEL_FAST = "m";
  const pool = [poolItem("fact_check", 7, "O desemprego caiu para 5,6% em 2024"), poolItem("debate_claim", 9, "A dívida pública chegou a 78% do PIB em 2024")];
  const same = await decideMatch("O desemprego caiu a 5,6% em 2024", pool, { chatJson: fakeChat({ match: 1 }).fn });
  assert.equal(same.type, "fact_check");
  assert.equal(same.type === "fact_check" && same.id, 7);
  assert.ok(same.type === "fact_check" && same.score > MATCH_MIN_SCORE && same.score < 1);
  const d = await decideMatch("A dívida pública chegou a 78% do PIB em 2024", pool, { chatJson: fakeChat({ match: 1 }).fn });
  assert.equal(d.type, "debate_claim");
  assert.equal(d.type === "debate_claim" && d.id, 9);
  // o modelo recusa (número diferente): afirmação nova
  assert.deepEqual(await decideMatch("O desemprego caiu a 5,6% em 2024", pool, { chatJson: fakeChat({ match: null }).fn }), { type: "new" });
  // sem nenhuma parecida: nem chama o modelo
  const never = fakeChat({ match: 1 });
  assert.deepEqual(await decideMatch("Chuva forte no sul", pool, { chatJson: never.fn }), { type: "new" });
  assert.equal(never.calls.length, 0);
});

test("decideMatch: o score de uma repetição nunca chega a 1 (1 é 'criou a checagem')", async () => {
  process.env.MODEL_FAST = "m";
  const pool = [poolItem("fact_check", 1, "Desemprego caiu 2024")];
  const d = await decideMatch("Desemprego caiu 2024", pool, { chatJson: fakeChat({ match: 1 }).fn });
  assert.equal(d.type === "fact_check" && d.score, 0.99);
});

// ---------- prioridade ----------
test("reachFactor: 0,5 sem alcance, 1 a partir de 10 milhões", () => {
  assert.equal(reachFactor(0), 0.5);
  assert.equal(reachFactor(-5), 0.5);
  assert.equal(reachFactor(Number.NaN), 0.5);
  assert.ok(Math.abs(reachFactor(9_999_999) - 1) < 1e-6);
  assert.equal(reachFactor(1e9), 1);
  assert.ok(reachFactor(1000) < reachFactor(100_000));
});

test("computePriority: checabilidade × dano × alcance, limitada a 0–100", () => {
  assert.equal(computePriority(10, "alto", 1e8), 100);
  assert.equal(computePriority(0, "alto", 1e8), 0);
  assert.equal(computePriority(10, "alto", 0), 50);
  assert.equal(computePriority(10, "medio", 0), 42.5);
  assert.equal(computePriority(10, "baixo", 0), 30);
  assert.equal(computePriority(5, "alto", 1e8), 50);
  assert.equal(computePriority(99, "alto", 1e8), 100);
  assert.equal(computePriority(-3, "alto", 1e8), 0);
  assert.ok(computePriority(8, "alto", 1_000_000) > computePriority(8, "baixo", 1_000_000));
  assert.ok(computePriority(8, "alto", 1_000_000) > computePriority(8, "alto", 1_000));
});

test("postReach: visualizações, senão seguidores; maxReach pega o maior", () => {
  assert.equal(postReach({ views: 500 }, 10_000), 500);
  assert.equal(postReach({ likes: 3 }, 10_000), 10_000);
  assert.equal(postReach({ views: 0 }, 7), 7);
  assert.equal(postReach(null, null), 0);
  assert.equal(maxReach([5, 900, 20]), 900);
  assert.equal(maxReach([]), 0);
});
