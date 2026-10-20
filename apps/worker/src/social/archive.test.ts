import assert from "node:assert/strict";
import test from "node:test";
import {
  archiveTodayLocation,
  rearchiveBackoffMs,
  recordRearchiveFailure,
  runRearchiveOnce,
  selectRearchive,
  type RearchiveState,
} from "./archive.ts";

const MIN = 60_000;

test("backoff: 15 min, 1 h, 6 h", () => {
  assert.equal(rearchiveBackoffMs(1), 15 * MIN);
  assert.equal(rearchiveBackoffMs(2), 60 * MIN);
  assert.equal(rearchiveBackoffMs(3), 360 * MIN);
  assert.equal(rearchiveBackoffMs(5), 360 * MIN);
});

test("seleção: published primeiro, respeita backoff, máximo de 5 e skip", () => {
  const now = 1_000_000_000;
  const cands = [
    { id: 1, url: "a", created_at: new Date(now - 1000) },
    { id: 2, url: "b", published: true, created_at: new Date(now - 5000) },
    { id: 3, url: "c", created_at: new Date(now - 100) },
    { id: 4, url: "d", created_at: new Date(now) },
    { id: 5, url: "e", created_at: new Date(now) },
  ];
  const state = new Map<number, RearchiveState>([
    [3, { failures: 1, nextAt: now + MIN }], // ainda esperando
    [4, { failures: 5, nextAt: now - MIN }], // esgotou
    [1, { failures: 2, nextAt: now - 1 }], // venceu
  ]);
  const got = selectRearchive(cands, state, now, 10, (id) => id === 5).map((c) => c.id);
  assert.deepEqual(got, [2, 1]);
  assert.deepEqual(selectRearchive(cands, new Map(), now, 1).map((c) => c.id), [2]);
});

test("recordRearchiveFailure acumula e agenda", () => {
  const st = new Map<number, RearchiveState>();
  assert.deepEqual(recordRearchiveFailure(st, 1, 100), { failures: 1, nextAt: 100 + 15 * MIN });
  assert.deepEqual(recordRearchiveFailure(st, 1, 200), { failures: 2, nextAt: 200 + 60 * MIN });
});

test("snapshot do archive.today", () => {
  assert.equal(archiveTodayLocation({ location: "https://archive.ph/AbC12" }, null), "https://archive.ph/AbC12");
  assert.equal(archiveTodayLocation({ refresh: "0;url=https://archive.today/xYz9Q" }, null), "https://archive.today/xYz9Q");
  assert.equal(archiveTodayLocation({}, "https://archive.ph/Zz9aB/image"), "https://archive.ph/Zz9aB/image");
  assert.equal(archiveTodayLocation({ location: "/wip/AbC12" }, "https://archive.ph/wip/AbC12"), null);
  assert.equal(archiveTodayLocation({}, "https://archive.ph/submit/"), null);
  assert.equal(archiveTodayLocation({}, "https://archive.ph/"), null);
  assert.equal(archiveTodayLocation({ location: "https://evil.example/AbC12" }, null), null);
  assert.equal(archiveTodayLocation({}, null), null);
});

test("runRearchiveOnce: grava no sucesso, registra falha, fallback só se ligado, sem rede", async () => {
  const saved: [number, string][] = [];
  const state = new Map<number, RearchiveState>();
  const base = {
    list: async () => [{ id: 1, url: "u1" }, { id: 2, url: "u2" }],
    setArchiveUrl: async (id: number, u: string) => void saved.push([id, u]),
    now: () => 0,
    state,
  };
  const n = await runRearchiveOnce(undefined, { ...base, save: async (u) => (u === "u1" ? "https://web.archive.org/web/20260101000000/u1" : null), saveToday: null });
  assert.equal(n, 1);
  assert.equal(saved.length, 1);
  assert.equal(state.get(2)?.failures, 1);
  const n2 = await runRearchiveOnce(undefined, { ...base, state: new Map(), save: async () => { throw new Error("x"); }, saveToday: async () => "https://archive.ph/AbC12" });
  assert.equal(n2, 2);
});
