import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import type Redis from "ioredis";
import { CHAT_PAGE, NICK_MAX, TEXT_MAX, addMessage, cleanNick, cleanText, deleteMessage, isRepeat, markSent, readChat, retryAfterS } from "./chat";
import { getRedis } from "./redis";

test("cleanNick: trim, colapsa espaços e valida tamanho e caracteres", () => {
  assert.deepEqual(cleanNick("  Maria   da  Silva "), { ok: true, value: "Maria da Silva" });
  assert.deepEqual(cleanNick("joão_pedro-2.0"), { ok: true, value: "joão_pedro-2.0" });
  assert.deepEqual(cleanNick("Zé"), { ok: true, value: "Zé" });
  assert.deepEqual(cleanNick("a\u200bb\u200dc"), { ok: true, value: "abc" });
  assert.equal(cleanNick("a").ok, false);
  assert.equal(cleanNick("   x   ").ok, false);
  assert.equal(cleanNick("x".repeat(NICK_MAX)).ok, true);
  assert.equal(cleanNick("x".repeat(NICK_MAX + 1)).ok, false);
  assert.equal(cleanNick("fulano!").ok, false);
  assert.equal(cleanNick("fulano@site").ok, false);
  assert.equal(cleanNick("<b>oi</b>").ok, false);
  assert.equal(cleanNick("😀😀😀").ok, false);
  assert.equal(cleanNick("..").ok, false);
  assert.equal(cleanNick("--__").ok, false);
  assert.equal(cleanNick("a.").ok, false);
  assert.equal(cleanNick("_a_").ok, false);
  assert.equal(cleanNick("\u3164\u3164\u3164").ok, false);
  assert.deepEqual(cleanNick("\u2800\u2800ab"), { ok: true, value: "ab" });
  assert.equal(cleanNick(42).ok, false);
  assert.equal(cleanNick(null).ok, false);
});

test("cleanText: trim, colapsa espaços/quebras, remove controle e zero-width, 1–200", () => {
  assert.deepEqual(cleanText("  olá \n\n  mundo\t!  "), { ok: true, value: "olá mundo !" });
  assert.deepEqual(cleanText("a\u0000b\u200bc\u202ed\ufeffe\u0007f"), { ok: true, value: "abcdef" });
  assert.deepEqual(cleanText("ok 😀 👍"), { ok: true, value: "ok 😀 👍" });
  assert.equal(cleanText("").ok, false);
  assert.equal(cleanText("   \n\t ").ok, false);
  assert.equal(cleanText("\u200b\u200b").ok, false);
  for (const ch of ["\u3164", "\u115f", "\u1160", "\uffa0", "\u2800"]) {
    assert.equal(cleanText(ch.repeat(3)).ok, false);
    assert.deepEqual(cleanText(`a${ch}b`), { ok: true, value: "ab" });
  }
  assert.equal(cleanText("x".repeat(TEXT_MAX)).ok, true);
  assert.equal(cleanText("x".repeat(TEXT_MAX + 1)).ok, false);
  // conta caracteres (code points), não unidades UTF-16
  assert.equal(cleanText("😀".repeat(TEXT_MAX)).ok, true);
  assert.equal(cleanText("😀".repeat(TEXT_MAX + 1)).ok, false);
  assert.equal(cleanText(undefined).ok, false);
  assert.equal(cleanText({}).ok, false);
});

test("retryAfterS: segundos até a janela fixa virar", () => {
  assert.equal(retryAfterS(3, 0), 3);
  assert.equal(retryAfterS(3, 1_000), 2);
  assert.equal(retryAfterS(3, 2_999), 1);
  assert.equal(retryAfterS(60, 59_500), 1);
  assert.equal(retryAfterS(60, 61_000), 59);
});

test("chat no Redis: ids crescentes, after, limite de 50, apagar, repetida e TTL", { skip: !process.env.TEST_REDIS_URL }, async () => {
  const previousUrl = process.env.REDIS_URL;
  const globalRedis = globalThis as unknown as { __debateRedis?: Redis };
  const previous = globalRedis.__debateRedis;
  process.env.REDIS_URL = process.env.TEST_REDIS_URL;
  globalRedis.__debateRedis = undefined;
  // Ids altos e aleatórios para não colidir com dados reais; cada cenário usa o seu (cache de 1 s).
  const base = 900_000_000 + Math.floor(Math.random() * 90_000_000) * 10;
  const [basic, many, del, repeat] = [base, base + 1, base + 2, base + 3];
  const redis = getRedis();
  const visitor = randomUUID();
  try {
    // ids crescentes por debate, isolados entre debates, mensagem completa
    const a = await addMessage(basic, "Ana", "primeira");
    const b = await addMessage(basic, "Beto", "segunda");
    assert.equal(b.id, a.id + 1);
    assert.equal(a.nick, "Ana");
    assert.ok(Math.abs(a.at - Date.now()) < 5000);
    assert.equal((await addMessage(many, "Cris", "outro debate")).id, 1);
    assert.ok((await redis.ttl(`chat:${basic}:msgs`)) > 6 * 86_400);
    assert.ok((await redis.ttl(`chat:${basic}:seq`)) > 6 * 86_400);

    // leitura: ordem crescente e filtro por after
    let read = await readChat(basic, 0);
    assert.deepEqual(read.messages.map((m) => m.id), [a.id, b.id]);
    assert.deepEqual(read.deleted, []);
    read = await readChat(basic, a.id);
    assert.deepEqual(read.messages.map((m) => m.text), ["segunda"]);
    assert.deepEqual((await readChat(basic, b.id)).messages, []);

    // 60 mensagens: GET devolve só as 50 últimas, em ordem; Redis guarda no máximo 200
    for (let i = 0; i < 59; i++) await addMessage(many, "Cris", `m${i}`);
    await new Promise((r) => setTimeout(r, 1100)); // expira o cache de 1 s
    read = await readChat(many, 0);
    assert.equal(read.messages.length, CHAT_PAGE);
    assert.equal(read.messages.at(-1)!.text, "m58");
    assert.ok(read.messages.every((m, i, all) => i === 0 || m.id > all[i - 1].id));
    for (let i = 0; i < 150; i++) await addMessage(many, "Cris", `x${i}`);
    assert.equal(await redis.llen(`chat:${many}:msgs`), 200);

    // apagar: some da lista, entra em deleted sem duplicar, vale mesmo com id já expirado
    const keep = await addMessage(del, "Dani", "fica");
    const gone = await addMessage(del, "Edu", "some");
    assert.equal((await readChat(del)).messages.length, 2);
    assert.equal(await deleteMessage(del, gone.id), true);
    read = await readChat(del); // deleteMessage invalida o cache
    assert.deepEqual(read.messages.map((m) => m.id), [keep.id]);
    assert.deepEqual(read.deleted, [gone.id]);
    assert.equal(await deleteMessage(del, gone.id), false);
    assert.equal(await deleteMessage(del, 999), false);
    assert.deepEqual((await readChat(del)).deleted, [999, gone.id]);
    assert.equal(await redis.llen(`chat:${del}:deleted`), 2);
    assert.ok((await redis.ttl(`chat:${del}:deleted`)) > 6 * 86_400);
    for (let i = 0; i < 120; i++) await deleteMessage(del, 1000 + i);
    assert.equal(await redis.llen(`chat:${del}:deleted`), 100);

    // posts concorrentes: ids únicos, e a lista (LPUSH) fica na ordem dos ids
    const conc = base + 4;
    const posted = await Promise.all(Array.from({ length: 40 }, (_, i) => addMessage(conc, "Fulano", `c${i} "aspas" \\ / ç 😀`)));
    assert.equal(new Set(posted.map((m) => m.id)).size, 40);
    const raw = (await redis.lrange(`chat:${conc}:msgs`, 0, -1)).map((r) => JSON.parse(r) as { id: number; nick: string; text: string; at: number });
    assert.equal(raw.length, 40);
    assert.ok(raw.every((m, i, all) => i === 0 || m.id < all[i - 1].id), "LPUSH deve estar em ordem decrescente de id");
    for (const m of posted) {
      const stored = raw.find((r) => r.id === m.id)!;
      assert.deepEqual(stored, m);
      assert.equal(typeof stored.id, "number");
    }
    assert.ok((await redis.ttl(`chat:${conc}:seq`)) > 6 * 86_400);

    // mensagem idêntica à anterior do mesmo visitante em 30 s
    assert.equal(await isRepeat(repeat, visitor, "Olá"), false);
    assert.equal(await isRepeat(repeat, visitor, "Olá"), false); // só leitura: não marca
    await markSent(repeat, visitor, "Olá");
    assert.equal(await isRepeat(repeat, visitor, "olá"), true);
    assert.equal(await isRepeat(repeat, randomUUID(), "olá"), false);
    assert.equal(await isRepeat(repeat + 100, visitor, "olá"), false);
    assert.equal(await isRepeat(repeat, visitor, "outra"), false);
    await markSent(repeat, visitor, "outra");
    assert.equal(await isRepeat(repeat, visitor, "olá"), false);
    const ttl = await redis.ttl(`chat:${repeat}:last:${visitor}`);
    assert.ok(ttl > 0 && ttl <= 30);
  } finally {
    const keys = await redis.keys(`chat:${base}*`).catch(() => [] as string[]);
    for (const id of [base, base + 1, base + 2, base + 3, base + 4, base + 103]) keys.push(...(await redis.keys(`chat:${id}:*`).catch(() => [])));
    if (keys.length) await redis.del(...new Set(keys)).catch(() => {});
    redis.disconnect();
    globalRedis.__debateRedis = previous;
    if (previousUrl === undefined) delete process.env.REDIS_URL;
    else process.env.REDIS_URL = previousUrl;
  }
});
