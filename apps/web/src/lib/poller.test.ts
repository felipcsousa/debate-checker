import { test } from "node:test";
import assert from "node:assert/strict";
import { pollDelay, startPoller, type PollContext, type PollerConfig, type PollResult } from "./poller";

/** Relógio, aleatório e visibilidade falsos; `advance` dispara os timers em ordem e solta as promessas entre eles. */
function fakeEnv(random: () => number = () => 0.5) {
  let now = 0;
  let seq = 0;
  let hidden = false;
  const timers = new Map<number, { at: number; fn: () => void }>();
  const listeners = new Set<() => void>();
  const flush = () => new Promise<void>((r) => setImmediate(r));
  return {
    env: {
      random: () => random(),
      setTimeout: (fn: () => void, ms: number) => {
        const id = ++seq;
        timers.set(id, { at: now + ms, fn });
        return id;
      },
      clearTimeout: (h: unknown) => void timers.delete(h as number),
      isHidden: () => hidden,
      onVisibilityChange: (cb: () => void) => {
        listeners.add(cb);
        return () => void listeners.delete(cb);
      },
    },
    async advance(ms: number) {
      const end = now + ms;
      for (;;) {
        await flush();
        let first: [number, { at: number; fn: () => void }] | undefined;
        for (const t of timers) if (t[1].at <= end && (!first || t[1].at < first[1].at)) first = t;
        if (!first) break;
        now = first[1].at;
        timers.delete(first[0]);
        first[1].fn();
      }
      now = end;
      await flush();
    },
    flush,
    setHidden(v: boolean) {
      hidden = v;
      for (const l of [...listeners]) l();
    },
    /** Espera do único timer pendente (a partir de agora). */
    nextDelay(): number | undefined {
      const ats = [...timers.values()].map((t) => t.at - now);
      assert.ok(ats.length <= 1, `mais de um timer pendente: ${ats.join(",")}`);
      return ats[0];
    },
    timerCount: () => timers.size,
    listenerCount: () => listeners.size,
  };
}

/** Tick controlado pelo teste: cada chamada fica pendente até `resolve`/`reject`. */
function fakeTick() {
  const calls: { signal: AbortSignal; ctx: PollContext; resolve: (r: PollResult) => void; reject: (e: unknown) => void }[] = [];
  const tick: PollerConfig["tick"] = (signal, ctx) =>
    new Promise<PollResult>((resolve, reject) => {
      calls.push({ signal, ctx, resolve, reject });
    });
  return { tick, calls, last: () => calls[calls.length - 1] };
}

const OK: PollResult = { ok: true };
const FAIL: PollResult = { ok: false };

test("pollDelay: intervalo sem falhas; backoff exponencial com teto; retryMs fixo", () => {
  assert.equal(pollDelay(0, 3000, undefined, 15_000), 3000);
  assert.equal(pollDelay(1, 3000, undefined, 15_000), 6000);
  assert.equal(pollDelay(2, 3000, undefined, 15_000), 12_000);
  assert.equal(pollDelay(3, 3000, undefined, 15_000), 15_000);
  assert.equal(pollDelay(10, 3000, undefined, 15_000), 15_000);
  assert.equal(pollDelay(1, 2000, undefined, 15_000), 4000);
  assert.equal(pollDelay(1, 3000, 30_000, 15_000), 30_000);
  assert.equal(pollDelay(0, 3000, 30_000, 15_000), 3000);
});

test("consulta logo na partida e reagenda pelo intervalo depois de cada sucesso", async () => {
  const f = fakeEnv();
  const t = fakeTick();
  const p = startPoller({ tick: t.tick, intervalMs: 3000, env: f.env });
  await f.flush();
  assert.equal(t.calls.length, 1);
  assert.equal(f.nextDelay(), 8000); // em andamento só o timeout está armado: nenhum próximo poll (não sobrepõe)
  t.last().resolve(OK);
  await f.flush();
  assert.equal(f.nextDelay(), 3000); // random 0.5 → jitter 1,0
  await f.advance(2999);
  assert.equal(t.calls.length, 1);
  await f.advance(1);
  assert.equal(t.calls.length, 2);
  p.stop();
});

test("jitter fica entre 0,9 e 1,1 do intervalo", async () => {
  for (const [rnd, expected] of [
    [0, 2700],
    [0.5, 3000],
    [0.999999, 3299.9998],
  ] as const) {
    const f = fakeEnv(() => rnd);
    const t = fakeTick();
    const p = startPoller({ tick: t.tick, intervalMs: 3000, env: f.env });
    await f.flush();
    t.last().resolve(OK);
    await f.flush();
    assert.ok(Math.abs(f.nextDelay()! - expected) < 0.01, `random ${rnd}: ${f.nextDelay()}`);
    p.stop();
  }
});

test("falhas: backoff cresce, para no teto e zera no primeiro sucesso", async () => {
  const f = fakeEnv();
  const t = fakeTick();
  const p = startPoller({ tick: t.tick, intervalMs: 3000, env: f.env });
  await f.flush();
  const seen: number[] = [];
  for (let i = 0; i < 5; i++) {
    t.last().reject(new Error("rede"));
    await f.flush();
    seen.push(f.nextDelay()!);
    await f.advance(f.nextDelay()!);
  }
  assert.deepEqual(seen, [6000, 12_000, 15_000, 15_000, 15_000]);
  t.last().resolve(OK);
  await f.flush();
  assert.equal(f.nextDelay(), 3000);
  p.stop();
});

test("teto do backoff configurável", async () => {
  const f = fakeEnv();
  const t = fakeTick();
  const p = startPoller({ tick: t.tick, intervalMs: 2000, maxBackoffMs: 5000, env: f.env });
  await f.flush();
  t.last().reject(new Error("x"));
  await f.flush();
  assert.equal(f.nextDelay(), 4000);
  await f.advance(4000);
  t.last().reject(new Error("x"));
  await f.flush();
  assert.equal(f.nextDelay(), 5000);
  p.stop();
});

test("ok: false conta como falha (sem onFailure); retryMs substitui o backoff; next vale em sucesso e em falha", async () => {
  const f = fakeEnv();
  const t = fakeTick();
  const failures: unknown[] = [];
  const p = startPoller({ tick: t.tick, intervalMs: 3000, retryMs: 30_000, onFailure: (e) => failures.push(e), env: f.env });
  await f.flush();
  t.last().resolve(FAIL);
  await f.flush();
  assert.equal(f.nextDelay(), 30_000);
  assert.equal(failures.length, 0);
  await f.advance(30_000);
  t.last().resolve({ ok: true, next: 60_000 });
  await f.flush();
  assert.equal(f.nextDelay(), 60_000);
  await f.advance(60_000);
  t.last().resolve({ ok: false, next: 1234 });
  await f.flush();
  assert.equal(f.nextDelay(), 1234);
  p.stop();
});

test("erro lançado chama onFailure; onFailure que lança não derruba o laço", async () => {
  const f = fakeEnv();
  const t = fakeTick();
  const failures: unknown[] = [];
  const p = startPoller({
    tick: t.tick,
    intervalMs: 3000,
    onFailure: (e) => {
      failures.push(e);
      throw new Error("callback ruim");
    },
    env: f.env,
  });
  await f.flush();
  const err = new Error("HTTP 500");
  t.last().reject(err);
  await f.flush();
  assert.deepEqual(failures, [err]);
  assert.equal(f.nextDelay(), 6000);
  p.stop();
});

test("timeout de 8 s aborta o poll e conta como falha (backoff + onFailure)", async () => {
  const f = fakeEnv();
  const t = fakeTick();
  const failures: unknown[] = [];
  const p = startPoller({ tick: t.tick, intervalMs: 3000, onFailure: (e) => failures.push(e), env: f.env });
  await f.flush();
  const first = t.last();
  await f.advance(7999);
  assert.equal(first.signal.aborted, false);
  await f.advance(1);
  assert.equal(first.signal.aborted, true);
  assert.equal(failures.length, 1);
  assert.match(String((failures[0] as Error).message), /timeout/);
  assert.equal(f.nextDelay(), 6000); // backoff, não o intervalo
  // a resposta tardia do poll estourado é descartada
  first.resolve(OK);
  await f.flush();
  assert.equal(f.nextDelay(), 6000);
  assert.equal(failures.length, 1);
  p.stop();
});

test("timeout solta o laço mesmo se o tick ignorar o signal", async () => {
  const f = fakeEnv();
  const p = startPoller({ tick: () => new Promise<PollResult>(() => {}), intervalMs: 3000, env: f.env });
  await f.advance(8000);
  assert.equal(f.nextDelay(), 6000);
  p.stop();
});

test("timeoutMs configurável e renewTimeout reinicia o prazo (vários pedidos em um poll)", async () => {
  const f = fakeEnv();
  const t = fakeTick();
  const failures: unknown[] = [];
  const p = startPoller({ tick: t.tick, intervalMs: 3000, timeoutMs: 1000, onFailure: (e) => failures.push(e), env: f.env });
  await f.flush();
  const call = t.last();
  await f.advance(800);
  call.ctx.renewTimeout();
  await f.advance(800); // 1600 ms no total, mas só 800 desde a renovação
  assert.equal(call.signal.aborted, false);
  await f.advance(200);
  assert.equal(call.signal.aborted, true);
  assert.equal(failures.length, 1);
  p.stop();
});

test("sucesso cancela o timer do timeout (nada pendente além do próximo poll)", async () => {
  const f = fakeEnv();
  const t = fakeTick();
  const p = startPoller({ tick: t.tick, intervalMs: 3000, env: f.env });
  await f.flush();
  t.last().resolve(OK);
  await f.flush();
  assert.equal(f.timerCount(), 1);
  p.stop();
  assert.equal(f.timerCount(), 0);
});

test("stop(): aborta o que está no ar, não reporta falha, não agenda e solta o listener", async () => {
  const f = fakeEnv();
  const t = fakeTick();
  const failures: unknown[] = [];
  const p = startPoller({ tick: t.tick, intervalMs: 3000, onFailure: (e) => failures.push(e), env: f.env });
  await f.flush();
  const call = t.last();
  p.stop();
  assert.equal(call.signal.aborted, true);
  call.reject(new DOMException("aborted", "AbortError"));
  await f.flush();
  assert.equal(failures.length, 0);
  assert.equal(f.timerCount(), 0);
  assert.equal(f.listenerCount(), 0);
  await f.advance(60_000);
  assert.equal(t.calls.length, 1);
  // visibilidade e kick depois de parado não fazem nada
  f.setHidden(true);
  f.setHidden(false);
  p.kick();
  await f.flush();
  assert.equal(t.calls.length, 1);
  p.stop(); // idempotente
});

test("stop() com timer pendente cancela o próximo poll", async () => {
  const f = fakeEnv();
  const t = fakeTick();
  const p = startPoller({ tick: t.tick, intervalMs: 3000, env: f.env });
  await f.flush();
  t.last().resolve(OK);
  await f.flush();
  p.stop();
  await f.advance(10_000);
  assert.equal(t.calls.length, 1);
});

test("aba oculta: aborta o poll em andamento sem reportar, cancela o timer; ao voltar consulta já", async () => {
  const f = fakeEnv();
  const t = fakeTick();
  const failures: unknown[] = [];
  const p = startPoller({ tick: t.tick, intervalMs: 3000, onFailure: (e) => failures.push(e), env: f.env });
  await f.flush();
  const call = t.last();
  f.setHidden(true);
  assert.equal(call.signal.aborted, true);
  call.reject(new DOMException("aborted", "AbortError"));
  await f.flush();
  assert.equal(failures.length, 0);
  assert.equal(f.timerCount(), 0);
  await f.advance(60_000);
  assert.equal(t.calls.length, 1); // nada consultado enquanto oculta
  f.setHidden(false);
  await f.flush();
  assert.equal(t.calls.length, 2);
  assert.equal(t.last().signal.aborted, false);
  t.last().resolve(OK);
  await f.flush();
  assert.equal(f.nextDelay(), 3000);
  p.stop();
});

test("aba oculta com timer pendente: o timer é cancelado", async () => {
  const f = fakeEnv();
  const t = fakeTick();
  const p = startPoller({ tick: t.tick, intervalMs: 3000, env: f.env });
  await f.flush();
  t.last().resolve(OK);
  await f.flush();
  f.setHidden(true);
  assert.equal(f.timerCount(), 0);
  p.stop();
});

test("já oculta na partida: espera ficar visível", async () => {
  const f = fakeEnv();
  f.setHidden(true);
  const t = fakeTick();
  const p = startPoller({ tick: t.tick, intervalMs: 3000, env: f.env });
  await f.flush();
  assert.equal(t.calls.length, 0);
  f.setHidden(false);
  await f.flush();
  assert.equal(t.calls.length, 1);
  p.stop();
});

test("pauseWhenHidden: false ignora a visibilidade (não aborta nem pausa)", async () => {
  const f = fakeEnv();
  const t = fakeTick();
  const p = startPoller({ tick: t.tick, intervalMs: 3000, pauseWhenHidden: false, env: f.env });
  await f.flush();
  f.setHidden(true);
  assert.equal(t.last().signal.aborted, false);
  t.last().resolve(OK);
  await f.flush();
  assert.equal(f.nextDelay(), 3000);
  await f.advance(3000);
  assert.equal(t.calls.length, 2);
  p.stop();
});

test("resposta de geração velha é descartada: não conta falha nem reagenda", async () => {
  const f = fakeEnv();
  const t = fakeTick();
  const failures: unknown[] = [];
  const p = startPoller({ tick: t.tick, intervalMs: 3000, onFailure: (e) => failures.push(e), env: f.env });
  await f.flush();
  const old = t.last();
  p.kick();
  await f.flush();
  const novo = t.last();
  assert.notEqual(old, novo);
  // a velha chega tarde, com sucesso e depois com erro (outro poll): nenhuma mexe no agendamento
  old.resolve({ ok: true, next: 99 });
  await f.flush();
  assert.equal(f.nextDelay(), 8000); // só o timeout do poll novo; o da velha não agendou nada
  novo.resolve(OK);
  await f.flush();
  assert.equal(f.nextDelay(), 3000);
  assert.equal(failures.length, 0);
  p.stop();
});

test("erro de poll velho não conta falha", async () => {
  const f = fakeEnv();
  const t = fakeTick();
  const failures: unknown[] = [];
  const p = startPoller({ tick: t.tick, intervalMs: 3000, onFailure: (e) => failures.push(e), env: f.env });
  await f.flush();
  const old = t.last();
  p.kick();
  await f.flush();
  old.reject(new Error("rede"));
  await f.flush();
  t.last().resolve(OK);
  await f.flush();
  assert.equal(failures.length, 0);
  assert.equal(f.nextDelay(), 3000); // sem backoff
  p.stop();
});

test("nunca há dois polls vivos: o novo aborta o anterior", async () => {
  const f = fakeEnv();
  const t = fakeTick();
  const p = startPoller({ tick: t.tick, intervalMs: 3000, env: f.env });
  await f.flush();
  p.kick();
  p.kick();
  await f.flush();
  assert.equal(t.calls.length, 3);
  const alive = t.calls.filter((c) => !c.signal.aborted);
  assert.equal(alive.length, 1);
  assert.equal(alive[0], t.last());
  // enquanto um poll está no ar, o timer não dispara outro
  await f.advance(7000);
  assert.equal(t.calls.length, 3);
  p.stop();
});

test("kick(): consulta já e zera o timer pendente", async () => {
  const f = fakeEnv();
  const t = fakeTick();
  const p = startPoller({ tick: t.tick, intervalMs: 3000, env: f.env });
  await f.flush();
  t.last().resolve(OK);
  await f.flush();
  await f.advance(1000); // faltam 2000 para o próximo
  p.kick();
  await f.flush();
  assert.equal(t.calls.length, 2);
  assert.equal(f.timerCount(), 1); // só o timeout do poll novo: o antigo morreu
  t.last().resolve(OK);
  await f.flush();
  assert.equal(f.nextDelay(), 3000); // conta a partir do kick, não do timer antigo
  await f.advance(2999);
  assert.equal(t.calls.length, 2);
  await f.advance(1);
  assert.equal(t.calls.length, 3);
  p.stop();
});

test("kick() com a aba oculta não faz nada (com pausa)", async () => {
  const f = fakeEnv();
  const t = fakeTick();
  const p = startPoller({ tick: t.tick, intervalMs: 3000, env: f.env });
  await f.flush();
  f.setHidden(true);
  p.kick();
  await f.flush();
  assert.equal(t.calls.length, 1);
  p.stop();
});

test("tick que lança de forma síncrona vira falha", async () => {
  const f = fakeEnv();
  const failures: unknown[] = [];
  const p = startPoller({
    tick: () => {
      throw new Error("boom");
    },
    intervalMs: 3000,
    onFailure: (e) => failures.push(e),
    env: f.env,
  });
  await f.flush();
  assert.equal(failures.length, 1);
  assert.equal(f.nextDelay(), 6000);
  p.stop();
});
