import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import type Redis from "ioredis";
import { getRedis } from "./redis";
import { castSupport, getSupport, supportOptions } from "./support";

test("opções = candidatos + undecided", () => {
  assert.deepEqual(supportOptions([{ id: "a" }, { id: "b" }]), ["a", "b", "undecided"]);
});

test("torcida no Redis: voto único, troca move, retirar, concorrência e TTL", { skip: !process.env.TEST_REDIS_URL }, async () => {
  const previousUrl = process.env.REDIS_URL;
  const globalRedis = globalThis as unknown as { __debateRedis?: Redis };
  const previous = globalRedis.__debateRedis;
  process.env.REDIS_URL = process.env.TEST_REDIS_URL;
  globalRedis.__debateRedis = undefined;
  const base = 900_000_000 + Math.floor(Math.random() * 90_000_000) * 10;
  const [main, conc] = [base, base + 1];
  const options = ["a", "b", "undecided"];
  const redis = getRedis();
  try {
    const v = randomUUID();
    let s = await castSupport(main, options, v, "a");
    assert.deepEqual(s, { counts: { a: 1, b: 0, undecided: 0 }, total: 1, mine: "a" });
    // Mesmo voto repetido = no-op.
    s = await castSupport(main, options, v, "a");
    assert.equal(s.counts.a, 1);
    // Trocar de lado move o voto.
    s = await castSupport(main, options, v, "b");
    assert.deepEqual(s, { counts: { a: 0, b: 1, undecided: 0 }, total: 1, mine: "b" });
    assert.equal(await redis.hget(`support:${main}:counts`, "a"), null);
    // Leitura: sem visitorId não há mine; com ele, é o voto atual.
    assert.equal((await getSupport(main, options)).mine, null);
    assert.equal((await getSupport(main, options, v)).mine, "b");
    // Retirar o voto (e retirar de novo é no-op).
    s = await castSupport(main, options, v, null);
    assert.deepEqual(s, { counts: { a: 0, b: 0, undecided: 0 }, total: 0, mine: null });
    s = await castSupport(main, options, v, null);
    assert.equal(s.total, 0);
    await assert.rejects(castSupport(main, options, v, "zzz"));
    // TTL de 30 dias nas duas chaves.
    await castSupport(main, options, v, "undecided");
    for (const k of ["votes", "counts"]) assert.ok((await redis.ttl(`support:${main}:${k}`)) > 29 * 86_400);

    // Concorrência: o mesmo visitante votando em paralelo conta uma vez só.
    const same = randomUUID();
    await Promise.all(options.map((o) => castSupport(conc, options, same, o)));
    assert.equal((await castSupport(conc, options, same, null)).total, 0);
    await Promise.all(Array.from({ length: 10 }, () => castSupport(conc, options, randomUUID(), "a")));
    assert.equal((await castSupport(conc, options, randomUUID(), "b")).total, 11);
  } finally {
    await redis.del(...[main, conc].flatMap((id) => [`support:${id}:votes`, `support:${id}:counts`])).catch(() => {});
    redis.disconnect();
    globalRedis.__debateRedis = previous;
    if (previousUrl === undefined) delete process.env.REDIS_URL;
    else process.env.REDIS_URL = previousUrl;
  }
});
