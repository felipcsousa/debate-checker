// Coletor genérico via Apify para as redes sem API aberta (X, Instagram, Facebook, TikTok, Threads).
// Só existe quando APIFY_TOKEN e APIFY_ACTOR_<PLATAFORMA> estão definidos; sem eles, nada roda.
// A entrada do actor é APIFY_INPUT_<PLATAFORMA> (JSON, com {{handle}} e {{url}}) ou uma entrada genérica com os campos comuns.
import { normalizePostUrl, platformFromUrl, type Platform, type PostMedia, type PostMetrics } from "@debate/shared";
import type { AccountRow, Collector, PollResult, RawPost } from "../types.ts";

export const APIFY_PLATFORMS: readonly Platform[] = ["x", "instagram", "facebook", "tiktok", "threads"];
/** Cada coleta paga é uma execução de actor: o intervalo padrão é bem maior que o das APIs abertas. */
export const APIFY_DEFAULT_INTERVAL_MS = 30 * 60_000;

type J = Record<string, any>;

const pick = (o: J, ...keys: string[]): unknown => {
  for (const k of keys) {
    const parts = k.split(".");
    let v: unknown = o;
    for (const p of parts) v = typeof v === "object" && v !== null ? (v as J)[p] : undefined;
    if (v !== undefined && v !== null && v !== "") return v;
  }
  return undefined;
};
const num = (v: unknown): number | undefined => {
  const n = typeof v === "string" ? Number(v) : v;
  return typeof n === "number" && Number.isFinite(n) ? n : undefined;
};

function dateOf(v: unknown): string | null {
  if (v === undefined) return null;
  // timestamp em segundos ou milissegundos
  const n = num(v);
  const d = n !== undefined && !(typeof v === "string" && /[-:T]/.test(v)) ? new Date(n < 1e11 ? n * 1000 : n) : new Date(String(v));
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

/** Item do dataset do actor → post (campos comuns de vários actors); null se não houver URL. */
export function mapApifyItem(platform: Platform, item: unknown): RawPost | null {
  if (typeof item !== "object" || item === null) return null;
  const o = item as J;
  const rawUrl = pick(o, "url", "postUrl", "permalink", "webVideoUrl", "link", "twitterUrl");
  if (typeof rawUrl !== "string" || !/^https?:\/\//.test(rawUrl)) return null;
  if (platformFromUrl(rawUrl) !== platform) return null; // item de outra rede ou de um perfil de terceiros
  const url = normalizePostUrl(rawUrl);
  const text = String(pick(o, "text", "full_text", "caption", "description", "message", "content", "title") ?? "").trim();
  const media: PostMedia[] = [];
  const video = pick(o, "videoUrl", "video_url", "videoUrlNoWaterMark", "mediaUrls.0", "media.0.url");
  if (typeof video === "string") media.push({ type: "video", url: video });
  const image = pick(o, "displayUrl", "imageUrl", "thumbnailUrl", "cover");
  if (typeof image === "string") media.push({ type: "image", url: image });
  const metrics: PostMetrics = {};
  const likes = num(pick(o, "likeCount", "likesCount", "likes", "favorite_count", "diggCount", "reactionsCount"));
  const views = num(pick(o, "viewCount", "videoViewCount", "playCount", "views", "videoPlayCount"));
  const shares = num(pick(o, "retweetCount", "shareCount", "sharesCount", "shares", "repostCount", "retweet_count"));
  const comments = num(pick(o, "replyCount", "commentsCount", "commentCount", "comments", "reply_count"));
  if (likes !== undefined) metrics.likes = likes;
  if (views !== undefined) metrics.views = views;
  if (shares !== undefined) metrics.shares = shares;
  if (comments !== undefined) metrics.comments = comments;
  // retweet/compartilhamento de terceiro não é fala do candidato
  if (pick(o, "isRetweet", "isReshare") === true) return null;
  return {
    external_id: url,
    url,
    posted_at: dateOf(pick(o, "createdAt", "created_at", "timestamp", "takenAtTimestamp", "date", "postedAt", "time", "createTimeISO", "createTime")),
    text,
    media,
    metrics,
  };
}

export function profileUrl(platform: Platform, account: Pick<AccountRow, "handle" | "url">): string {
  if (account.url) return account.url;
  const h = account.handle.replace(/^@/, "");
  switch (platform) {
    case "x": return `https://x.com/${h}`;
    case "instagram": return `https://www.instagram.com/${h}/`;
    case "facebook": return `https://www.facebook.com/${h}`;
    case "tiktok": return `https://www.tiktok.com/@${h}`;
    case "threads": return `https://www.threads.net/@${h}`;
    default: return h;
  }
}

/** Entrada do actor: o modelo do ambiente (com {{handle}}/{{url}}) ou os campos comuns de scrapers de perfil. */
export function apifyInput(platform: Platform, account: Pick<AccountRow, "handle" | "url">, template: string | undefined): unknown {
  const handle = account.handle.replace(/^@/, "");
  const url = profileUrl(platform, account);
  if (template) {
    const filled = template.replace(/\{\{handle\}\}/g, JSON.stringify(handle).slice(1, -1)).replace(/\{\{url\}\}/g, JSON.stringify(url).slice(1, -1));
    return JSON.parse(filled);
  }
  return { startUrls: [{ url }], directUrls: [url], usernames: [handle], profiles: [handle], twitterHandles: [handle], resultsLimit: 30, maxItems: 30, resultsPerPage: 30 };
}

export function apifyCollectors(env: NodeJS.ProcessEnv = process.env): Collector[] {
  const token = env.APIFY_TOKEN;
  if (!token) return [];
  const out: Collector[] = [];
  for (const platform of APIFY_PLATFORMS) {
    const key = platform.toUpperCase();
    const actor = env[`APIFY_ACTOR_${key}`];
    if (!actor) continue;
    const template = env[`APIFY_INPUT_${key}`];
    out.push({
      platform,
      minIntervalMs: Number(env.SOCIAL_APIFY_POLL_MS) || APIFY_DEFAULT_INTERVAL_MS,
      async poll(account): Promise<PollResult> {
        const res = await fetch(`https://api.apify.com/v2/acts/${actor.replace("/", "~")}/run-sync-get-dataset-items?timeout=120&clean=true`, {
          method: "POST",
          headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
          body: JSON.stringify(apifyInput(platform, account, template)),
          signal: AbortSignal.timeout(150_000),
        });
        const body = await res.text();
        if (!res.ok) throw new Error(`Apify HTTP ${res.status}: ${body.slice(0, 200)}`);
        const items: unknown = JSON.parse(body);
        const posts = (Array.isArray(items) ? items : []).map((i) => mapApifyItem(platform, i)).filter((p): p is RawPost => p !== null);
        const newest = posts.map((p) => p.posted_at).filter((x): x is string => !!x).sort().pop() ?? null;
        return { posts, cursor: newest };
      },
    });
  }
  return out;
}
