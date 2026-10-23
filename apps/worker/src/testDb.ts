// Banco Postgres dos testes: recriado do zero a cada execução (DROP/CREATE + db/schema.sql). Só existe com TEST_DATABASE_URL
// (o `pnpm test:db` define); sem ela, os testes com banco pulam. Nunca o DATABASE_URL do .env da raiz, que é a produção.
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { assertLocalDatabase } from "../scripts/load-dump.ts";

const SCHEMA = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../db/schema.sql");

/** O motivo de pular os testes com banco, ou undefined quando há banco de teste. Para `test(..., { skip })`. */
export const skipWithoutTestDb: string | undefined = process.env.TEST_DATABASE_URL ? undefined : "sem TEST_DATABASE_URL (rode pnpm test:db)";

/**
 * Valida a URL (só local, nome terminado em `_local` e com `_test`), recria o banco com o schema e aponta DATABASE_URL para
 * ele, antes de qualquer consulta: o pool de ../db.ts nasce na primeira e passa a usar o banco de teste.
 */
export async function recreateTestDatabase(url: string | undefined = process.env.TEST_DATABASE_URL): Promise<void> {
  const target = assertLocalDatabase(url);
  // o banco é apagado: um nome de banco de trabalho (debate_local) é recusado mesmo sendo local
  if (!/_test(_|$)/.test(target.database)) throw new Error(`recusado: o banco de teste precisa ter "_test" no nome (veio "${target.database}")`);
  // mesma URL (usuário e senha como vieram, ou os padrões do driver), trocando só o banco
  const at = (database: string) => Object.assign(new URL(url!), { pathname: `/${encodeURIComponent(database)}` }).toString();
  const admin = new pg.Client({ connectionString: at("postgres") });
  await admin.connect();
  try {
    const ident = `"${target.database.replace(/"/g, '""')}"`;
    await admin.query(`DROP DATABASE IF EXISTS ${ident} WITH (FORCE)`); // WITH (FORCE): Postgres 13+
    await admin.query(`CREATE DATABASE ${ident}`);
  } finally {
    await admin.end();
  }
  const c = new pg.Client({ connectionString: at(target.database) });
  await c.connect();
  try {
    await c.query(readFileSync(SCHEMA, "utf8"));
  } finally {
    await c.end();
  }
  process.env.DATABASE_URL = url;
}
