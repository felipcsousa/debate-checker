import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { AUTO_PLATFORMS } from "@debate/shared";
import { parseSeed } from "../../scripts/social-seed.ts";

test("social-seed.json: válido, contas confirmadas têm evidência, e só as plataformas com coletor em modo auto", () => {
  const file = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../scripts/social-seed.json");
  const people = parseSeed(JSON.parse(readFileSync(file, "utf8")));
  assert.deepEqual(people.map((p) => p.id), ["lula", "flavio"]);
  for (const a of people.flatMap((p) => p.accounts ?? [])) {
    if (a.confirmed === true) assert.ok((a as { evidence?: string }).evidence, `${a.platform}/${a.handle} confirmada sem evidence`);
    assert.equal(a.mode === "auto", (AUTO_PLATFORMS as readonly string[]).includes(a.platform), `${a.platform}: modo`);
  }
});
