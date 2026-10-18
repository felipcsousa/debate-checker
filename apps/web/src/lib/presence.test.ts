import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import pg from "pg";
import { recordVisitor } from "./presence";

test("presença no Postgres deduplica abas, isola debates e expira visitantes", { skip: !process.env.TEST_DATABASE_URL }, async () => {
  // Tabela temporária em uma conexão exclusiva: nunca escreve nas tabelas do site.
  const pool = new pg.Pool({ connectionString: process.env.TEST_DATABASE_URL, max: 1 });
  const globalPool = globalThis as unknown as { __debatePool?: pg.Pool };
  const previous = globalPool.__debatePool;
  globalPool.__debatePool = pool;
  try {
    await pool.query(`CREATE TEMP TABLE debate_visitors (
      debate_id integer NOT NULL, visitor_id uuid NOT NULL, last_seen timestamptz NOT NULL,
      PRIMARY KEY (debate_id, visitor_id)
    )`);
    const visitor = randomUUID();
    assert.equal(await recordVisitor(1, visitor), 1);
    await Promise.all(Array.from({ length: 8 }, () => recordVisitor(1, visitor)));
    assert.equal((await pool.query(`SELECT count(*)::integer AS n FROM debate_visitors WHERE debate_id = 1`)).rows[0].n, 1);
    assert.equal(await recordVisitor(2, visitor), 1);

    await pool.query(`INSERT INTO debate_visitors VALUES
      (3, $1, now() - interval '91 seconds'),
      (3, $2, now() - interval '10 seconds'),
      (3, $3, now() - interval '2 days')`, [randomUUID(), randomUUID(), randomUUID()]);
    assert.equal(await recordVisitor(3, randomUUID()), 2);
    assert.equal((await pool.query(`SELECT count(*)::integer AS n FROM debate_visitors WHERE debate_id = 3`)).rows[0].n, 4);
  } finally {
    globalPool.__debatePool = previous;
    await pool.end();
  }
});
