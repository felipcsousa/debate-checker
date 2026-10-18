/**
 * Teste de carga de /live e /snapshot (e opcionalmente /feed) com autocannon.
 *
 *   node apps/web/scripts/load-feed.mjs [baseUrl] [slug]
 *   BASE=http://localhost:3999 SLUG=demo CONNECTIONS=500 DURATION=15 node apps/web/scripts/load-feed.mjs
 *
 * Aponte para uma instância LOCAL (`next start`), nunca para produção. Imprime req/s, latência
 * (p50/p99), total de respostas 2xx / 304 / outras e erros de rede/timeouts por rota.
 * Para medir a CDN depois do deploy, use curl (veja cf-cache-status); este script mede o Node.
 */
import { spawnSync } from "node:child_process";

const base = process.argv[2] ?? process.env.BASE ?? "http://localhost:3999";
const slug = process.argv[3] ?? process.env.SLUG ?? "demo";
const connections = process.env.CONNECTIONS ?? "500";
const duration = process.env.DURATION ?? "15";
const paths = (process.env.PATHS ?? "live,snapshot").split(",");

if (!/^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(base) && process.env.ALLOW_REMOTE !== "1") {
  console.error(`Recusado: ${base} não é local. Defina ALLOW_REMOTE=1 se for mesmo isso.`);
  process.exit(1);
}

for (const p of paths) {
  const url = `${base}/api/debates/${slug}/${p}`;
  const r = spawnSync("npx", ["autocannon", "-c", connections, "-d", duration, "--json", url], {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  if (r.status !== 0) {
    console.error(`${p}: autocannon falhou\n${r.stderr}`);
    process.exitCode = 1;
    continue;
  }
  const j = JSON.parse(r.stdout);
  console.log(
    [
      `${p.padEnd(9)} ${url}`,
      `  req/s   média ${j.requests.average}  (mín ${j.requests.min}, máx ${j.requests.max})  total ${j.requests.total}`,
      `  latência p50 ${j.latency.p50} ms  p99 ${j.latency.p99} ms  máx ${j.latency.max} ms`,
      `  2xx ${j["2xx"]}  non2xx ${j.non2xx}  erros ${j.errors}  timeouts ${j.timeouts}  throughput ${(j.throughput.average / 1e6).toFixed(1)} MB/s`,
    ].join("\n"),
  );
}
