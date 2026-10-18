import { getRedis } from "./redis";

export interface ChatMessage {
  id: number;
  nick: string;
  text: string;
  /** ms epoch */
  at: number;
  /** Mensagem paga via LivePix (valor em centavos); texto pode vir vazio (filtrada). */
  pix?: { amount: number; currency: string };
}

export const NICK_MIN = 2;
export const NICK_MAX = 20;
export const TEXT_MAX = 200;

/** Mensagens guardadas por debate, apagadas lembradas e mensagens por resposta do GET. */
export const CHAT_KEEP = 200;
export const CHAT_DELETED_KEEP = 100;
export const CHAT_PAGE = 50;
const TTL_S = 7 * 86_400;

// ------------------------------------------------------------------------
// Validação e normalização (puras)
// ------------------------------------------------------------------------

export type Clean = { ok: true; value: string } | { ok: false; error: string };

// Invisíveis (zero-width, marcas de direção, soft hyphen, BOM) somem; espaços e quebras viram um espaço; o resto do controle some.
function squash(raw: string): string {
  return raw
    .normalize("NFC")
    .replace(/[\p{Cf}\u00ad\u180e\u3164\u115f\u1160\uffa0\u2800]/gu, "")
    .replace(/\s+/gu, " ")
    .replace(/\p{Cc}/gu, "")
    .trim();
}

const length = (s: string) => Array.from(s).length;

/** Nick: letras (com acento), números, espaço, `_`, `-`, `.`; 2–20 caracteres, ao menos duas letras ou números. */
export function cleanNick(raw: unknown): Clean {
  if (typeof raw !== "string") return { ok: false, error: "Apelido inválido." };
  const nick = squash(raw);
  const n = length(nick);
  if (n < NICK_MIN || n > NICK_MAX) return { ok: false, error: `O apelido deve ter de ${NICK_MIN} a ${NICK_MAX} caracteres.` };
  if (!/^[\p{L}\p{N} _.-]+$/u.test(nick) || (nick.match(/[\p{L}\p{N}]/gu)?.length ?? 0) < 2) {
    return { ok: false, error: "Use só letras, números, espaço, _ - e ." };
  }
  return { ok: true, value: nick };
}

/** Texto: colapsa espaços/quebras, remove controle/invisíveis; 1–200 caracteres. */
export function cleanText(raw: unknown): Clean {
  if (typeof raw !== "string") return { ok: false, error: "Mensagem inválida." };
  const text = squash(raw);
  const n = length(text);
  if (n < 1) return { ok: false, error: "Escreva uma mensagem." };
  if (n > TEXT_MAX) return { ok: false, error: `A mensagem deve ter até ${TEXT_MAX} caracteres.` };
  return { ok: true, value: text };
}

/** Segundos até a janela fixa de `windowS` (a do allowRate) virar. */
export function retryAfterS(windowS: number, now = Date.now()): number {
  return Math.max(1, Math.ceil(windowS - ((now / 1000) % windowS)));
}

// ------------------------------------------------------------------------
// Redis
// ------------------------------------------------------------------------

const seqKey = (debateId: number) => `chat:${debateId}:seq`;
const msgsKey = (debateId: number) => `chat:${debateId}:msgs`;
const deletedKey = (debateId: number) => `chat:${debateId}:deleted`;
/** Pix recentes à parte: num chat movimentado saem da lista geral antes do destaque acabar. */
const pixKey = (debateId: number) => `chat:${debateId}:pix`;
const PIX_KEEP = 20;
const lastKey = (debateId: number, visitorId: string) => `chat:${debateId}:last:${visitorId}`;

function checkExec(results: [Error | null, unknown][] | null): void {
  const failed = results?.find(([error]) => error);
  if (failed) throw failed[0];
  if (!results) throw new Error("resposta vazia do Redis");
}

/** True se for idêntica à última mensagem enviada pelo visitante nos últimos 30 s (só leitura). */
export async function isRepeat(debateId: number, visitorId: string, text: string): Promise<boolean> {
  return (await getRedis().get(lastKey(debateId, visitorId))) === text.toLowerCase();
}

/** Registra o texto como a última mensagem do visitante; chamar só depois de addMessage ter dado certo. */
export async function markSent(debateId: number, visitorId: string, text: string): Promise<void> {
  await getRedis().set(lastKey(debateId, visitorId), text.toLowerCase(), "EX", 30);
}

// Atômico: o id nasce e entra na lista no mesmo script, então a ordem da lista segue a dos ids.
const ADD_SCRIPT = `
local id = redis.call('INCR', KEYS[1])
local msg = {id = id, nick = ARGV[1], text = ARGV[2], at = tonumber(ARGV[3])}
local pix = ARGV[6] ~= ''
if pix then msg.pix = {amount = tonumber(ARGV[6]), currency = ARGV[7]} end
msg = cjson.encode(msg)
redis.call('LPUSH', KEYS[2], msg)
if pix then
  redis.call('LPUSH', KEYS[3], msg)
  redis.call('LTRIM', KEYS[3], 0, tonumber(ARGV[8]) - 1)
  redis.call('EXPIRE', KEYS[3], tonumber(ARGV[5]))
end
redis.call('LTRIM', KEYS[2], 0, tonumber(ARGV[4]) - 1)
redis.call('EXPIRE', KEYS[2], tonumber(ARGV[5]))
redis.call('EXPIRE', KEYS[1], tonumber(ARGV[5]))
return id
`;

export async function addMessage(debateId: number, nick: string, text: string, pix?: ChatMessage["pix"]): Promise<ChatMessage> {
  const at = Date.now();
  const id = Number(
    await getRedis().eval(
      ADD_SCRIPT,
      3,
      seqKey(debateId),
      msgsKey(debateId),
      pixKey(debateId),
      nick,
      text,
      String(at),
      String(CHAT_KEEP),
      String(TTL_S),
      pix ? String(pix.amount) : "",
      pix?.currency ?? "",
      String(PIX_KEEP),
    ),
  );
  // Sem invalidar o cache de leitura: quem enviou já recebe a mensagem na resposta e os demais a veem em até 1 s.
  return pix ? { id, nick, text, at, pix } : { id, nick, text, at };
}

interface Snapshot {
  messages: ChatMessage[];
  deleted: number[];
  pix?: ChatMessage[];
}

// Cache de 1 s por debate (lista inteira); cada requisição filtra `after` em memória.
const cache = new Map<number, { expires: number; promise: Promise<Snapshot> }>();

function parseMessage(raw: string): ChatMessage | null {
  try {
    const m = JSON.parse(raw);
    if (typeof m?.id === "number" && typeof m.nick === "string" && typeof m.text === "string" && typeof m.at === "number") return m;
  } catch {}
  return null;
}

function loadSnapshot(debateId: number): Promise<Snapshot> {
  const cached = cache.get(debateId);
  if (cached && cached.expires > Date.now()) return cached.promise;
  const entry = {
    expires: Date.now() + 1000,
    promise: (async (): Promise<Snapshot> => {
      const results = await getRedis()
        .multi()
        .lrange(msgsKey(debateId), 0, -1)
        .lrange(deletedKey(debateId), 0, -1)
        .lrange(pixKey(debateId), 0, -1)
        .exec();
      checkExec(results);
      const deleted = (results![1][1] as string[]).map(Number).filter(Number.isFinite);
      const gone = new Set(deleted);
      const messages = (results![0][1] as string[])
        .map(parseMessage)
        .filter((m): m is ChatMessage => m !== null && !gone.has(m.id))
        .sort((a, b) => a.id - b.id);
      const pix = (results![2][1] as string[]).map(parseMessage).filter((m): m is ChatMessage => m !== null && !gone.has(m.id));
      return { messages, deleted, pix };
    })(),
  };
  cache.set(debateId, entry);
  entry.promise.catch(() => {
    if (cache.get(debateId) === entry) cache.delete(debateId);
  });
  for (const [id, value] of cache) if (value.expires < Date.now()) cache.delete(id);
  return entry.promise;
}

/**
 * Até 50 mensagens com id > after (as mais recentes), em ordem crescente, e os ids apagados recentemente.
 * Na leitura do zero entram também os Pix recentes que ficaram de fora das 50 (o destaque ainda pode valer).
 */
export async function readChat(debateId: number, after = 0): Promise<{ messages: ChatMessage[]; deleted: number[] }> {
  const { messages, deleted, pix = [] } = await loadSnapshot(debateId);
  const page = messages.filter((m) => m.id > after).slice(-CHAT_PAGE);
  if (after > 0 || !pix.length) return { messages: page, deleted };
  const ids = new Set(page.map((m) => m.id));
  const older = pix.filter((m) => !ids.has(m.id));
  return { messages: older.length ? [...older, ...page].sort((a, b) => a.id - b.id) : page, deleted };
}

/** Remove a mensagem (se ainda estiver na lista) e lembra o id como apagado; true se a mensagem existia. */
export async function deleteMessage(debateId: number, id: number): Promise<boolean> {
  const redis = getRedis();
  const raws = await redis.lrange(msgsKey(debateId), 0, -1);
  const raw = raws.find((r) => parseMessage(r)?.id === id);
  const tx = redis.multi();
  if (raw !== undefined) tx.lrem(msgsKey(debateId), 1, raw);
  // Sem duplicata: tira o id se já estava e recoloca no topo.
  tx.lrem(deletedKey(debateId), 0, String(id)).lpush(deletedKey(debateId), String(id));
  tx.ltrim(deletedKey(debateId), 0, CHAT_DELETED_KEEP - 1).expire(deletedKey(debateId), TTL_S);
  checkExec(await tx.exec());
  cache.delete(debateId);
  return raw !== undefined;
}
