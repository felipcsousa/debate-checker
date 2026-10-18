import { test } from "node:test";
import assert from "node:assert/strict";
import { chat } from "./llm.ts";

test("chat: 1ª tentativa trava até o timeout; a retentativa usa os provedores de retryWith", async () => {
  process.env.OPENROUTER_API_KEY = "test";
  const bodies: Record<string, unknown>[] = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
    bodies.push(JSON.parse(String(init?.body)));
    if (bodies.length === 1) {
      // provedor travado: só termina quando o nosso timeout aborta
      return new Promise((_, reject) => init?.signal?.addEventListener("abort", () => reject(init.signal!.reason)));
    }
    return new Response(JSON.stringify({ model: "m", provider: "Fireworks", choices: [{ message: { content: "ok" } }] }));
  }) as typeof fetch;
  try {
    const r = await chat({
      model: "m",
      messages: [{ role: "user", content: "oi" }],
      provider: { order: ["inference-net", "relace"], allow_fallbacks: true },
      retryWith: { provider: { order: ["fireworks"], allow_fallbacks: true } },
      timeoutMs: 30,
      retries: 1,
    });
    assert.equal(r.provider, "Fireworks");
    assert.equal(bodies.length, 2);
    assert.deepEqual(bodies[0]!.provider, { order: ["inference-net", "relace"], allow_fallbacks: true });
    assert.deepEqual(bodies[1]!.provider, { order: ["fireworks"], allow_fallbacks: true });
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("chat: sem provider, o corpo não fixa provedor (o OpenRouter roteia)", async () => {
  process.env.OPENROUTER_API_KEY = "test";
  let body: Record<string, unknown> = {};
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
    body = JSON.parse(String(init?.body));
    return new Response(JSON.stringify({ choices: [{ message: { content: "ok" } }] }));
  }) as typeof fetch;
  try {
    const r = await chat({ model: "m", messages: [{ role: "user", content: "oi" }] });
    assert.equal("provider" in body, false);
    assert.equal(r.provider, null);
  } finally {
    globalThis.fetch = realFetch;
  }
});
