import { test } from "node:test";
import assert from "node:assert/strict";
import { parseArgs } from "./cli.ts";

test("parseArgs: sem argumentos ou com --help/-h pede o uso", () => {
  assert.equal(parseArgs([]).help, true);
  assert.equal(parseArgs(["--help"]).help, true);
  assert.equal(parseArgs(["-h"]).help, true);
});

test("parseArgs: opções válidas, com valor separado ou com =", () => {
  const a = parseArgs(["--slug", "band", "--turns", "--limit=5", "--dry", "--force"]);
  assert.deepEqual([a.slug, a.turns, a.reviews, a.limit, a.dry, a.force, a.publish], ["band", true, false, 5, true, true, false]);
  assert.equal(parseArgs(["--slug=band", "--publish"]).publish, true);
  assert.equal(parseArgs(["--slug", "band"]).limit, Infinity);
});

test("parseArgs: rejeita opção desconhecida (inclusive grafias parecidas com --dry)", () => {
  for (const bad of ["--dry-run", "--dryrun", "--tunrs", "--foo=1", "-x"]) {
    assert.throws(() => parseArgs(["--slug", "band", bad]), /desconhecida|inesperado/, bad);
  }
  assert.throws(() => parseArgs(["--slug", "band", "sobra"]), /inesperado/);
});

test("parseArgs: valores faltando ou inválidos e combinações inválidas", () => {
  assert.throws(() => parseArgs(["--turns"]), /--slug/);
  assert.throws(() => parseArgs(["--slug"]), /valor/);
  assert.throws(() => parseArgs(["--slug", "--turns"]), /valor/);
  for (const l of ["0", "-3", "2.5", "abc", ""]) assert.throws(() => parseArgs(["--slug", "b", `--limit=${l}`]), /limit|valor/, l);
  assert.throws(() => parseArgs(["--slug", "b", "--dry=1"]), /não aceita valor/);
  assert.throws(() => parseArgs(["--slug", "b", "--publish", "--unpublish"]), /OU/);
});
