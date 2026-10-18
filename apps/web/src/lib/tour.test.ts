import { test } from "node:test";
import assert from "node:assert/strict";
import { TOUR_STEPS, TOUR_STEP_MS, placeBalloon, tourMode } from "./tour";

test("tourMode: primeira visita mostra, já visto não", () => {
  assert.equal(tourMode("", false), "auto");
  assert.equal(tourMode("", true), "off");
});

test("tourMode: ?tour=0 desliga, ?tour=1 força, ?tv=1 desliga", () => {
  assert.equal(tourMode("?tour=0", false), "off");
  assert.equal(tourMode("?tour=1", true), "force");
  assert.equal(tourMode("?tv=1", false), "off");
  assert.equal(tourMode("?tv=1&tour=1", false), "force");
});

test("passos: no máximo 30 s no total", () => {
  assert.ok(TOUR_STEPS.length * TOUR_STEP_MS <= 30000);
});

const vp = { w: 375, h: 700 };
const bal = { w: 300, h: 140 };

test("placeBalloon: abaixo do alvo, centralizado e dentro da margem", () => {
  const p = placeBalloon({ x: 100, y: 50, w: 80, h: 40 }, bal, vp);
  assert.equal(p.side, "below");
  assert.equal(p.top, 50 + 40 + 12);
  assert.ok(p.left >= 12 && p.left + bal.w <= vp.w - 12);
});

test("placeBalloon: alvo na borda direita prende o balão e a setinha fica dentro dele", () => {
  const p = placeBalloon({ x: 330, y: 10, w: 36, h: 36 }, bal, vp);
  assert.equal(p.left, vp.w - 12 - bal.w);
  assert.equal(p.arrowX, bal.w - 18); // centro do alvo (348 - 63 = 285) preso à margem da setinha
});

test("placeBalloon: sem espaço embaixo vai para cima", () => {
  const p = placeBalloon({ x: 100, y: 600, w: 80, h: 40 }, bal, vp);
  assert.equal(p.side, "above");
  assert.equal(p.top, 600 - 12 - bal.h);
});

test("placeBalloon: não sai da tela quando nada cabe", () => {
  const p = placeBalloon({ x: 0, y: 100, w: 375, h: 500 }, bal, { w: 375, h: 700 });
  assert.ok(p.top >= 12 && p.top + bal.h <= 700 - 12);
});
