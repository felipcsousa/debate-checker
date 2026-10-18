import assert from "node:assert/strict";
import { test } from "node:test";
import { audienceDisplay, simulatedAudience } from "./audience";

const START = "2026-10-18T20:00:00-03:00";
const T = Date.parse(START);
const HOUR = 60 * 60_000;

test("crescimento é monotônico, compartilhado e fica abaixo de 1.500", () => {
  let previous = 0;
  for (let now = T - 8 * HOUR; now <= T + 8 * HOUR; now += 15_000) {
    const count = simulatedAudience(now, T);
    assert.ok(count >= previous);
    assert.ok(count < 1500);
    assert.equal(simulatedAudience(now, T), count);
    previous = count;
  }
  assert.equal(simulatedAudience(T - 6 * HOUR, T), 280);
  assert.equal(simulatedAudience(T, T), 1420);
  assert.equal(simulatedAudience(T + 2 * HOUR, T), 1499);
});

test("às 20h de Brasília muda de aguardando para assistindo sem depender do editor", () => {
  assert.equal(audienceDisplay("idle", START, T - 1, null)?.waiting, true);
  assert.equal(audienceDisplay("idle", START, T, null)?.waiting, false);
  assert.equal(audienceDisplay("idle", "2026-10-18T23:00:00Z", T, null)?.waiting, false);
});

test("troca para a contagem real exatamente em 1.500 e acompanha altas e quedas", () => {
  assert.equal(audienceDisplay("live", START, T, 1499)?.count, 1420);
  assert.equal(audienceDisplay("live", START, T, 1500)?.count, 1500);
  assert.equal(audienceDisplay("live", START, T, 2345)?.count, 2345);
  assert.equal(audienceDisplay("live", START, T, 1700)?.count, 1700);
  assert.equal(audienceDisplay("live", START, T, 1200)?.count, 1420);
});

test("antes do início usa a curva; transmissão antecipada já usa audiência real", () => {
  assert.equal(audienceDisplay("idle", START, T - HOUR, 2000)?.count, simulatedAudience(T - HOUR, T));
  assert.deepEqual(audienceDisplay("live", START, T - HOUR, 2000), { count: 2000, waiting: false });
});

test("ausência ou falha da presença não vaza NaN nem reutiliza audiência do YouTube", () => {
  for (const real of [null, NaN, Infinity, -1]) {
    assert.equal(audienceDisplay("live", START, T, real)?.count, 1420);
  }
  assert.equal(audienceDisplay("idle", null, T, null), null);
  assert.equal(audienceDisplay("idle", "inválido", T, null), null);
  assert.deepEqual(audienceDisplay("live", null, T, null), { count: 1420, waiting: false });
});

test("contador desaparece quando o debate encerra", () => {
  assert.equal(audienceDisplay("ended", START, T, 2000), null);
  assert.equal(audienceDisplay("stopping", START, T, 2000), null);
});
