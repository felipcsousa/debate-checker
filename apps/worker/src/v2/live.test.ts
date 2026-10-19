import { test } from "node:test";
import assert from "node:assert/strict";
import { buildSpeakerMaps } from "@debate/shared";
import { CANDS, MAPS, seg, words } from "./fixtures.ts";
import { ATTRIBUTION_MAX_WAIT_MS, ERROR_RETRY_CYCLES, ERROR_RETRY_MS, TURN_BACKOFF_MS, awaitingAttribution, canRetry, closedTurns, onTurnFailure, type RetryState } from "./live.ts";
import { buildTurns, TURN_GAP_MS, type TurnSegment } from "./turns.ts";

const closed = (segs: TurnSegment[], maps = MAPS, final = false) => closedTurns(buildTurns(segs, maps, CANDS), segs, maps, final).map((t) => t.person + ":" + t.start_ms / 1000);

/** fala ainda sem atribuição por fala da IA: resolve pelo mapa do rótulo (da IA), mas speaker_ai é null */
const pending = (label: string, startS: number, endS: number, id: number, text = words(20)): TurnSegment => ({
  id,
  speaker_label: label,
  speaker_override: null,
  speaker_ai: null,
  start_ms: startS * 1000,
  end_ms: endS * 1000,
  text,
});

test("closedTurns: o turno aberto (última fala do debate) não fecha", () => {
  const segs = [seg("mediador", 0, 10), seg("lula", 12, 40, words(30), 1)];
  assert.deepEqual(closed(segs), []);
});

test("closedTurns: fecha quando outra pessoa fala de verdade depois do fim (candidato, mediador, jornalista, eleitor)", () => {
  for (const other of ["flavio", "mediador", "jornalista", "eleitor"]) {
    const segs = [seg("lula", 0, 30, words(30), 1), seg(other, 31, 45, words(20), 2)];
    assert.deepEqual(closed(segs), ["lula:0"], other);
  }
});

test("closedTurns: interjeição curta de outro não fecha; fala curta do mediador também não", () => {
  const segs = [seg("lula", 0, 30, words(30), 1), seg("flavio", 31, 33, "Mentira!", 2), seg("mediador", 34, 36, "Respeite o tempo.", 3)];
  assert.deepEqual(closed(segs), []);
});

test("closedTurns: a mídia passar de end_ms + 30 s fecha mesmo sem fala de outro (intervalo comercial, silêncio)", () => {
  const segs = [seg("lula", 0, 30, words(30), 1), seg("intervalo", 31, 30 + TURN_GAP_MS / 1000, words(40), 2)];
  assert.deepEqual(closed(segs), []); // até 30 s depois do fim ainda não
  const later = [...segs, seg("intervalo", 61, 62, words(40), 3)];
  assert.deepEqual(closed(later), ["lula:0"]);
});

test("closedTurns: intervalo (BREAK) não conta como quem fecha o turno", () => {
  const segs = [seg("lula", 0, 30, words(30), 1), seg("intervalo", 31, 50, words(40), 2)];
  assert.deepEqual(closed(segs), []);
});

test("closedTurns: não fecha enquanto uma fala do turno ou a que o fechou espera atribuição de falante", () => {
  const maps = buildSpeakerMaps([{ label: "A", person: "lula", source: "ai" }, { label: "B", person: "flavio", source: "ai" }]);
  // a fala que fecharia o turno ainda não tem speaker_ai: pode ser do mesmo Lula
  const closer = [pending("A", 0, 30, 1, words(30)), pending("B", 31, 50, 2, words(30))];
  assert.deepEqual(closed(closer, maps), []);
  // com speaker_ai, fecha
  const done = closer.map((s) => ({ ...s, speaker_ai: s.speaker_label === "A" ? "lula" : "flavio" }));
  assert.deepEqual(closed(done, maps), ["lula:0"]);
  // fala sem atribuição no meio do turno, não resolvida: bloqueia
  const middle = [seg("lula", 0, 20, words(30), 1), pending("Z", 21, 30, 2, words(20)), seg("lula", 31, 50, words(30), 3), seg("flavio", 51, 80, words(30), 4)];
  assert.deepEqual(closed(middle, maps), []);
  // fala curta (< 6 palavras) não bloqueia
  const short = [seg("lula", 0, 20, words(30), 1), pending("Z", 21, 22, 2, "ahn tá"), seg("lula", 23, 50, words(30), 3), seg("flavio", 51, 80, words(30), 4)];
  assert.deepEqual(closed(short, maps), ["lula:0"]);
});

test("closedTurns: espera por atribuição só vale para falas recentes (a IA já desistiu das antigas)", () => {
  const maps = buildSpeakerMaps([{ label: "A", person: "lula", source: "ai" }]);
  const old = pending("A", 0, 30, 1, words(30));
  const segs = [old, seg("flavio", 31, 60, words(30), 2), seg("flavio", 60 + ATTRIBUTION_MAX_WAIT_MS / 1000 + 5, 60 + ATTRIBUTION_MAX_WAIT_MS / 1000 + 20, words(30), 3)];
  assert.deepEqual(closed(segs, maps), ["lula:0", "flavio:31"]);
});

test("closedTurns: com final (debate encerrado) fecha tudo, inclusive o último turno", () => {
  const segs = [seg("lula", 0, 30, words(30), 1)];
  assert.deepEqual(closed(segs, MAPS, true), ["lula:0"]);
});

test("awaitingAttribution: override, speaker_ai, mapa do editor ou fala curta dispensam a espera", () => {
  const maps = buildSpeakerMaps([{ label: "A", person: "lula", source: "editor" }]);
  assert.equal(awaitingAttribution(pending("B", 0, 5, 1), MAPS), true);
  assert.equal(awaitingAttribution({ ...pending("B", 0, 5, 1), speaker_ai: "lula" }, MAPS), false);
  assert.equal(awaitingAttribution({ ...pending("B", 0, 5, 1), speaker_override: "lula" }, MAPS), false);
  assert.equal(awaitingAttribution(pending("A", 0, 5, 1), maps), false);
  assert.equal(awaitingAttribution(pending("B", 0, 5, 1, "uma duas três"), MAPS), false);
});

test("closedTurns: vários candidatos — fala real de qualquer outro fecha", () => {
  const segs = [seg("lula", 0, 30, words(30), 1), seg("ciro", 31, 60, words(30), 2), seg("marina", 61, 90, words(30), 3)];
  const four = [...CANDS, { id: "ciro", name: "Ciro", color: "#0a0" }, { id: "marina", name: "Marina", color: "#080" }];
  const r = closedTurns(buildTurns(segs, MAPS, four), segs, MAPS).map((t) => t.person);
  assert.deepEqual(r, ["lula", "ciro"]);
});

test("awaitingAttribution: speaker_ai_reason não nulo (a IA já tentou, incerta ou falhou) não bloqueia", () => {
  assert.equal(awaitingAttribution({ ...pending("B", 0, 5, 1), speaker_ai_reason: "incerto" }, MAPS), false);
  assert.equal(awaitingAttribution({ ...pending("B", 0, 5, 1), speaker_ai_reason: null }, MAPS), true);
  const maps = buildSpeakerMaps([{ label: "A", person: "lula", source: "ai" }]);
  const tried = [{ ...pending("A", 0, 30, 1, words(30)), speaker_ai_reason: "incerto" }, seg("flavio", 31, 60, words(30), 2)];
  assert.deepEqual(closed(tried, maps), ["lula:0"]);
});

test("closedTurns: não espera uma fala se alguma fala POSTERIOR já foi atribuída (a fila é FIFO)", () => {
  const maps = buildSpeakerMaps([{ label: "A", person: "lula", source: "ai" }]);
  const waiting = [pending("A", 0, 30, 1, words(30)), seg("flavio", 31, 60, words(30), 2)];
  assert.deepEqual(closed(waiting, maps), []); // ainda esperando
  const later = [...waiting, { ...seg(null, 61, 80, words(30), 3), speaker_ai: "mediador" }];
  assert.deepEqual(closed(later, maps), ["lula:0", "flavio:31"]);
});

test("closedTurns: fala sem atribuição logo ANTES do turno também segura (o início do turno poderia andar para trás)", () => {
  const maps = buildSpeakerMaps([{ label: "Z", person: "lula", source: "ai" }]);
  const segs = [seg("mediador", 0, 5, words(20), 1), pending("Z", 6, 20, 2, words(20)), seg("lula", 21, 50, words(30), 3), seg("flavio", 51, 80, words(30), 4)];
  assert.deepEqual(closed(segs, maps), []);
  // depois de atribuída (speaker_ai), libera
  const done = segs.map((x) => (x.id === 2 ? { ...x, speaker_ai: "mediador" } : x));
  assert.deepEqual(closed(done, maps), ["lula:21"]);
  // mais de 60 s antes do turno: não segura
  const far = [pending("Z", 0, 10, 2, words(20)), seg("mediador", 11, 100, words(40), 5), seg("lula", 101, 130, words(30), 3), seg("flavio", 131, 160, words(30), 4)];
  assert.ok(closed(far, maps).includes("lula:101"));
});

test("closedTurns: a guarda para trás para no fim do turno anterior", () => {
  const maps = buildSpeakerMaps([{ label: "Z", person: "lula", source: "ai" }]);
  // fala pendente DENTRO do turno anterior do flavio (antes do fim dele) não segura o turno do lula que vem depois
  const segs = [seg("flavio", 0, 30, words(30), 1), seg("flavio", 31, 50, words(30), 2), seg("lula", 52, 80, words(30), 3), seg("flavio", 81, 110, words(30), 4)];
  const withPending = [...segs, { ...pending("Z", 10, 12, 9, words(10)), speaker_ai: "flavio", speaker_ai_reason: null }];
  assert.ok(closed(withPending, maps).includes("lula:52"));
});

test("closedTurns: fala real de outro que começa depois do início da última fala do turno fecha, mesmo sobreposta ao fim dela", () => {
  // lula fala de 0 a 40 em duas falas; a interrupção do flavio começa em 35 (antes do end_ms 40 da última fala de lula)
  const segs = [seg("lula", 0, 20, words(30), 1), seg("lula", 21, 40, words(30), 2), seg("flavio", 35, 60, words(30), 3)];
  assert.deepEqual(closed(segs), ["lula:0", "flavio:35"].slice(0, 1));
  // fala do outro que começa ANTES da última fala do turno não é fecho (buildTurns a trata na ordem de start_ms)
  const before = [seg("lula", 0, 20, words(30), 1), seg("flavio", 10, 25, words(30), 3), seg("lula", 21, 40, words(30), 2)];
  assert.ok(!closed(before).includes("lula:21"));
});

test("onTurnFailure: backoff 15 s e 45 s; na 3ª falha esgota o ciclo (grava error) e tenta de novo em 3 min, por 3 ciclos", () => {
  let st: RetryState | undefined;
  const t0 = 1_000_000;
  let r = onTurnFailure(st, t0);
  assert.deepEqual([r.exhausted, r.state.nextAt - t0], [false, TURN_BACKOFF_MS[0]]);
  assert.equal(canRetry(r.state, t0 + 1000), false);
  assert.equal(canRetry(r.state, t0 + TURN_BACKOFF_MS[0]), true);
  r = onTurnFailure(r.state, t0);
  assert.deepEqual([r.exhausted, r.state.nextAt - t0], [false, TURN_BACKOFF_MS[1]]);
  r = onTurnFailure(r.state, t0);
  assert.deepEqual([r.exhausted, r.state.nextAt - t0, r.state.fails], [true, ERROR_RETRY_MS, 0]);
  for (let c = 2; c <= ERROR_RETRY_CYCLES; c++) {
    for (let i = 0; i < 3; i++) r = onTurnFailure(r.state, t0);
    assert.equal(r.exhausted, true);
    assert.equal(r.state.nextAt, t0 + ERROR_RETRY_MS);
  }
  for (let i = 0; i < 3; i++) r = onTurnFailure(r.state, t0);
  assert.equal(r.state.nextAt, Infinity); // desistiu
  assert.equal(canRetry(r.state, t0 + 1e12), false);
  assert.equal(canRetry(undefined, 0), true);
});
