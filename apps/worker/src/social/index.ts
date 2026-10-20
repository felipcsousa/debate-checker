// Worker de redes sociais (docs/redes.md, seção 1). Processo próprio, separado do worker de debate:
//   pnpm --filter worker social            laço contínuo
//   pnpm --filter worker social -- --once  um ciclo completo (coleta, fila de posts, checagens) e sai
import path from "node:path";
import { fileURLToPath } from "node:url";
import { config as loadEnv } from "dotenv";

const here = path.dirname(fileURLToPath(import.meta.url));
// .env da raiz do monorepo (apps/worker/src/social → ../../../../.env); variáveis já exportadas têm prioridade.
loadEnv({ path: path.resolve(here, "../../../../.env"), quiet: true });
loadEnv({ path: path.resolve(here, "../../.env"), quiet: true });
// pool do banco de no máximo 2 conexões (db.ts lê PG_POOL_MAX na primeira consulta)
process.env.PG_POOL_MAX = String(Math.min(2, Number(process.env.PG_POOL_MAX) || 2));

import "../http.ts";
import { closePool } from "../db.ts";
import { errMsg, log, sleep } from "../log.ts";
import { drainArchives, runRearchiveOnce } from "./archive.ts";
import { CHECK_CONCURRENCY, runCheckQueueOnce } from "./check.ts";
import { buildCollectors } from "./collectors/index.ts";
import { pollMs, runPollOnce } from "./collect.ts";
import { verifyPublishedPosts } from "./deleted.ts";
import { cleanAudio, defaultDeps, runQueueOnce } from "./process.ts";
import { resetStaleChecks } from "./store.ts";


process.on("unhandledRejection", (e) => log("redes", `unhandledRejection: ${errMsg(e)}`));
process.on("uncaughtException", (e) => log("redes", `uncaughtException: ${errMsg(e)}`));

const QUEUE_EVERY_MS = 10_000;
const DELETED_EVERY_MS = 30 * 60_000;
const REARCHIVE_EVERY_MS = 15 * 60_000;
const POST_CONCURRENCY = Number(process.env.SOCIAL_POST_CONCURRENCY) || 2;

let stopping = false;
/** Cancelado no primeiro SIGINT/SIGTERM: interrompe yt-dlp, fetch e chamadas ao modelo em andamento. */
const shutdown = new AbortController();

/** Repete `fn` a cada `everyMs` até o processo parar; um erro numa volta não derruba o laço. */
async function loop(name: string, everyMs: number, fn: () => Promise<unknown>, firstDelayMs = 0): Promise<void> {
  if (firstDelayMs) await sleepUnlessStopping(firstDelayMs);
  while (!stopping) {
    try {
      await fn();
    } catch (e) {
      log("redes", `${name}: ${errMsg(e)}`);
    }
    await sleepUnlessStopping(everyMs);
  }
}

async function sleepUnlessStopping(ms: number): Promise<void> {
  for (let left = ms; left > 0 && !stopping; left -= 500) await sleep(Math.min(500, left));
}

function describeDb(): string {
  try {
    const u = new URL(process.env.DATABASE_URL!);
    return `${u.hostname}:${u.port || 5432}${u.pathname}`;
  } catch {
    return "(DATABASE_URL inválida)";
  }
}

async function once(collectors: ReturnType<typeof buildCollectors>): Promise<void> {
  const poll = await runPollOnce(collectors, process.env, shutdown.signal);
  log("redes", `ciclo: ${poll.accounts} conta(s) coletada(s), ${poll.inserted} post(s) novo(s), ${poll.edited} editado(s), ${poll.errors} erro(s)`);
  // cada volta avança um passo de cada post (new → fetching → ... → done); 12 voltas cobrem o caminho mais longo
  let steps = 0;
  for (let i = 0; i < 12; i++) {
    const n = await runQueueOnce(POST_CONCURRENCY, defaultDeps, shutdown.signal);
    steps += n;
    if (!n) break;
  }
  let checks = 0;
  for (let i = 0; i < 5; i++) {
    const n = await runCheckQueueOnce(CHECK_CONCURRENCY, undefined, shutdown.signal);
    checks += n;
    if (!n) break;
  }
  log("redes", `ciclo: ${steps} passo(s) de post, ${checks} checagem(ns) por IA`);
}

async function main(): Promise<void> {
  if (!process.env.DATABASE_URL) {
    console.error("Variável de ambiente ausente: DATABASE_URL (veja .env.example)");
    process.exit(1);
  }
  const collectors = buildCollectors();
  log("redes", `iniciando contra ${describeDb()}; coletores: ${[...collectors.keys()].join(", ")}; coleta a cada ${pollMs() / 1000}s`);
  for (const [k, why] of [
    ["OPENROUTER_API_KEY", "extração e checagem por IA"],
    ["MODEL_FAST", "extração e memória de checagens"],
    ["MODEL_FACTCHECK", "checagem por IA"],
    ["ASSEMBLYAI_API_KEY", "transcrição de vídeos (sem ela, o post segue só com o texto)"],
  ] as const) {
    if (!process.env[k]) log("redes", `aviso: ${k} não definida — ${why}${k === "ASSEMBLYAI_API_KEY" ? "" : "; os posts afetados vão para error com a explicação"}`);
  }

  await cleanAudio(defaultDeps.audioDir); // sobras de um processo que caiu no meio de um download
  const reset = await resetStaleChecks();
  if (reset) log("redes", `${reset} checagem(ns) presa(s) em 'checking' voltaram a 'pending'`);

  if (process.argv.includes("--once")) {
    await once(collectors);
    // uma volta do rearquivamento, dentro do mesmo limite de espera dos arquivamentos em andamento
    await Promise.all([
      runRearchiveOnce(AbortSignal.any([shutdown.signal, AbortSignal.timeout(20_000)])).then((n) => log("redes", `ciclo: ${n} cópia(s) arquivada(s) no rearquivamento`)),
      drainArchives(20_000),
    ]);
    await closePool();
    return;
  }

  const stop = () => {
    if (stopping) {
      log("redes", "segundo sinal: saindo agora");
      process.exit(1);
    }
    stopping = true;
    shutdown.abort();
    log("redes", "encerrando… (um segundo sinal força a saída)");
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);

  await Promise.all([
    loop("coleta", Math.min(pollMs(), 10_000), () => runPollOnce(collectors, process.env, shutdown.signal)),
    loop("fila de posts", QUEUE_EVERY_MS, () => runQueueOnce(POST_CONCURRENCY, defaultDeps, shutdown.signal)),
    loop("checagens", QUEUE_EVERY_MS, () => runCheckQueueOnce(CHECK_CONCURRENCY, undefined, shutdown.signal)),
    loop("checagens presas", 5 * 60_000, () => resetStaleChecks(), 5 * 60_000),
    loop("rearquivamento", REARCHIVE_EVERY_MS, () => runRearchiveOnce(shutdown.signal), 60_000),
    loop("apagamento", DELETED_EVERY_MS, () => verifyPublishedPosts(), 60_000),
  ]);
  await drainArchives(0);
  await closePool();
  log("redes", "encerrado");
}

main().catch(async (e) => {
  console.error(`ERRO: ${errMsg(e)}`);
  await closePool().catch(() => undefined);
  process.exitCode = 1;
});
