import { test } from "node:test";
import assert from "node:assert/strict";
import { assertLocalDatabase } from "../../scripts/load-dump.ts";

const noEnv = {} as NodeJS.ProcessEnv;

test("assertLocalDatabase: aceita localhost/127.0.0.1 com banco terminado em _local", () => {
  assert.deepEqual(assertLocalDatabase("postgres://u:p%40ss@localhost:5432/debate_local", noEnv), { host: "localhost", port: 5432, user: "u", password: "p@ss", database: "debate_local" });
  assert.equal(assertLocalDatabase("postgresql://127.0.0.1/x_local", noEnv).port, 5432);
});

test("assertLocalDatabase: recusa a porta 5433 (túnel de produção), mesmo vinda de PGPORT", () => {
  assert.throws(() => assertLocalDatabase("postgres://u:p@127.0.0.1:5433/debate_local", noEnv), /5433/);
  assert.throws(() => assertLocalDatabase("postgres://localhost/debate_local", { PGPORT: "5433" } as NodeJS.ProcessEnv), /5433/);
});

test("assertLocalDatabase: porta é comparada como número (05433 também é a produção) e precisa ser numérica", () => {
  assert.throws(() => assertLocalDatabase("postgres://localhost:05433/x_local", noEnv), /5433/);
  assert.throws(() => assertLocalDatabase("postgres://localhost/x_local", { PGPORT: "05433" } as NodeJS.ProcessEnv), /5433/);
  assert.throws(() => assertLocalDatabase("postgres://localhost/x_local", { PGPORT: "54x3" } as NodeJS.ProcessEnv), /porta/);
  assert.equal(assertLocalDatabase("postgres://localhost:5434/x_local", noEnv).port, 5434);
});

test("assertLocalDatabase: recusa host remoto, banco sem _local, parâmetros que mudam o destino e URL ausente", () => {
  assert.throws(() => assertLocalDatabase("postgres://u:p@db.exemplo.com:5432/debate_local", noEnv), /host/);
  assert.throws(() => assertLocalDatabase("postgres://localhost:5432/debate", noEnv), /_local/);
  assert.throws(() => assertLocalDatabase("postgres://localhost:5432/", noEnv), /_local/);
  assert.throws(() => assertLocalDatabase("postgres://localhost/x_local?host=db.exemplo.com", noEnv), /host/);
  assert.throws(() => assertLocalDatabase(undefined, noEnv), /DATABASE_URL/);
  assert.throws(() => assertLocalDatabase("mysql://localhost/x_local", noEnv), /postgres/);
});
