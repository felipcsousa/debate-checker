// Carrega um dump {debate, segments, claims, speaker_map} num Postgres LOCAL de teste, preservando os ids.
// Recusa-se a rodar fora de um banco que exista só nesta máquina (nunca o túnel de produção). Docs: docs/analise-v2.md, 1.6.
// Uso: tsx scripts/load-dump.ts <dump.json>      (DATABASE_URL=postgres://localhost:5432/debate_local)
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { config as loadEnv } from "dotenv";
import pg from "pg";

const here = path.dirname(fileURLToPath(import.meta.url));
const USAGE = `Uso: tsx scripts/load-dump.ts <dump.json>

Carrega {debate, segments, claims, speaker_map} num Postgres local (aplica db/schema.sql, apaga o debate de mesmo id/slug
se já existir e recarrega, preservando os ids e ajustando as sequences).
Só roda se DATABASE_URL tiver host localhost ou 127.0.0.1 E o nome do banco terminar em "_local"
(exemplo: postgres://localhost:5432/debate_local). A porta 5433 é o túnel de produção e é sempre recusada.`;

export interface LocalTarget {
  host: string;
  port: number;
  user: string;
  password: string;
  database: string;
}

/** Valida que a URL aponta para um banco só local. Devolve o destino ou lança com o motivo da recusa. */
export function assertLocalDatabase(url: string | undefined, env: NodeJS.ProcessEnv = process.env): LocalTarget {
  if (!url) throw new Error("DATABASE_URL não definida");
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    throw new Error("DATABASE_URL inválida");
  }
  if (!/^postgres(ql)?:$/.test(u.protocol)) throw new Error("DATABASE_URL precisa ser postgres://");
  const port = u.port || env.PGPORT || "5432";
  if (!/^\d+$/.test(port)) throw new Error(`recusado: porta inválida "${port}"`);
  if (Number(port) === 5433) throw new Error("recusado: a porta 5433 é o túnel de PRODUÇÃO");
  if (u.hostname !== "localhost" && u.hostname !== "127.0.0.1") throw new Error(`recusado: o host precisa ser localhost ou 127.0.0.1 (veio "${u.hostname}")`);
  // parâmetros que fariam o driver ir para outro lugar
  for (const k of ["host", "hostaddr", "port", "dbname", "service"]) if (u.searchParams.has(k)) throw new Error(`recusado: a URL não pode ter o parâmetro "${k}"`);
  const database = decodeURIComponent(u.pathname.replace(/^\//, ""));
  if (!database.endsWith("_local")) throw new Error(`recusado: o nome do banco precisa terminar em "_local" (veio "${database}")`);
  return { host: u.hostname, port: Number(port), user: decodeURIComponent(u.username) || env.PGUSER || "postgres", password: decodeURIComponent(u.password), database };
}

interface Dump {
  debate: Record<string, unknown>;
  segments: Record<string, unknown>[];
  claims: Record<string, unknown>[];
  speaker_map: Record<string, unknown>[];
}

function readDump(file: string): Dump {
  const d = JSON.parse(readFileSync(file, "utf8")) as Partial<Dump>;
  if (!d.debate || typeof d.debate !== "object" || !Array.isArray(d.segments) || !Array.isArray(d.claims) || !Array.isArray(d.speaker_map)) {
    throw new Error("dump inválido: esperado {debate, segments, claims, speaker_map}");
  }
  return d as Dump;
}

/** Insere as linhas de um dump usando só as colunas que existem nas duas pontas (tipos convertidos pelo Postgres). */
async function insertRows(c: pg.Client, table: string, rows: Record<string, unknown>[]): Promise<number> {
  if (!rows.length) return 0;
  const cols = (await c.query<{ column_name: string }>("SELECT column_name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = $1", [table])).rows.map((r) => r.column_name);
  const use = Object.keys(rows[0]!).filter((k) => cols.includes(k));
  const list = use.map((k) => `"${k}"`).join(", ");
  const r = await c.query(`INSERT INTO ${table} (${list}) SELECT ${list} FROM jsonb_populate_recordset(NULL::${table}, $1::jsonb)`, [JSON.stringify(rows)]);
  return r.rowCount ?? 0;
}

async function main() {
  const file = process.argv[2];
  if (!file || file === "--help" || file === "-h") {
    console.log(USAGE);
    return;
  }
  // variáveis já exportadas têm prioridade; o .env da raiz costuma apontar para a produção, e então o guarda recusa
  loadEnv({ path: path.resolve(here, "../../../.env"), quiet: true });
  loadEnv({ path: path.resolve(here, "../.env"), quiet: true });
  const target = assertLocalDatabase(process.env.DATABASE_URL);
  const dump = readDump(file);
  const id = Number(dump.debate.id);
  const slug = String(dump.debate.slug);
  if (!Number.isInteger(id) || !slug) throw new Error("dump inválido: debate sem id ou slug");

  console.log(`banco local: ${target.host}:${target.port}/${target.database}`);
  const client = new pg.Client({ ...target, connectionTimeoutMillis: 5000 });
  await client.connect();
  try {
    // confere de novo, já conectado, que é mesmo o banco local esperado
    const who = (await client.query<{ db: string; port: number | null }>("SELECT current_database() AS db, inet_server_port() AS port")).rows[0]!;
    if (!who.db.endsWith("_local") || who.port === 5433) throw new Error(`recusado: conectou em "${who.db}" (porta ${who.port})`);

    const schema = readFileSync(path.resolve(here, "../../../db/schema.sql"), "utf8");
    await client.query("BEGIN");
    await client.query(schema);
    // ON DELETE CASCADE leva speaker_map, segments, claims, turns e claim_reviews do debate
    await client.query("DELETE FROM debates WHERE id = $1 OR slug = $2", [id, slug]);
    const n = {
      debates: await insertRows(client, "debates", [dump.debate]),
      speaker_map: await insertRows(client, "speaker_map", dump.speaker_map),
      segments: await insertRows(client, "segments", dump.segments),
      // uma só instrução: a FK duplicate_of → claims é checada no fim dela
      claims: await insertRows(client, "claims", dump.claims),
    };
    for (const t of ["debates", "segments", "claims"]) {
      await client.query(`SELECT setval(pg_get_serial_sequence('${t}', 'id'), (SELECT COALESCE(max(id), 0) + 1 FROM ${t}), false)`);
    }
    await client.query("COMMIT");
    console.log(`carregado "${slug}" (id ${id}): ${n.debates} debate, ${n.speaker_map} speaker_map, ${n.segments} segmentos, ${n.claims} claims`);
  } catch (e) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw e;
  } finally {
    await client.end();
  }
}

// só roda como script (os testes importam assertLocalDatabase sem tocar em banco)
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((e) => {
    console.error(`ERRO: ${e instanceof Error ? e.message : String(e)}`);
    process.exitCode = 1;
  });
}
