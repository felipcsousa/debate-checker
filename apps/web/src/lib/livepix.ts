import { createHash, timingSafeEqual } from "node:crypto";
import { getRedis } from "./redis";
import { query } from "./db";
import { cleanNick, cleanText, NICK_MAX } from "./chat";
import { checkText } from "./profanity";

/**
 * LivePix (doações via Pix com mensagem): token OAuth2 client credentials guardado no Redis
 * e leitura da mensagem pelo id que o webhook manda (o webhook não é assinado, então o
 * conteúdo vem sempre da API).
 */

const API = "https://api.livepix.gg/v2";
const TOKEN_URL = "https://oauth.livepix.gg/oauth2/token";
const TOKEN_KEY = "livepix:token";
const SEEN_TTL_S = 2 * 86_400;

export interface PixMessage {
  id: string;
  username: string;
  message: string;
  amount: number;
  currency: string;
  flagged: boolean;
}

export function livepixConfigured(): boolean {
  return Boolean(process.env.LIVEPIX_CLIENT_ID && process.env.LIVEPIX_CLIENT_SECRET && process.env.LIVEPIX_WEBHOOK_SECRET);
}

const digest = (s: string) => createHash("sha256").update(s).digest();

/** Segredo da URL do webhook (?secret=...), comparado em tempo constante. */
export function webhookSecretOk(given: string | null): boolean {
  const expected = process.env.LIVEPIX_WEBHOOK_SECRET;
  if (!expected || !given) return false;
  return timingSafeEqual(digest(given), digest(expected));
}

// A doc pede para reaproveitar o token até expirar (emitir demais pode encerrar a conta).
async function getToken(): Promise<string> {
  const redis = getRedis();
  const cached = await redis.get(TOKEN_KEY);
  if (cached) return cached;
  const res = await fetch(TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "client_credentials",
      client_id: process.env.LIVEPIX_CLIENT_ID ?? "",
      client_secret: process.env.LIVEPIX_CLIENT_SECRET ?? "",
      scope: "messages:read",
    }),
    signal: AbortSignal.timeout(8000),
    cache: "no-store",
  });
  if (!res.ok) throw new Error(`token LivePix: HTTP ${res.status}`);
  const data = (await res.json()) as { access_token?: unknown; expires_in?: unknown };
  if (typeof data.access_token !== "string") throw new Error("token LivePix: resposta inválida");
  const ttl = Math.max(60, (Number(data.expires_in) || 3600) - 120);
  await redis.set(TOKEN_KEY, data.access_token, "EX", ttl);
  return data.access_token;
}

export async function fetchPixMessage(id: string): Promise<PixMessage | null> {
  const get = async (token: string) =>
    fetch(`${API}/messages/${encodeURIComponent(id)}`, {
      headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
      signal: AbortSignal.timeout(8000),
      cache: "no-store",
    });
  let res = await get(await getToken());
  if (res.status === 401) {
    await getRedis().del(TOKEN_KEY);
    res = await get(await getToken());
  }
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`mensagem LivePix: HTTP ${res.status}`);
  const d = ((await res.json()) as { data?: Record<string, unknown> }).data;
  if (!d || typeof d.amount !== "number") throw new Error("mensagem LivePix: resposta inválida");
  return {
    id: String(d.id ?? id),
    username: typeof d.username === "string" ? d.username : "",
    message: typeof d.message === "string" ? d.message : "",
    amount: Math.max(0, Math.round(d.amount)),
    currency: typeof d.currency === "string" && /^[A-Z]{3}$/.test(d.currency) ? d.currency : "BRL",
    flagged: d.flagged === true,
  };
}

/** Reserva o id (webhook reenvia em falha e pode duplicar); false se já foi tratado. */
export async function claimPix(id: string): Promise<boolean> {
  return (await getRedis().set(`livepix:seen:${id}`, "1", "EX", SEEN_TTL_S, "NX")) === "OK";
}
export async function releasePix(id: string): Promise<void> {
  await getRedis().del(`livepix:seen:${id}`);
}

/** Apelido do apoiador nas regras do chat; o que não couber vira "Apoiador". */
export function pixNick(raw: string): string {
  const direct = cleanNick(raw);
  if (direct.ok) return checkText(direct.value).ok ? direct.value : "Apoiador";
  const stripped = Array.from(raw.normalize("NFC").replace(/[^\p{L}\p{N} _.-]+/gu, " ").replace(/\s+/g, " ").trim())
    .slice(0, NICK_MAX)
    .join("")
    .trim();
  const retry = cleanNick(stripped);
  return retry.ok && checkText(retry.value).ok ? retry.value : "Apoiador";
}

/** Texto da mensagem; sinalizada pelo LivePix, inválida ou barrada pelo filtro vira vazia (só o apoio aparece). */
export function pixText(m: PixMessage): string {
  if (m.flagged) return "";
  const t = cleanText(m.message);
  return t.ok && checkText(t.value).ok ? t.value : "";
}

/** Debate que recebe os Pix: LIVEPIX_DEBATE_SLUG ou o ao vivo (senão o próximo agendado). */
export async function targetDebateSlug(): Promise<string | null> {
  const fixed = process.env.LIVEPIX_DEBATE_SLUG?.trim();
  if (fixed) return fixed;
  const rows = await query<{ slug: string }>(
    `SELECT slug FROM debates WHERE status IN ('live', 'idle')
     AND (status = 'live' OR starts_at IS NOT NULL)
     ORDER BY (status = 'live') DESC, abs(extract(epoch FROM (coalesce(starts_at, now()) - now()))) ASC
     LIMIT 1`,
  );
  return rows[0]?.slug ?? null;
}
