// YouTube: RSS público do canal (últimos ~15 vídeos). O channel_id é resolvido uma vez a partir do @handle e gravado em external_id.
import { normalizePostUrl, type PostMedia } from "@debate/shared";
import { decodeEntities } from "../text.ts";
import type { AccountRow, Collector, PollResult, RawPost } from "../types.ts";
import { getText } from "./fetch.ts";

const CHANNEL_ID = /^UC[\w-]{22}$/;

const tag = (xml: string, name: string): string | null => {
  const m = new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`).exec(xml);
  return m ? decodeEntities(m[1]!).trim() : null;
};

/** RSS do canal → um post por vídeo (título + descrição como texto). */
export function parseYoutubeFeed(xml: string): RawPost[] {
  const out: RawPost[] = [];
  for (const m of xml.matchAll(/<entry>([\s\S]*?)<\/entry>/g)) {
    const e = m[1]!;
    const id = tag(e, "yt:videoId");
    if (!id) continue;
    const title = tag(e, "title") ?? "";
    const description = tag(e, "media:description") ?? "";
    const views = /<media:statistics\s+views="(\d+)"/.exec(e)?.[1];
    const likes = /<media:starRating\s+count="(\d+)"/.exec(e)?.[1];
    const thumb = /<media:thumbnail\s+url="([^"]+)"/.exec(e)?.[1];
    const url = normalizePostUrl(`https://www.youtube.com/watch?v=${id}`);
    const published = tag(e, "published");
    const media: PostMedia[] = [{ type: "video", url, ...(thumb ? { thumb: decodeEntities(thumb) } : {}) }];
    out.push({
      external_id: url,
      url,
      posted_at: published && !Number.isNaN(new Date(published).getTime()) ? new Date(published).toISOString() : null,
      text: [title, description].filter(Boolean).join("\n\n"),
      media,
      metrics: { ...(views ? { views: Number(views) } : {}), ...(likes ? { likes: Number(likes) } : {}) },
    });
  }
  return out;
}

/** `channel_id` na página do canal (`@handle`). */
export function channelIdFromHtml(html: string): string | null {
  const pats = [/<link rel="canonical" href="https:\/\/www\.youtube\.com\/channel\/(UC[\w-]{22})"/, /<meta itemprop="(?:identifier|channelId)" content="(UC[\w-]{22})"/, /"(?:externalId|channelId)":"(UC[\w-]{22})"/];
  for (const re of pats) {
    const m = re.exec(html);
    if (m) return m[1]!;
  }
  return null;
}

export function youtubeHandleUrl(handle: string): string {
  const h = handle.trim().replace(/^https?:\/\/(www\.)?youtube\.com\//, "");
  return `https://www.youtube.com/${h.startsWith("@") ? h : `@${h}`}`;
}

async function resolveChannelId(account: Pick<AccountRow, "handle" | "external_id">): Promise<string> {
  if (account.external_id && CHANNEL_ID.test(account.external_id)) return account.external_id;
  if (CHANNEL_ID.test(account.handle)) return account.handle;
  const html = await getText(youtubeHandleUrl(account.handle), { headers: { Cookie: "CONSENT=YES+1; SOCS=CAI" } });
  const id = channelIdFromHtml(html);
  if (!id) throw new Error(`não achei o channel_id de ${account.handle} na página do canal; grave-o em external_id`);
  return id;
}

export const youtubeCollector: Collector = {
  platform: "youtube",
  async poll(account): Promise<PollResult> {
    const channelId = await resolveChannelId(account);
    const posts = parseYoutubeFeed(await getText(`https://www.youtube.com/feeds/videos.xml?channel_id=${channelId}`));
    const newest = posts.map((p) => p.posted_at).filter((x): x is string => !!x).sort().pop() ?? null;
    return { posts, cursor: newest, externalId: channelId };
  },
};
