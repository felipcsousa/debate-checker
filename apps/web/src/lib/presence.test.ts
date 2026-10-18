import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import type Redis from "ioredis";
import { allowHeartbeat, recordVisitor, removeVisitor } from "./presence";
import { getRedis } from "./redis";

test("presença no Redis deduplica abas, isola debates, expira e remove visitantes", { skip: !process.env.TEST_REDIS_URL }, async () => {
  const previousUrl = process.env.REDIS_URL;
  const globalRedis = globalThis as unknown as { __debateRedis?: Redis };
  const previous = globalRedis.__debateRedis;
  process.env.REDIS_URL = process.env.TEST_REDIS_URL;
  globalRedis.__debateRedis = undefined;
  // Ids altos e aleatórios para não colidir com dados reais; cada cenário usa o seu (cache de 2 s).
  const base = 900_000_000 + Math.floor(Math.random() * 90_000_000) * 10;
  const [dedupe, other, expiry, leave] = [base, base + 1, base + 2, base + 3];
  const ip = `test-${randomUUID()}`;
  const redis = getRedis();
  try {
    const visitor = randomUUID();
    const counts = await Promise.all(Array.from({ length: 8 }, () => recordVisitor(dedupe, visitor)));
    assert.ok(counts.every((n) => n === 1));
    assert.equal(await redis.zcard(`presence:${dedupe}`), 1);
    assert.ok((await redis.pttl(`presence:${dedupe}`)) > 3_000_000);
    assert.equal(await recordVisitor(other, visitor), 1);

    const now = Date.now();
    await redis.zadd(`presence:${expiry}`, now - 91_000, randomUUID(), now - 10_000, randomUUID(), now - 2 * 86_400_000, randomUUID());
    assert.equal(await recordVisitor(expiry, randomUUID()), 2);
    assert.equal(await redis.zcard(`presence:${expiry}`), 2);

    const gone = randomUUID();
    await recordVisitor(leave, gone);
    await removeVisitor(leave, gone);
    assert.equal(await redis.zcard(`presence:${leave}`), 0);

    assert.equal(await allowHeartbeat(null), true);
    for (let i = 0; i < 300; i++) assert.equal(await allowHeartbeat(ip), true);
    assert.equal(await allowHeartbeat(ip), false);
    assert.equal(await allowHeartbeat(`test-${randomUUID()}`), true);
  } finally {
    const keys = [dedupe, other, expiry, leave].map((id) => `presence:${id}`);
    const limits = await redis.keys(`rl:presence:${ip}:*`);
    await redis.del(...keys, ...limits).catch(() => {});
    redis.disconnect();
    globalRedis.__debateRedis = previous;
    if (previousUrl === undefined) delete process.env.REDIS_URL;
    else process.env.REDIS_URL = previousUrl;
  }
});
