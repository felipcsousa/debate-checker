import { test } from "node:test";
import assert from "node:assert/strict";
import { Pacer, FRAME_BYTES, FRAME_MS } from "./audio.ts";
import { ClockMap, StallWatchdog, liveResumeMs } from "./clock.ts";
import { isTransientDbError, withRetry, DB_RETRY_DELAYS_MS } from "./retry.ts";
import { nextSessionNo, prefixSpeaker, sessionOfLabel } from "./speakerLabels.ts";
import { SEGMENT_MAX_ATTEMPTS, segmentOutcome, shouldReanalyzeSkipped } from "./analysis.ts";

// ---------- rótulos por sessão ----------
test("prefixSpeaker: 1ª sessão rótulo puro, depois N:rótulo", () => {
  assert.equal(prefixSpeaker("A", 1), "A");
  assert.equal(prefixSpeaker("A", 2), "2:A");
  assert.equal(prefixSpeaker("B", 3), "3:B");
  assert.equal(prefixSpeaker(null, 3), null);
  assert.equal(prefixSpeaker("", 2), null);
});

test("sessionOfLabel e nextSessionNo", () => {
  assert.equal(sessionOfLabel("A"), 1);
  assert.equal(sessionOfLabel("3:B"), 3);
  assert.equal(nextSessionNo([], false), 1);
  assert.equal(nextSessionNo(["A", "B"], true), 2);
  assert.equal(nextSessionNo(["A", "2:A", "3:B"], true), 4);
  assert.equal(nextSessionNo([null], true), 2); // há segmentos sem rótulo: sessão nova mesmo assim
});

// ---------- relógio ----------
test("liveResumeMs: ao vivo soma a lacuna de parede; gravado não", () => {
  assert.equal(liveResumeMs(60_000, 8_000, true), 68_000);
  assert.equal(liveResumeMs(60_000, 8_000, false), 60_000);
  assert.equal(liveResumeMs(0, 8_000, true), 0);
  assert.equal(liveResumeMs(60_000, null, true), 60_000);
  assert.equal(liveResumeMs(60_000, -5, true), 60_000);
  assert.equal(liveResumeMs(60_000, 1e12, true), 60_000 + 12 * 3600_000);
});

test("ClockMap: lacuna no meio da sessão desloca os tempos seguintes", () => {
  const c = new ClockMap();
  c.reset();
  for (let i = 0; i < 10; i++) c.onFrame(i * 50, 50); // 0..500 ms contínuos
  for (let i = 0; i < 10; i++) c.onFrame(60_500 + i * 50, 50); // salto de 60 s
  assert.equal(c.toClock(0), 0);
  assert.equal(c.toClock(400), 400);
  assert.equal(c.toClock(500), 60_500);
  assert.equal(c.toClock(750), 60_750);
});

test("ClockMap: sessão nova começando em outro ponto do relógio", () => {
  const c = new ClockMap();
  c.reset();
  c.onFrame(120_000, 50);
  c.onFrame(120_050, 50);
  assert.equal(c.toClock(0), 120_000);
  assert.equal(c.toClock(90), 120_090);
});

test("Pacer.pushJump avança o relógio depois do áudio enfileirado, sem esperar a lacuna", () => {
  const p = new Pacer(1_000, 60_000);
  const frames: number[] = [];
  p.on("frame", (_f: Buffer, startMs: number) => frames.push(startMs));
  p.push(Buffer.alloc(FRAME_BYTES * 3));
  p.pushJump(30_000);
  p.push(Buffer.alloc(FRAME_BYTES * 2));
  p.tick(Date.now() + 10_000);
  assert.deepEqual(frames, [1_000, 1_050, 1_100, 1_150 + 30_000, 1_200 + 30_000]);
  assert.equal(p.audioMs, 1_250 + 30_000);
  assert.equal(FRAME_MS, 50);
});

test("Pacer sem salto: relógio contínuo", () => {
  const p = new Pacer(0, 60_000);
  const frames: number[] = [];
  p.on("frame", (_f: Buffer, startMs: number) => frames.push(startMs));
  p.push(Buffer.alloc(FRAME_BYTES * 2));
  p.tick(Date.now() + 10_000);
  assert.deepEqual(frames, [0, 50]);
});

// ---------- vigia ----------
test("StallWatchdog: 30 s de áudio sem evento → travado; evento zera", () => {
  const w = new StallWatchdog(30_000);
  for (let i = 0; i < 599; i++) w.onAudio(50);
  assert.equal(w.stalled, false);
  w.onAudio(50);
  assert.equal(w.stalled, true);
  w.onEvent();
  assert.equal(w.stalled, false);
});

// ---------- retentativas ----------
test("isTransientDbError", () => {
  assert.equal(isTransientDbError(Object.assign(new Error("x"), { code: "ECONNREFUSED" })), true);
  assert.equal(isTransientDbError(new Error("Connection terminated unexpectedly")), true);
  assert.equal(isTransientDbError(Object.assign(new Error("x"), { code: "57P01" })), true);
  assert.equal(isTransientDbError(Object.assign(new Error("x"), { code: "08006" })), true);
  assert.equal(isTransientDbError(Object.assign(new Error("x"), { code: "23505" })), false);
  assert.equal(isTransientDbError(Object.assign(new Error("x"), { code: "42P01" })), false);
});

test("withRetry: tenta de novo com o backoff e devolve o sucesso", async () => {
  const waits: number[] = [];
  let n = 0;
  const r = await withRetry(
    async (attempt) => {
      n++;
      if (attempt < 3) throw new Error("ECONNREFUSED");
      return "ok";
    },
    { sleepFn: async (ms) => void waits.push(ms) },
  );
  assert.equal(r, "ok");
  assert.equal(n, 4);
  assert.deepEqual(waits, [1000, 2000, 4000]);
});

test("withRetry: esgota (~60 s) e relança; erro de SQL não repete", async () => {
  assert.ok(DB_RETRY_DELAYS_MS.reduce((a, b) => a + b, 0) >= 55_000);
  const waits: number[] = [];
  await assert.rejects(withRetry(async () => { throw new Error("down"); }, { sleepFn: async (ms) => void waits.push(ms) }), /down/);
  assert.equal(waits.length, DB_RETRY_DELAYS_MS.length);
  let calls = 0;
  await assert.rejects(
    withRetry(async () => { calls++; throw Object.assign(new Error("dup"), { code: "23505" }); }, { sleepFn: async () => undefined }),
    /dup/,
  );
  assert.equal(calls, 1);
});

// ---------- varredura ----------
test("shouldReanalyzeSkipped: só quando o falante resolvido é candidato", () => {
  const cands = [{ id: "lula", name: "Lula", color: "#f00" }, { id: "bolsonaro", name: "B", color: "#00f" }];
  assert.equal(shouldReanalyzeSkipped("lula", cands), true);
  assert.equal(shouldReanalyzeSkipped("mediador", cands), false);
  assert.equal(shouldReanalyzeSkipped("outro", cands), false);
  assert.equal(shouldReanalyzeSkipped(null, cands), false);
});

test("segmentOutcome: extração falhou → segmento continua 'pending' (a varredura repete), nunca 'done' sem as afirmações", () => {
  assert.equal(segmentOutcome(true, true, 1), "done");
  // nota ok, extração falhou: não pode virar 'done' (a varredura só revisita 'pending')
  assert.equal(segmentOutcome(true, false, 1), "pending");
  assert.equal(segmentOutcome(false, true, 1), "pending");
  assert.equal(segmentOutcome(false, false, 1), "pending");
  // a tentativa seguinte que dá certo fecha o segmento
  assert.equal(segmentOutcome(true, true, 2), "done");
  // limite de tentativas: desiste com 'error'
  assert.equal(segmentOutcome(true, false, SEGMENT_MAX_ATTEMPTS - 1), "pending");
  assert.equal(segmentOutcome(true, false, SEGMENT_MAX_ATTEMPTS), "error");
  assert.equal(segmentOutcome(false, false, SEGMENT_MAX_ATTEMPTS), "error");
});
