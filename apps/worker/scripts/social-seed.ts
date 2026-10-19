// Cria ou atualiza `people` e `social_accounts` a partir de social-seed.json (docs/redes.md, 1.5).
// Só roda contra banco local (mesma guarda de load-dump.ts), a menos que receba --prod explícito.
// Uso: tsx scripts/social-seed.ts [--file <seed.json>] [--prod]
//      DATABASE_URL=postgres://localhost:5432/debate_local
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { config as loadEnv } from "dotenv";
import pg from "pg";
import { PLATFORMS, type Platform } from "@debate/shared";
import { assertLocalDatabase } from "./load-dump.ts";

const here = path.dirname(fileURLToPath(import.meta.url));

const USAGE = `Uso: tsx scripts/social-seed.ts [--file <seed.json>] [--prod]

Cria ou atualiza pessoas e contas de redes a partir do JSON (padrão: scripts/social-seed.json).
Contas com "confirmed": false entram INATIVAS (handle a confirmar): a redação confirma e ativa pelo backoffice.
Uma conta que já existe não tem "active", cursor nem métricas alteradas; só URL e modo.
Sem --prod, só roda se DATABASE_URL for localhost/127.0.0.1 e o banco terminar em "_local" (a porta 5433 é a produção).`;

export interface SeedAccount {
  platform: Platform;
  handle: string;
  url?: string | null;
  mode?: "auto" | "manual";
  confirmed?: boolean;
}
export interface SeedPerson {
  id: string;
  name: string;
  party?: string | null;
  role?: string | null;
  color?: string | null;
  photo_url?: string | null;
  accounts?: SeedAccount[];
}

/** Valida o arquivo de sementes e lança com o motivo. */
export function parseSeed(raw: unknown): SeedPerson[] {
  const people = (raw as { people?: unknown } | null)?.people;
  if (!Array.isArray(people)) throw new Error('seed inválido: esperado { "people": [...] }');
  const seen = new Set<string>();
  return people.map((p: SeedPerson, i) => {
    if (!p || typeof p.id !== "string" || !/^[a-z0-9-]+$/.test(p.id) || typeof p.name !== "string" || !p.name.trim()) throw new Error(`seed inválido: pessoa #${i + 1} precisa de id (slug) e name`);
    for (const a of p.accounts ?? []) {
      if (!(PLATFORMS as readonly string[]).includes(a.platform)) throw new Error(`seed inválido: plataforma "${a.platform}" (${p.id})`);
      if (typeof a.handle !== "string" || !a.handle.trim()) throw new Error(`seed inválido: conta sem handle (${p.id}/${a.platform})`);
      if (a.mode && a.mode !== "auto" && a.mode !== "manual") throw new Error(`seed inválido: mode "${a.mode}" (${p.id}/${a.platform})`);
      const key = `${a.platform}:${a.handle.toLowerCase()}`;
      if (seen.has(key)) throw new Error(`seed inválido: conta repetida ${key}`);
      seen.add(key);
    }
    return p;
  });
}

async function main() {
  const argv = process.argv.slice(2);
  if (argv.includes("--help") || argv.includes("-h")) {
    console.log(USAGE);
    return;
  }
  const fi = argv.indexOf("--file");
  const file = fi >= 0 && argv[fi + 1] ? path.resolve(argv[fi + 1]!) : path.join(here, "social-seed.json");
  const prod = argv.includes("--prod");
  // variáveis já exportadas têm prioridade; o .env da raiz costuma apontar para a produção, e então a guarda recusa
  loadEnv({ path: path.resolve(here, "../../../.env"), quiet: true });
  loadEnv({ path: path.resolve(here, "../.env"), quiet: true });
  const people = parseSeed(JSON.parse(readFileSync(file, "utf8")));

  let config: pg.ClientConfig;
  if (prod) {
    if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL não definida");
    config = { connectionString: process.env.DATABASE_URL, connectionTimeoutMillis: 10_000 };
    console.log("ATENÇÃO: --prod explícito; gravando no banco apontado por DATABASE_URL");
  } else {
    const t = assertLocalDatabase(process.env.DATABASE_URL);
    console.log(`banco local: ${t.host}:${t.port}/${t.database}`);
    config = { ...t, connectionTimeoutMillis: 5000 };
  }
  const client = new pg.Client(config);
  await client.connect();
  try {
    if (!prod) {
      const who = (await client.query<{ db: string; port: number | null }>("SELECT current_database() AS db, inet_server_port() AS port")).rows[0]!;
      if (!who.db.endsWith("_local") || who.port === 5433) throw new Error(`recusado: conectou em "${who.db}" (porta ${who.port})`);
    }
    await client.query("BEGIN");
    let accounts = 0;
    for (const p of people) {
      // campos editoriais (nome, partido, foto, cor, cargo) nunca são sobrescritos: a redação pode tê-los editado
      await client.query(
        `INSERT INTO people (id, name, party, role, color, photo_url) VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (id) DO NOTHING`,
        [p.id, p.name, p.party ?? null, p.role ?? null, p.color ?? null, p.photo_url ?? null],
      );
      for (const a of p.accounts ?? []) {
        const handle = a.handle.trim();
        await client.query(
          `INSERT INTO social_accounts (person_id, platform, handle, url, mode, active) VALUES ($1,$2,$3,$4,$5,$6)
           ON CONFLICT (platform, handle) DO UPDATE SET url = EXCLUDED.url WHERE social_accounts.url IS NULL AND EXCLUDED.url IS NOT NULL`,
          [p.id, a.platform, handle, a.url ?? null, a.mode ?? "manual", a.confirmed === true],
        );
        accounts++;
      }
    }
    await client.query("COMMIT");
    const pending = people.flatMap((p) => p.accounts ?? []).filter((a) => a.confirmed !== true).length;
    console.log(`${people.length} pessoa(s), ${accounts} conta(s) gravada(s); ${pending} a confirmar (inativas até a redação ativá-las)`);
  } catch (e) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw e;
  } finally {
    await client.end();
  }
}

// só roda como script (os testes importam parseSeed sem tocar em banco)
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((e) => {
    console.error(`ERRO: ${e instanceof Error ? e.message : String(e)}`);
    process.exitCode = 1;
  });
}
