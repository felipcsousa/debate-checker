import { getRedis } from "./redis";

// Torcida: um voto por visitante por debate. HASH votes (visitorId → opção) e HASH counts
// (opção → n) no Redis; a troca de lado é um script Lua para ficar atômica entre réplicas.
export const UNDECIDED = "undecided";
const TTL_S = 30 * 86_400;

export interface SupportState {
  counts: Record<string, number>;
  total: number;
  mine: string | null;
}

const votesKey = (debateId: number) => `support:${debateId}:votes`;
const countsKey = (debateId: number) => `support:${debateId}:counts`;

/** Opções válidas: os candidatos do debate + "Ainda não decidi". */
export function supportOptions(candidates: { id: string }[]): string[] {
  return [...candidates.map((c) => c.id), UNDECIDED];
}

// ARGV: visitorId, nova opção ("" = retirar), TTL. Mesmo voto repetido = no-op.
const VOTE_SCRIPT = `
local old = redis.call('HGET', KEYS[1], ARGV[1])
local new = ARGV[2]
if (old or '') ~= new then
  if old then
    if redis.call('HINCRBY', KEYS[2], old, -1) <= 0 then redis.call('HDEL', KEYS[2], old) end
  end
  if new == '' then
    redis.call('HDEL', KEYS[1], ARGV[1])
  else
    redis.call('HSET', KEYS[1], ARGV[1], new)
    redis.call('HINCRBY', KEYS[2], new, 1)
  end
end
redis.call('EXPIRE', KEYS[1], ARGV[3])
redis.call('EXPIRE', KEYS[2], ARGV[3])
return 1
`;

// Cache só da leitura das contagens, por 2 s (o `mine` é sempre fresco).
const cache = new Map<number, { expires: number; promise: Promise<Record<string, string>> }>();

function rawCounts(debateId: number): Promise<Record<string, string>> {
  const cached = cache.get(debateId);
  if (cached && cached.expires > Date.now()) return cached.promise;
  const entry = { expires: Date.now() + 2000, promise: getRedis().hgetall(countsKey(debateId)) };
  cache.set(debateId, entry);
  entry.promise.catch(() => {
    if (cache.get(debateId) === entry) cache.delete(debateId);
  });
  for (const [id, value] of cache) if (value.expires < Date.now()) cache.delete(id);
  return entry.promise;
}

function shape(raw: Record<string, string>, options: string[], mine: string | null): SupportState {
  const counts: Record<string, number> = {};
  let total = 0;
  for (const option of options) {
    const n = Math.max(0, Number(raw[option]) || 0);
    counts[option] = n;
    total += n;
  }
  return { counts, total, mine: mine !== null && options.includes(mine) ? mine : null };
}

/** Contagens (cache de 2 s) e, se houver visitorId, o voto atual dele (sempre fresco). */
export async function getSupport(debateId: number, options: string[], visitorId?: string): Promise<SupportState> {
  const [raw, mine] = await Promise.all([
    rawCounts(debateId),
    visitorId ? getRedis().hget(votesKey(debateId), visitorId) : Promise.resolve(null),
  ]);
  return shape(raw, options, mine);
}

/** Aplica o voto (ou retira com `null`) de forma atômica e devolve o estado sem cache. */
export async function castSupport(debateId: number, options: string[], visitorId: string, choice: string | null): Promise<SupportState> {
  if (choice !== null && !options.includes(choice)) throw new Error("opção inválida");
  const redis = getRedis();
  await redis.eval(VOTE_SCRIPT, 2, votesKey(debateId), countsKey(debateId), visitorId, choice ?? "", TTL_S);
  cache.delete(debateId);
  const [raw, mine] = await Promise.all([redis.hgetall(countsKey(debateId)), redis.hget(votesKey(debateId), visitorId)]);
  return shape(raw, options, mine);
}
