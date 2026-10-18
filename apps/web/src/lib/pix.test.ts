import { test } from "node:test";
import assert from "node:assert/strict";
import type { ChatMessage } from "./chat";
import { PIX_TIERS, activePix, formatPix, pixHoldMs, pixTierHold, pixTierRange, pixTiming, type PixMessage } from "./pix";

const MIN = 60_000;
let nextId = 1;
const msg = (at: number, amount?: number): ChatMessage => ({
  id: nextId++,
  nick: "ana",
  text: "oi",
  at,
  ...(amount === undefined ? {} : { pix: { amount, currency: "BRL" } }),
});

test("pixHoldMs: faixas por valor (centavos)", () => {
  assert.equal(pixHoldMs(0), MIN);
  assert.equal(pixHoldMs(499), MIN);
  assert.equal(pixHoldMs(500), 2 * MIN);
  assert.equal(pixHoldMs(999), 2 * MIN);
  assert.equal(pixHoldMs(1000), 3 * MIN);
  assert.equal(pixHoldMs(1999), 3 * MIN);
  assert.equal(pixHoldMs(2000), 4 * MIN);
  assert.equal(pixHoldMs(4999), 4 * MIN);
  assert.equal(pixHoldMs(5000), 5 * MIN);
  assert.equal(pixHoldMs(1_000_000), 5 * MIN);
});

test("activePix: só Pix dentro do tempo, mais recentes primeiro", () => {
  const now = 10 * MIN;
  const plain = msg(now - 1000);
  const small = msg(now - MIN + 1, 100); // 1 min, falta 1 ms
  const smallOver = msg(now - MIN, 100); // venceu agora
  const big = msg(now - 4 * MIN, 5000); // 5 min, ainda vale
  const mid = msg(now - 2 * MIN, 1000); // 3 min, ainda vale
  const midOver = msg(now - 3 * MIN - 1, 1000);
  const out = activePix([plain, small, smallOver, big, mid, midOver], now);
  assert.deepEqual(
    out.map((m) => m.id),
    [small.id, mid.id, big.id],
  );
  assert.deepEqual(activePix([], now), []);
});

test("activePix: empate de horário desempata pelo id maior", () => {
  const a = msg(1000, 500);
  const b = msg(1000, 500);
  assert.deepEqual(
    activePix([a, b], 2000).map((m) => m.id),
    [b.id, a.id],
  );
});

test("pixTiming: decorrido limitado a [0, tempo]", () => {
  const m = msg(1000, 500) as PixMessage;
  assert.deepEqual(pixTiming(m, 31_000), { hold: 2 * MIN, ago: 30_000 });
  assert.deepEqual(pixTiming(m, 0), { hold: 2 * MIN, ago: 0 }); // relógio atrás
  assert.deepEqual(pixTiming(m, 10 * MIN), { hold: 2 * MIN, ago: 2 * MIN });
});

test("formatPix: centavos em reais, moeda inválida cai em BRL", () => {
  const nbsp = (s: string) => s.replace(/\s/g, " ");
  assert.equal(nbsp(formatPix({ amount: 1000, currency: "BRL" })), "R$ 10,00");
  assert.equal(nbsp(formatPix({ amount: 250, currency: "xx" })), "R$ 2,50");
});

test("PIX_TIERS: rótulos e bate com pixHoldMs nas bordas de cada faixa", () => {
  assert.deepEqual(
    PIX_TIERS.map((t) => `${pixTierRange(t)} · ${pixTierHold(t)}`),
    ["R$ 1 a 4,99 · 1 min", "R$ 5 a 9,99 · 2 min", "R$ 10 a 19,99 · 3 min", "R$ 20 a 49,99 · 4 min", "R$ 50 ou mais · 5 min"],
  );
  for (const [i, t] of PIX_TIERS.entries()) {
    assert.equal(pixHoldMs(t.min), t.holdMs);
    if (t.max !== null) {
      assert.equal(pixHoldMs(t.max), t.holdMs);
      assert.equal(t.max + 1, PIX_TIERS[i + 1].min); // sem buraco entre faixas
    }
  }
  assert.equal(pixHoldMs(50), PIX_TIERS[0].holdMs); // abaixo do mínimo
});
