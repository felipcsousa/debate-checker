import test from "node:test";
import assert from "node:assert/strict";
import { createFailureLimiter, newToken, normalizeRole, resolveIdentity, sha256Hex, validEditorName } from "./editors";

test("o token do ambiente vira admin/chefe", async () => {
  const who = await resolveIdentity("segredo", "segredo", async () => null);
  assert.deepEqual(who, { name: "admin", role: "chefe" });
});

test("token de editor é buscado pelo sha256, nunca em texto puro", async () => {
  let seen = "";
  const tok = "ed_" + "a".repeat(32);
  const who = await resolveIdentity(tok, "segredo", async (h) => {
    seen = h;
    return { name: "Ana", role: "editor" };
  });
  assert.equal(seen, sha256Hex(tok));
  assert.notEqual(seen, tok);
  assert.deepEqual(who, { name: "Ana", role: "editor" });
});

test("token vazio, longo demais ou desconhecido não passa", async () => {
  const none = async () => null;
  assert.equal(await resolveIdentity("", "segredo", none), null);
  assert.equal(await resolveIdentity("x".repeat(500), "segredo", async () => ({ name: "Ana", role: "editor" })), null);
  assert.equal(await resolveIdentity("errado", "segredo", none), null);
  assert.equal(await resolveIdentity("qualquer", undefined, none), null);
});

test("formato inválido nem chega ao banco", async () => {
  let calls = 0;
  const lookup = async () => (calls++, { name: "Ana", role: "editor" as const });
  assert.equal(await resolveIdentity("ed_curto", "segredo", lookup), null);
  assert.equal(await resolveIdentity("' OR 1=1 --", "segredo", lookup), null);
  assert.equal(calls, 0);
  assert.ok(await resolveIdentity(newToken(), "segredo", lookup));
  assert.equal(calls, 1);
});

test("limite de falhas por IP: bloqueia na 20ª e libera depois da janela", () => {
  let t = 0;
  const l = createFailureLimiter(3, 1000, () => t);
  for (let i = 0; i < 2; i++) l.fail("1.1.1.1");
  assert.equal(l.blocked("1.1.1.1"), false);
  l.fail("1.1.1.1");
  assert.equal(l.blocked("1.1.1.1"), true);
  assert.equal(l.blocked("2.2.2.2"), false);
  t = 1001;
  assert.equal(l.blocked("1.1.1.1"), false);
});

test("tokens novos são únicos e longos", () => {
  const a = newToken();
  assert.notEqual(a, newToken());
  assert.ok(a.startsWith("ed_") && a.length >= 30);
});

test("nomes: reservados e limites", () => {
  assert.equal(validEditorName("Admin").ok, false);
  assert.equal(validEditorName("IA").ok, false);
  assert.equal(validEditorName("a").ok, false);
  assert.equal(validEditorName(42).ok, false);
  const v = validEditorName("  Maria   Silva ");
  assert.deepEqual(v, { ok: true, name: "Maria Silva" });
});

test("normalizeRole cai em editor", () => {
  assert.equal(normalizeRole("chefe"), "chefe");
  assert.equal(normalizeRole("root"), "editor");
});
