import { test } from "node:test";
import assert from "node:assert/strict";
import { preDebateText } from "./live";

// 24/10/2026 20h em Brasília (UTC−3) = 23h UTC
const START = "2026-10-24T23:00:00Z";
const START_30 = "2026-10-24T23:30:00Z";
const at = (iso: string) => Date.parse(iso);

test("preDebateText: sem horário previsto", () => {
  assert.equal(preDebateText(null, null), "Pré-debate");
  assert.equal(preDebateText("lixo", at("2026-10-24T12:00:00Z")), "Pré-debate");
});

test("preDebateText: hoje (e sem relógio) mostra só a hora", () => {
  assert.equal(preDebateText(START, null), "Pré-debate · começa às 20h");
  assert.equal(preDebateText(START, at("2026-10-24T13:00:00Z")), "Pré-debate · começa às 20h");
  assert.equal(preDebateText(START_30, at("2026-10-24T13:00:00Z")), "Pré-debate · começa às 20h30");
});

test("preDebateText: o dia vale em Brasília, não em UTC", () => {
  // 01h UTC do dia 25 ainda é 22h do dia 24 em Brasília: mesmo dia da largada (23h30 de 24/10)
  assert.equal(preDebateText("2026-10-25T02:30:00Z", at("2026-10-25T01:00:00Z")), "Pré-debate · começa às 23h30");
  // e 12h UTC do dia 24 é de manhã do mesmo dia
  assert.equal(preDebateText("2026-10-25T02:00:00Z", at("2026-10-24T12:00:00Z")), "Pré-debate · começa às 23h");
});

test("preDebateText: outro dia leva a data", () => {
  assert.equal(preDebateText(START, at("2026-10-20T12:00:00Z")), "Pré-debate · 24/10 às 20h");
  assert.equal(preDebateText(START_30, at("2026-10-01T12:00:00Z")), "Pré-debate · 24/10 às 20h30");
});

test("preDebateText: horário já passado, debate ainda parado", () => {
  assert.equal(preDebateText(START, at("2026-10-24T23:00:01Z")), "Pré-debate · começa em breve");
  assert.equal(preDebateText(START, at("2026-10-26T12:00:00Z")), "Pré-debate · começa em breve");
});
