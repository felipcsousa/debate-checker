import { test } from "node:test";
import assert from "node:assert/strict";
import { initialVersion, resolveVersion, versionsAvailable } from "./version";

const novo = { v1_history: false, v2_published: true };
const historico = { v1_history: true, v2_published: true };
const semV2 = { v1_history: false, v2_published: false };
const historicoSemV2 = { v1_history: true, v2_published: false };

test("initialVersion: a v2 é o padrão quando publicada, com ou sem histórico v1", () => {
  assert.equal(initialVersion(novo), "2");
  assert.equal(initialVersion(historico), "2");
});

test("initialVersion: sem v2 publicada, v1", () => {
  assert.equal(initialVersion(semV2), "1");
  assert.equal(initialVersion(historicoSemV2), "1");
  assert.equal(initialVersion({ v1_history: false }), "1");
});

test("versionsAvailable: debate novo tem só a v2, sem seletor", () => {
  assert.deepEqual(versionsAvailable(novo, true), { v2: true, selector: false });
});

test("versionsAvailable: histórico v1 com v2 publicada tem seletor", () => {
  assert.deepEqual(versionsAvailable(historico, true), { v2: true, selector: true });
});

test("versionsAvailable: v2 despublicada deixa só a v1, sem seletor, nos dois tipos", () => {
  assert.deepEqual(versionsAvailable(semV2, false), { v2: false, selector: false });
  assert.deepEqual(versionsAvailable(historicoSemV2, false), { v2: false, selector: false });
});

test("versionsAvailable: prévia do editor (v2 carregada, não publicada) tem seletor", () => {
  assert.deepEqual(versionsAvailable(semV2, true), { v2: true, selector: true });
  assert.deepEqual(versionsAvailable(historicoSemV2, true), { v2: true, selector: true });
});

test("resolveVersion: debate novo ignora ?v=1, não há v1 para escolher", () => {
  assert.equal(resolveVersion(novo, null, true), "2");
  assert.equal(resolveVersion(novo, "1", true), "2");
  assert.equal(resolveVersion(novo, "2", true), "2");
});

test("resolveVersion: histórico v1 abre na v2; ?v=1 escolhe a v1 e ?v=2 continua valendo", () => {
  assert.equal(resolveVersion(historico, null, true), "2");
  assert.equal(resolveVersion(historico, "1", true), "1");
  assert.equal(resolveVersion(historico, "2", true), "2");
});

test("resolveVersion: sem v2 publicada, v1 mesmo com ?v=2 (visitante comum)", () => {
  assert.equal(resolveVersion(semV2, "2", false), "1");
  assert.equal(resolveVersion(historicoSemV2, "2", false), "1");
});

test("resolveVersion: prévia do editor mostra a v2 com ?v=2 e a v1 sem pedido", () => {
  assert.equal(resolveVersion(semV2, "2", true), "2");
  assert.equal(resolveVersion(semV2, "1", true), "1");
  assert.equal(resolveVersion(semV2, null, true), "1");
});
