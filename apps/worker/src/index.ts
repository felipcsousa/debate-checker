import path from "node:path";
import { fileURLToPath } from "node:url";
import { config as loadEnv } from "dotenv";

const here = path.dirname(fileURLToPath(import.meta.url));
// .env da raiz do monorepo (apps/worker/src → ../../../.env); variáveis já exportadas têm prioridade.
loadEnv({ path: path.resolve(here, "../../../.env"), quiet: true });
loadEnv({ path: path.resolve(here, "../.env"), quiet: true });

import "./http.ts";
import { dryRun } from "./audio.ts";
import * as db from "./db.ts";
import { errMsg, log, sleep } from "./log.ts";
import { DebateRun, type RunOutcome } from "./pipeline.ts";

const argv = process.argv.slice(2);

function flag(name: string): boolean {
  return argv.includes(`--${name}`);
}
function opt(name: string): string | undefined {
  const i = argv.indexOf(`--${name}`);
  if (i >= 0 && argv[i + 1] && !argv[i + 1]!.startsWith("--")) return argv[i + 1];
  const eq = argv.find((a) => a.startsWith(`--${name}=`));
  return eq?.slice(name.length + 3);
}

process.on("unhandledRejection", (e) => log("worker", `unhandledRejection: ${errMsg(e)}`));
process.on("uncaughtException", (e) => log("worker", `uncaughtException: ${errMsg(e)}`));

function requireEnv(names: string[]): void {
  const missing = names.filter((n) => !process.env[n]);
  if (missing.length) {
    console.error(`Variáveis de ambiente ausentes: ${missing.join(", ")} (veja .env.example)`);
    process.exit(1);
  }
}

async function main(): Promise<void> {
  if (flag("dry-run")) {
    // Sem DB e sem chaves: só valida yt-dlp + ffmpeg.
    const source = opt("source") ?? argv.find((a) => !a.startsWith("--") && a !== opt("seconds") && a !== opt("start")) ?? process.env.DRY_RUN_SOURCE;
    if (!source) {
      console.error('Uso: pnpm --filter worker dry-run -- --source "<url do YouTube ou arquivo>" [--seconds 10] [--start 0]');
      process.exit(2);
    }
    const ok = await dryRun(source, Number(opt("seconds") ?? 10), Number(opt("start") ?? 0));
    process.exit(ok ? 0 : 1);
  }

  requireEnv(["DATABASE_URL", "ASSEMBLYAI_API_KEY", "OPENROUTER_API_KEY", "MODEL_FAST", "MODEL_FACTCHECK"]);

  if (flag("once")) {
    const slug = opt("slug");
    if (!slug) {
      console.error("Uso: pnpm --filter worker run once -- --slug <slug> [--resume]");
      process.exit(2);
    }
    const debate = await db.getDebateBySlug(slug);
    if (!debate) {
      console.error(`Debate "${slug}" não encontrado`);
      process.exit(1);
    }
    log("worker", `modo once: "${debate.title}" (status atual: ${debate.status}, ignorado; o status não é alterado)`);
    const run = new DebateRun(debate, { resume: flag("resume"), markEnded: false });
    const stop = () => run.requestStop(false);
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
    const hb = setInterval(() => void db.heartbeat(debate.id).catch(() => undefined), 3000);
    await run.start();
    const outcome = await run.outcome;
    clearInterval(hb);
    log("worker", `fim: ${outcome}`);
    await db.closePool();
    process.exit(outcome === "error" ? 1 : 0);
  }

  await loop();
}

async function loop(): Promise<void> {
  log("worker", "iniciado; consultando debates com status live a cada 3 s");
  let shuttingDown = false;
  let current: { run: DebateRun; id: number; stopping: boolean } | null = null;
  let cooldownUntil = 0;
  let failStreak = 0;

  const shutdown = async () => {
    if (shuttingDown) return;
    shuttingDown = true;
    log("worker", "sinal de encerramento recebido; fechando pipeline (o status do debate não muda)");
    current?.run.requestStop(false);
    await Promise.race([current?.run.outcome, sleep(150_000)]);
    await db.closePool().catch(() => undefined);
    process.exit(0);
  };
  process.on("SIGINT", () => void shutdown());
  process.on("SIGTERM", () => void shutdown());

  while (!shuttingDown) {
    try {
      const active = await db.listActiveDebates();
      if (current) {
        const d = active.find((x) => x.id === current!.id);
        if (!d) {
          if (!current.stopping) {
            current.stopping = true;
            log("worker", "debate não está mais live/stopping; encerrando pipeline");
            current.run.requestStop(false);
          }
        } else if (d.status === "stopping") {
          if (!current.stopping) {
            current.stopping = true;
            log("worker", `debate "${d.slug}": stopping → encerrando limpo`);
            current.run.requestStop(true);
          }
        } else {
          await db.heartbeat(d.id);
        }
      } else {
        for (const orphan of active.filter((x) => x.status === "stopping")) {
          await db.markEnded(orphan.id, "stopping"); // ninguém rodando: conclui (só se continua 'stopping')
        }
        const live = active.find((x) => x.status === "live");
        if (live && Date.now() >= cooldownUntil) {
          log("worker", `iniciando debate "${live.slug}" (${live.title})`);
          const run = new DebateRun(live, { resume: true, markEnded: true });
          const cur = { run, id: live.id, stopping: false };
          current = cur;
          void run.start();
          void run.outcome.then((o: RunOutcome) => {
            current = null;
            if (o === "error") {
              failStreak++;
              const wait = Math.min(60_000, 10_000 * failStreak);
              cooldownUntil = Date.now() + wait;
              log("worker", `execução terminou com erro; nova tentativa em ${wait / 1000}s`);
            } else failStreak = 0;
          });
        }
      }
    } catch (e) {
      log("worker", `ciclo falhou: ${errMsg(e)}`);
    }
    await sleep(3000);
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
