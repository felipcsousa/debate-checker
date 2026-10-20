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

// ---------- fila por serviço ----------

import { ArchiveSkippedError, parseRetryAfter, RateLimitError, ServiceQueue, archiveIntervalMs, saveToArchive } from "./archive.ts";

/** Relógio falso: `sleep` avança o tempo sozinho e respeita o sinal. */
function fakeClock() {
  let t = 1_000_000;
  return {
    now: () => t,
    sleep: async (ms: number, signal?: AbortSignal) => {
      if (signal?.aborted) return;
      t += ms;
    },
    advance: (ms: number) => void (t += ms),
  };
}

test("fila: intervalo mínimo entre pedidos e ordem por prioridade", async () => {
  const c = fakeClock();
  const q = new ServiceQueue({ name: "x", intervalMs: 20_000, now: c.now, sleep: c.sleep });
  const starts: [string, number][] = [];
  const job = (n: string) => async () => void starts.push([n, c.now()]);
  const t0 = c.now();
  await Promise.all([q.run(job("a")), q.run(job("b")), q.run(job("c"), { priority: 1 })]);
  assert.deepEqual(starts.map((s) => s[0]), ["a", "c", "b"]);
  assert.deepEqual(starts.map((s) => s[1] - t0), [0, 20_000, 40_000]);
});

test("fila: 429 com Retry-After pausa o serviço inteiro e o pedido volta sem contar tentativa", async () => {
  const c = fakeClock();
  const q = new ServiceQueue({ name: "x", intervalMs: 1000, now: c.now, sleep: c.sleep });
  const t0 = c.now();
  const calls: [string, number][] = [];
  let first = true;
  const a = q.run(async () => {
    calls.push(["a", c.now() - t0]);
    if (first) {
      first = false;
      throw new RateLimitError(429, 120_000);
    }
    return "A";
  });
  const b = q.run(async () => (calls.push(["b", c.now() - t0]), "B"));
  assert.deepEqual(await Promise.all([a, b]), ["A", "B"]);
  // a falha em 0, o serviço todo espera 120 s (b não passa na frente), a repete e só depois vem b
  assert.deepEqual(calls, [["a", 0], ["a", 120_000], ["b", 121_000]]);
});

test("fila: sem Retry-After o backoff dobra de 1 min até 30 min e zera no sucesso", async () => {
  const c = fakeClock();
  const q = new ServiceQueue({ name: "x", intervalMs: 0, now: c.now, sleep: c.sleep });
  const t0 = c.now();
  const at: number[] = [];
  let n = 0;
  await q.run(async () => {
    at.push(c.now() - t0);
    if (++n <= 7) throw new RateLimitError(503, null);
  });
  const min = 60_000;
  assert.deepEqual(at, [0, min, 3 * min, 7 * min, 15 * min, 31 * min, 61 * min, 91 * min]);
  const t1 = c.now();
  let m = 0;
  await q.run(async () => {
    if (++m === 1) throw new RateLimitError(429, null);
  });
  assert.equal(c.now() - t1, min); // voltou a 1 min
});

test("fila: erro comum não pausa; fila cheia descarta o mais antigo; abort tira da fila", async () => {
  const c = fakeClock();
  const q = new ServiceQueue({ name: "x", intervalMs: 10, maxQueue: 2, now: c.now, sleep: c.sleep });
  await assert.rejects(q.run(async () => { throw new Error("HTTP 500"); }), /500/);
  // o primeiro ocupa o worker; os três seguintes estouram a fila de 2
  const ran: string[] = [];
  const job = (n: string) => async () => void ran.push(n);
  const p1 = q.run(job("1"));
  const p2 = q.run(job("2"));
  const p3 = q.run(job("3"));
  const p4 = q.run(job("4"));
  const settled = await Promise.allSettled([p1, p2, p3, p4]);
  assert.equal(settled.filter((s) => s.status === "rejected" && s.reason instanceof ArchiveSkippedError).length, 2);
  assert.equal(ran.length, 2);

  const ac = new AbortController();
  const blocker = q.run(async () => {});
  const queued = q.run(async () => "no", { signal: ac.signal });
  ac.abort();
  await assert.rejects(queued, ArchiveSkippedError);
  await blocker;
});

test("parseRetryAfter: segundos, data HTTP e inválido", () => {
  assert.equal(parseRetryAfter("120", 0), 120_000);
  assert.equal(parseRetryAfter("Thu, 01 Jan 1970 00:02:00 GMT", 0), 120_000);
  assert.equal(parseRetryAfter("Thu, 01 Jan 1970 00:00:00 GMT", 10_000), 0);
  assert.equal(parseRetryAfter("logo", 0), null);
  assert.equal(parseRetryAfter(null, 0), null);
});

test("saveToArchive: 429 vira RateLimitError com o Retry-After do fetch injetado", async () => {
  const fetch429 = (async () => new Response(null, { status: 429, headers: { "Retry-After": "90" } })) as typeof fetch;
  await assert.rejects(saveToArchive("https://x.com/a", undefined, fetch429), (e: unknown) => e instanceof RateLimitError && e.status === 429 && e.retryAfterMs === 90_000);
  const fetch500 = (async () => new Response(null, { status: 500 })) as typeof fetch;
  await assert.rejects(saveToArchive("https://x.com/a", undefined, fetch500), (e: unknown) => !(e instanceof RateLimitError) && /500/.test(String(e)));
});

test("archiveIntervalMs: padrões por serviço e override", () => {
  assert.equal(archiveIntervalMs("web.archive.org", {}), 20_000);
  assert.equal(archiveIntervalMs("archive.today", {}), 30_000);
  assert.equal(archiveIntervalMs("archive.today", { SOCIAL_ARCHIVE_INTERVAL_MS: "5000" }), 5000);
  assert.equal(archiveIntervalMs("archive.today", { SOCIAL_ARCHIVE_INTERVAL_MS: "x" }), 30_000);
});
