import Redis from "ioredis";

const g = globalThis as unknown as { __debateRedis?: Redis };

let lastErrorLog = 0;

export function getRedis(): Redis {
  if (!g.__debateRedis) {
    const url = process.env.REDIS_URL;
    if (!url) throw new Error("REDIS_URL não configurada");
    // Falha rápido: comandos esperam a conexão (cold start) por até 1 s; sem Redis a rota
    // responde 503 e o cliente cai na simulação.
    const redis = new Redis(url, {
      maxRetriesPerRequest: 1,
      commandTimeout: 1000,
      connectTimeout: 3000,
    });
    redis.on("error", (err) => {
      // Reconexões geram erro em loop; no máximo uma linha a cada 30 s.
      if (Date.now() - lastErrorLog < 30_000) return;
      lastErrorLog = Date.now();
      console.error("[redis] erro:", err.message);
    });
    g.__debateRedis = redis;
  }
  return g.__debateRedis;
}
