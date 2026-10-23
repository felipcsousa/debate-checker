// Consulta e transação do worker de redes sobre o pool de ../db.ts (no máximo 2 conexões: ver index.ts).
import type pg from "pg";
import { getPool } from "../db.ts";
import { withRetry } from "../retry.ts";

export async function q<R extends pg.QueryResultRow = any>(text: string, params: unknown[] = []): Promise<pg.QueryResult<R>> {
  return withRetry(() => getPool().query<R>(text, params), { label: "redes/db" });
}

/** Transação com um cliente do pool; a falha desfaz tudo. */
export async function tx<T>(fn: (c: pg.PoolClient) => Promise<T>): Promise<T> {
  const client = await getPool().connect();
  let failed: Error | undefined;
  try {
    await client.query("BEGIN");
    const r = await fn(client);
    await client.query("COMMIT");
    return r;
  } catch (e) {
    failed = e instanceof Error ? e : new Error(String(e));
    await client.query("ROLLBACK").catch(() => undefined);
    throw e;
  } finally {
    client.release(failed);
  }
}
