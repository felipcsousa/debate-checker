import { getRedis } from "./redis";
import { PRESENCE_TTL_S } from "./audience";

// Um sorted set por debate (membro = visitorId, score = último heartbeat em ms), compartilhado
// entre réplicas via Redis; cache só da leitura, por 2 s.
const counts = new Map<number, { expires: number; promise: Promise<number> }>();

const key = (debateId: number) => `presence:${debateId}`;

function countVisitors(debateId: number): Promise<number> {
  const cached = counts.get(debateId);
  if (cached && cached.expires > Date.now()) return cached.promise;
  const entry = {
    expires: Date.now() + 2000,
    promise: (async () => {
      const results = await getRedis()
        .multi()
        .zremrangebyscore(key(debateId), "-inf", Date.now() - PRESENCE_TTL_S * 1000)
        .zcard(key(debateId))
        .exec();
      const [error, count] = results?.[1] ?? [new Error("resposta vazia do Redis")];
      if (error) throw error;
      return Number(count);
    })(),
  };
  counts.set(debateId, entry);
  entry.promise.catch(() => {
    if (counts.get(debateId) === entry) counts.delete(debateId);
  });
  // Debates encerrados/antigos não ficam ocupando o cache indefinidamente.
  for (const [id, value] of counts) if (value.expires < Date.now()) counts.delete(id);
  return entry.promise;
}

/** Um heartbeat por navegador/debate; o cliente nunca informa a contagem. */
export async function recordVisitor(debateId: number, visitorId: string): Promise<number> {
  // A chave some sozinha uma hora depois do último heartbeat (debate encerrado).
  const results = await getRedis().multi().zadd(key(debateId), Date.now(), visitorId).pexpire(key(debateId), 3_600_000).exec();
  const failed = results?.find(([error]) => error);
  if (failed) throw failed[0];
  return countVisitors(debateId);
}

/** Saída imediata ao fechar a aba; o próximo heartbeat (se houver) recria a presença. */
export async function removeVisitor(debateId: number, visitorId: string): Promise<void> {
  await getRedis().zrem(key(debateId), visitorId);
}

/** Limite por IP (300/min, alto de propósito por causa de CGNAT) contra UUIDs aleatórios inflando a contagem. */
export async function allowHeartbeat(ip: string | null): Promise<boolean> {
  if (!ip) return true;
  const bucket = `rl:presence:${ip}:${Math.floor(Date.now() / 60_000)}`;
  const results = await getRedis().multi().incr(bucket).expire(bucket, 120).exec();
  const [error, hits] = results?.[0] ?? [new Error("resposta vazia do Redis")];
  if (error) throw error;
  return Number(hits) <= 300;
}
