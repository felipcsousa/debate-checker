// Telegram: HTML público de https://t.me/s/<canal> (mensagens com data-post, texto, data, visualizações).
import { normalizePostUrl, type PostMedia } from "@debate/shared";
import { decodeEntities, htmlToText, parseCount } from "../text.ts";
import type { Collector, PollResult, RawPost } from "../types.ts";
import { getText } from "./fetch.ts";

/** Nome do canal a partir de "@canal", "canal" ou de uma URL t.me. */
export function telegramChannel(handle: string): string {
  return handle.trim().replace(/^https?:\/\/(t|telegram)\.me\/(s\/)?/, "").replace(/^@/, "").split(/[/?#]/)[0]!;
}

export function parseTelegramChannel(html: string, channel: string): { posts: RawPost[]; followers: number | null } {
  const followersRaw = /<span class="counter_value">([^<]+)<\/span>\s*<span class="counter_type">subscribers?<\/span>/i.exec(html)?.[1] ?? /<div class="tgme_header_counter">\s*([\d.,\sKMB]+?)\s*subscribers?/i.exec(html)?.[1];
  const posts: RawPost[] = [];
  for (const block of html.split(/(?=<div class="tgme_widget_message_wrap)/).slice(1)) {
    const post = /data-post="([^"]+)"/.exec(block)?.[1];
    if (!post || post.split("/")[0]!.toLowerCase() !== channel.toLowerCase()) continue;
    if (block.includes("tgme_widget_message_forwarded_from")) continue; // encaminhada: não é fala do canal
    const textHtml = /<div class="tgme_widget_message_text js-message_text"[^>]*>([\s\S]*?)<\/div>/.exec(block)?.[1] ?? "";
    const text = htmlToText(textHtml);
    const media: PostMedia[] = [];
    const photo = /tgme_widget_message_photo_wrap[^>]*background-image:url\('([^']+)'\)/.exec(block)?.[1];
    if (photo) media.push({ type: "image", url: decodeEntities(photo) });
    const video = /<video[^>]*\ssrc="([^"]+)"/.exec(block)?.[1] ?? /<video[^>]*class="tgme_widget_message_video[^"]*"[^>]*src="([^"]+)"/.exec(block)?.[1];
    if (video) {
      const thumb = /tgme_widget_message_video_thumb"[^>]*background-image:url\('([^']+)'\)/.exec(block)?.[1];
      media.push({ type: "video", url: decodeEntities(video), ...(thumb ? { thumb: decodeEntities(thumb) } : {}) });
    }
    const roundVideo = /<video[^>]*class="tgme_widget_message_roundvideo[^"]*"[^>]*src="([^"]+)"/.exec(block)?.[1];
    if (roundVideo && !video) media.push({ type: "video", url: decodeEntities(roundVideo) });
    const voice = /<audio[^>]*src="([^"]+)"/.exec(block)?.[1];
    if (voice) media.push({ type: "audio", url: decodeEntities(voice) });
    if (!text && !media.length) continue; // mensagem de serviço
    const date = /<time[^>]*datetime="([^"]+)"/.exec(block)?.[1];
    const views = parseCount(/<span class="tgme_widget_message_views">([^<]+)<\/span>/.exec(block)?.[1]);
    const url = normalizePostUrl(`https://t.me/${post}`);
    posts.push({
      external_id: url,
      url,
      posted_at: date && !Number.isNaN(new Date(date).getTime()) ? new Date(date).toISOString() : null,
      text,
      media,
      metrics: views !== null ? { views } : {},
    });
  }
  return { posts, followers: parseCount(followersRaw) };
}

export const telegramCollector: Collector = {
  platform: "telegram",
  async poll(account): Promise<PollResult> {
    const channel = telegramChannel(account.handle);
    const { posts, followers } = parseTelegramChannel(await getText(`https://t.me/s/${encodeURIComponent(channel)}`), channel);
    const last = posts.map((p) => Number(p.url.split("/").pop())).filter(Number.isFinite).sort((a, b) => a - b).pop();
    return { posts, cursor: last !== undefined ? String(last) : null, followers };
  },
};
