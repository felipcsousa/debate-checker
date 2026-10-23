// Banco Postgres dos testes: recriado do zero a cada execução (DROP/CREATE + db/schema.sql). Só existe com TEST_DATABASE_URL
// (o `pnpm test:db` define); sem ela, os testes com banco pulam. Nunca o DATABASE_URL do .env da raiz, que é a produção.
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";

const SCHEMA = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../../db/schema.sql");

/** O motivo de pular os testes com banco, ou undefined quando há banco de teste. Para `test(..., { skip })`. */
export const skipWithoutTestDb: string | undefined = process.env.TEST_DATABASE_URL ? undefined : "sem TEST_DATABASE_URL (rode pnpm test:db)";

/** Valida que a URL aponta para um banco só local. Devolve o nome do banco ou lança com o motivo da recusa. */
function assertLocalDatabase(url: string | undefined): string {
  if (!url) throw new Error("TEST_DATABASE_URL não definida");
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    throw new Error("TEST_DATABASE_URL inválida");
  }
  if (!/^postgres(ql)?:$/.test(u.protocol)) throw new Error("TEST_DATABASE_URL precisa ser postgres://");
  const port = u.port || process.env.PGPORT || "5432";
  if (!/^\d+$/.test(port)) throw new Error(`recusado: porta inválida "${port}"`);
  if (Number(port) === 5433) throw new Error("recusado: a porta 5433 é o túnel de PRODUÇÃO");
  if (u.hostname !== "localhost" && u.hostname !== "127.0.0.1") throw new Error(`recusado: o host precisa ser localhost ou 127.0.0.1 (veio "${u.hostname}")`);
  // parâmetros que fariam o driver ir para outro lugar
  for (const k of ["host", "hostaddr", "port", "dbname", "service"]) if (u.searchParams.has(k)) throw new Error(`recusado: a URL não pode ter o parâmetro "${k}"`);
  const database = decodeURIComponent(u.pathname.replace(/^\//, ""));
  if (!database.endsWith("_local")) throw new Error(`recusado: o nome do banco precisa terminar em "_local" (veio "${database}")`);
  return database;
}

/**
 * Valida a URL (só local, nome terminado em `_local` e com `_test`), recria o banco com o schema e aponta DATABASE_URL para
 * ele, antes de qualquer consulta: o pool de ./db.ts nasce na primeira e passa a usar o banco de teste.
 */
export async function recreateTestDatabase(url: string | undefined = process.env.TEST_DATABASE_URL): Promise<void> {
  const database = assertLocalDatabase(url);
  // o banco é apagado: um nome de banco de trabalho (debate_local) é recusado mesmo sendo local
  if (!/_test(_|$)/.test(database)) throw new Error(`recusado: o banco de teste precisa ter "_test" no nome (veio "${database}")`);
  // mesma URL (usuário e senha como vieram, ou os padrões do driver), trocando só o banco
  const at = (name: string) => Object.assign(new URL(url!), { pathname: `/${encodeURIComponent(name)}` }).toString();
  const admin = new pg.Client({ connectionString: at("postgres") });
  await admin.connect();
  try {
    const ident = `"${database.replace(/"/g, '""')}"`;
    await admin.query(`DROP DATABASE IF EXISTS ${ident} WITH (FORCE)`); // WITH (FORCE): Postgres 13+
    await admin.query(`CREATE DATABASE ${ident}`);
  } finally {
    await admin.end();
  }
  const c = new pg.Client({ connectionString: at(database) });
  await c.connect();
  try {
    await c.query(readFileSync(SCHEMA, "utf8"));
  } finally {
    await c.end();
  }
  process.env.DATABASE_URL = url;
}

/** Fecha o pool de ./db.ts (se já nasceu), para o processo de teste poder terminar sem esperar as conexões ociosas. */
export async function closeTestPool(): Promise<void> {
  const g = globalThis as unknown as { __debatePool?: pg.Pool };
  const pool = g.__debatePool;
  g.__debatePool = undefined;
  await pool?.end();
}
