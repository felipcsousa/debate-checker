// Bluesky: API pública, sem chave. Posts próprios da conta (reposts ignorados) e seguidores pelo perfil.
// Docs: https://docs.bsky.app/docs/api/app-bsky-feed-get-author-feed
import { normalizePostUrl, type PostMedia, type PostMetrics } from "@debate/shared";
import type { AccountRow, Collector, PollResult, RawPost } from "../types.ts";
import { getJson } from "./fetch.ts";

const API = "https://public.api.bsky.app/xrpc";

type J = Record<string, any>;
const isObj = (v: unknown): v is J => typeof v === "object" && v !== null;

/** Mídia da visão (`embed` do post já hidratado) — imagens, vídeo e mídia dentro de citação. */
function mediaOf(embed: unknown): PostMedia[] {
  if (!isObj(embed)) return [];
  const t = String(embed.$type ?? "");
  if (t.startsWith("app.bsky.embed.images")) {
    return (Array.isArray(embed.images) ? embed.images : [])
      .filter((i: J) => typeof i?.fullsize === "string")
      .map((i: J): PostMedia => ({ type: "image", url: i.fullsize, ...(typeof i.thumb === "string" ? { thumb: i.thumb } : {}) }));
  }
  if (t.startsWith("app.bsky.embed.video") && typeof embed.playlist === "string") {
    return [{ type: "video", url: embed.playlist, ...(typeof embed.thumbnail === "string" ? { thumb: embed.thumbnail } : {}) }];
  }
  if (t.startsWith("app.bsky.embed.recordWithMedia")) return mediaOf(embed.media);
  return [];
}

/** Itens de `getAuthorFeed` → posts da própria conta. Ignora reposts e posts de outro autor. */
export function parseBlueskyFeed(json: unknown, account: Pick<AccountRow, "handle" | "external_id">): RawPost[] {
  const feed = isObj(json) && Array.isArray(json.feed) ? json.feed : [];
  const handle = account.handle.replace(/^@/, "").toLowerCase();
  const out: RawPost[] = [];
  for (const item of feed) {
    if (!isObj(item) || !isObj(item.post)) continue;
    if (String(item.reason?.$type ?? "").endsWith("reasonRepost")) continue;
    const p = item.post;
    const author = isObj(p.author) ? p.author : {};
    const own = (account.external_id && author.did === account.external_id) || String(author.handle ?? "").toLowerCase() === handle || author.did === account.handle;
    if (!own) continue;
    const uri = String(p.uri ?? "");
    const rkey = uri.split("/").pop();
    if (!rkey || !isObj(p.record)) continue;
    const url = normalizePostUrl(`https://bsky.app/profile/${author.handle ?? handle}/post/${rkey}`);
    const metrics: PostMetrics = {
      likes: Number(p.likeCount ?? 0),
      shares: Number(p.repostCount ?? 0) + Number(p.quoteCount ?? 0),
      comments: Number(p.replyCount ?? 0),
    };
    out.push({
      external_id: url,
      url,
      posted_at: toIso(p.record.createdAt) ?? toIso(p.indexedAt),
      text: String(p.record.text ?? ""),
      media: mediaOf(p.embed),
      metrics,
    });
  }
  return out;
}

function toIso(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

export function parseBlueskyProfile(json: unknown): { followers: number | null; did: string | null } {
  if (!isObj(json)) return { followers: null, did: null };
  return { followers: typeof json.followersCount === "number" ? json.followersCount : null, did: typeof json.did === "string" ? json.did : null };
}

export const blueskyCollector: Collector = {
  platform: "bluesky",
  async poll(account): Promise<PollResult> {
    const actor = encodeURIComponent((account.external_id ?? account.handle).replace(/^@/, ""));
    const feed = await getJson(`${API}/app.bsky.feed.getAuthorFeed?actor=${actor}&limit=30`);
    const posts = parseBlueskyFeed(feed, account);
    let profile: ReturnType<typeof parseBlueskyProfile> = { followers: null, did: null };
    try {
      profile = parseBlueskyProfile(await getJson(`${API}/app.bsky.actor.getProfile?actor=${actor}`));
    } catch {
      /* seguidores são um extra; a falta deles não derruba a coleta */
    }
    const newest = posts.map((p) => p.posted_at).filter((x): x is string => !!x).sort().pop() ?? null;
    return { posts, cursor: newest, followers: profile.followers, externalId: profile.did };
  },
};
