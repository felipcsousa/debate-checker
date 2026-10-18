import { getRedis } from "./redis";

/** Janela fixa no Redis: true enquanto `key` tiver até `limit` hits na janela atual de `windowS` segundos. */
export async function allowRate(key: string, limit: number, windowS: number): Promise<boolean> {
  const bucket = `rl:${key}:${Math.floor(Date.now() / (windowS * 1000))}`;
  const results = await getRedis().multi().incr(bucket).expire(bucket, windowS * 2).exec();
  const [error, hits] = results?.[0] ?? [new Error("resposta vazia do Redis")];
  if (error) throw error;
  return Number(hits) <= limit;
}
