import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { AUTO_PLATFORMS } from "@debate/shared";
import { parseSeed } from "../../scripts/social-seed.ts";

test("social-seed.json: válido, todos os handles a confirmar, e só as plataformas com coletor em modo auto", () => {
  const file = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../scripts/social-seed.json");
  const people = parseSeed(JSON.parse(readFileSync(file, "utf8")));
  assert.deepEqual(people.map((p) => p.id), ["lula", "flavio"]);
  for (const a of people.flatMap((p) => p.accounts ?? [])) {
    assert.notEqual(a.confirmed, true, `${a.platform}/${a.handle} precisa estar a confirmar`);
    assert.equal(a.mode === "auto", (AUTO_PLATFORMS as readonly string[]).includes(a.platform), `${a.platform}: modo`);
  }
});
