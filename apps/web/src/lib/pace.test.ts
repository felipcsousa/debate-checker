import { test } from "node:test";
import assert from "node:assert/strict";
import type { Claim } from "@debate/shared";
import { checkPace, fmtPace } from "./pace";

let nextId = 1;
const claim = (check_ms: number | null, over: Partial<Claim> = {}): Claim => ({
  id: nextId++,
  segment_id: 1,
  start_ms: nextId * 1000,
  quote: "",
  claim: "",
  duplicate_of: null,
  status: "done",
  verdict: "verdadeiro",
  explanation: null,
  sources: [],
  confidence: null,
  check_ms,
  edited_by_editor: false,
  rev: 1,
  ...over,
});

test("checkPace: null com menos de 3 amostras válidas", () => {
  assert.equal(checkPace([]), null);
  assert.equal(checkPace([claim(60_000), claim(70_000)]), null);
  // sem medição, ocultas, duplicatas, em andamento e sem veredito não contam
  const out = [
    claim(null),
    claim(60_000, { status: "hidden" }),
    claim(60_000, { duplicate_of: 1 }),
    claim(60_000, { status: "checking" }),
    claim(60_000, { verdict: null }),
  ];
  assert.equal(checkPace([...out, claim(60_000), claim(70_000)]), null);
});

test("checkPace: mediana (ímpar e par)", () => {
  assert.equal(checkPace([claim(30_000), claim(90_000), claim(60_000)]), 60_000);
  assert.equal(checkPace([claim(30_000), claim(50_000), claim(70_000), claim(90_000)]), 60_000);
});

test("checkPace: só as 10 mais recentes (por start_ms) entram", () => {
  const old = Array.from({ length: 5 }, (_, i) => claim(500_000, { start_ms: i }));
  const recent = Array.from({ length: 10 }, (_, i) => claim(60_000, { start_ms: 1_000_000 + i }));
  assert.equal(checkPace([...old, ...recent]), 60_000);
  assert.equal(checkPace([...recent, ...old]), 60_000);
});

test("checkPace: outlier não puxa a mediana", () => {
  const c = [60_000, 62_000, 58_000, 61_000, 900_000].map((ms) => claim(ms));
  assert.equal(checkPace(c), 61_000);
});

test("fmtPace: formata e arredonda para 5 s", () => {
  assert.equal(fmtPace(44_000), "~45 s");
  assert.equal(fmtPace(1_000), "~5 s");
  assert.equal(fmtPace(57_000), "~55 s");
  assert.equal(fmtPace(58_000), "~1 min");
  assert.equal(fmtPace(100_000), "~1 min 40 s");
  assert.equal(fmtPace(103_000), "~1 min 45 s");
  assert.equal(fmtPace(120_000), "~2 min");
});
