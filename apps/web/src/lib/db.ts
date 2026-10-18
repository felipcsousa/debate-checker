import pg from "pg";

// bigint (int8) vem como string por padrão; rev, start_ms etc. cabem em Number.
pg.types.setTypeParser(20, (v: string) => Number(v));

const g = globalThis as unknown as { __debatePool?: pg.Pool };

export function getPool(): pg.Pool {
  if (!g.__debatePool) {
    const pool = new pg.Pool({
      connectionString: process.env.DATABASE_URL ?? "postgres://localhost:5432/debate",
      max: Number(process.env.DB_POOL_MAX) || 20,
      idleTimeoutMillis: 30_000,
      connectionTimeoutMillis: 5_000,
    });
    pool.on("error", (err) => console.error("[pg] erro em conexão ociosa:", err.message));
    // Uma query presa não deve segurar a conexão do pool para sempre. Via SET (e não parâmetro de
    // startup) para não derrubar a conexão caso haja um pooler que recuse parâmetros desconhecidos.
    pool.on("connect", (client) => {
      client
        .query("SET statement_timeout = 10000; SET idle_in_transaction_session_timeout = 10000")
        .catch((err) => console.error("[pg] falha ao definir timeouts:", err.message));
    });
    g.__debatePool = pool;
  }
  return g.__debatePool;
}

export async function query<T extends pg.QueryResultRow = pg.QueryResultRow>(
  text: string,
  params?: unknown[],
): Promise<T[]> {
  const res = await getPool().query<T>(text, params);
  return res.rows;
}

/** Roda `fn` numa única conexão do pool (devolvida ao final, mesmo em erro). */
export async function withClient<T>(fn: (c: pg.PoolClient) => Promise<T>): Promise<T> {
  const client = await getPool().connect();
  try {
    return await fn(client);
  } finally {
    client.release();
  }
}
