import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseBlueskyFeed, parseBlueskyProfile } from "./collectors/bluesky.ts";
import { channelIdFromHtml, parseYoutubeFeed, youtubeHandleUrl } from "./collectors/youtube.ts";
import { parseTelegramChannel, telegramChannel } from "./collectors/telegram.ts";
import { apifyCollectors, apifyInput, mapApifyItem } from "./collectors/apify.ts";
import { buildCollectors } from "./collectors/index.ts";
import { isDue } from "./collect.ts";

const fx = (n: string) => readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "fixtures", n), "utf8");

// ---------- Bluesky (fixture: resposta real de public.api.bsky.app, enxugada) ----------
const bsky = { handle: "bsky.app", external_id: "did:plc:z72i7hdynmk6r22z27h6tvur" };

test("bluesky: posts próprios; o repost de outra conta é ignorado", () => {
  const feed = JSON.parse(fx("bluesky-feed.json"));
  assert.equal(feed.feed.length, 5);
  const posts = parseBlueskyFeed(feed, bsky);
  assert.equal(posts.length, 4);
  assert.ok(posts.every((p) => p.url.startsWith("https://bsky.app/profile/bsky.app/post/")));
  assert.ok(posts.every((p) => p.external_id === p.url));
  assert.ok(posts.every((p) => p.posted_at && !Number.isNaN(Date.parse(p.posted_at))));
});

test("bluesky: texto, métricas e mídia (imagem e vídeo HLS)", () => {
  const posts = parseBlueskyFeed(JSON.parse(fx("bluesky-feed.json")), bsky);
  const video = posts.find((p) => p.media.some((m) => m.type === "video"))!;
  assert.match(video.text, /^v1\.135 is live!/);
  assert.match(video.media[0]!.url, /playlist\.m3u8$/);
  assert.ok(video.media[0]!.thumb);
  const img = posts.find((p) => p.media.some((m) => m.type === "image"))!;
  assert.equal(img.text, "saw some cool clouds today");
  assert.match(img.media[0]!.url, /feed_fullsize/);
  assert.equal(typeof img.metrics.likes, "number");
  assert.equal(typeof img.metrics.comments, "number");
});

test("bluesky: a conta é reconhecida pelo handle mesmo sem did, com @ e caixa diferente", () => {
  const feed = JSON.parse(fx("bluesky-feed.json"));
  assert.equal(parseBlueskyFeed(feed, { handle: "@BSKY.app", external_id: null }).length, 4);
  assert.equal(parseBlueskyFeed(feed, { handle: "outra.bsky.social", external_id: null }).length, 0);
  assert.deepEqual(parseBlueskyFeed({}, bsky), []);
  assert.deepEqual(parseBlueskyFeed(null, bsky), []);
});

test("bluesky: perfil devolve seguidores e did", () => {
  assert.deepEqual(parseBlueskyProfile(JSON.parse(fx("bluesky-profile.json"))), { followers: 35312089, did: "did:plc:z72i7hdynmk6r22z27h6tvur" });
  assert.deepEqual(parseBlueskyProfile("x"), { followers: null, did: null });
});

// ---------- YouTube (fixture: RSS real, enxuto) ----------
test("youtube: RSS vira um post por vídeo com URL canônica, título + descrição e visualizações", () => {
  const posts = parseYoutubeFeed(fx("youtube-feed.xml"));
  assert.equal(posts.length, 3);
  const p = posts[0]!;
  assert.equal(p.url, "https://www.youtube.com/watch?v=LJ2v4-FvPcA");
  assert.equal(p.external_id, "https://www.youtube.com/watch?v=LJ2v4-FvPcA");
  assert.equal(p.posted_at, "2026-10-16T21:00:00.000Z");
  assert.match(p.text, /^🧰 Builders building with Gemini Audio\n\nGoogle DeepMind's Paige Bailey/);
  assert.equal(p.metrics.views, 3004);
  assert.equal(p.media[0]!.type, "video");
  assert.match(p.media[0]!.thumb!, /ytimg\.com/);
});

test("youtube: channel_id sai da página do canal; handle vira URL", () => {
  assert.equal(channelIdFromHtml('<link rel="canonical" href="https://www.youtube.com/channel/UC_x5XG1OV2P6uZZ5FSM9Ttw"><x>'), "UC_x5XG1OV2P6uZZ5FSM9Ttw");
  assert.equal(channelIdFromHtml('..."externalId":"UC_x5XG1OV2P6uZZ5FSM9Ttw","vanity"...'), "UC_x5XG1OV2P6uZZ5FSM9Ttw");
  assert.equal(channelIdFromHtml("<html>nada</html>"), null);
  assert.equal(youtubeHandleUrl("lula"), "https://www.youtube.com/@lula");
  assert.equal(youtubeHandleUrl("@lula"), "https://www.youtube.com/@lula");
});

// ---------- Telegram (fixture: t.me/s/telegram real, enxuto) ----------
test("telegram: mensagens com texto, data, visualizações e mídia; seguidores do cabeçalho", () => {
  const { posts, followers } = parseTelegramChannel(fx("telegram-channel.html"), "telegram");
  assert.equal(followers, 9_290_000);
  assert.deepEqual(posts.map((p) => p.url), ["https://t.me/telegram/441", "https://t.me/telegram/445", "https://t.me/telegram/452"]);
  const v = posts[0]!;
  assert.equal(v.posted_at, "2026-05-14T16:08:31.000Z");
  assert.match(v.text, /^Bot-to-Bot Communication\. Bots are now able to respond to other bots, not just users\.\n\nAI enthusiasts/);
  assert.equal(v.metrics.views, 1_580_000);
  assert.equal(v.media[0]!.type, "video");
  assert.match(v.media[0]!.url, /^https:\/\/cdn1\.telesco\.pe\//);
  assert.equal(posts[2]!.media[0]!.type, "image");
  assert.equal(posts[1]!.media.length, 0);
});

test("telegram: ignora mensagem encaminhada, de outro canal e de serviço", () => {
  const wrap = (post: string, inner: string) => `<div class="tgme_widget_message_wrap js-widget_message_wrap"><div class="tgme_widget_message" data-post="${post}">${inner}</div></div>`;
  const text = '<div class="tgme_widget_message_text js-message_text" dir="auto">texto</div><time datetime="2026-01-01T00:00:00+00:00"></time>';
  const html =
    wrap("canal/1", '<div class="tgme_widget_message_forwarded_from">x</div>' + text) +
    wrap("outro/2", text) +
    wrap("canal/3", "<span>sem texto nem mídia</span>") +
    wrap("canal/4", text);
  const { posts } = parseTelegramChannel(html, "canal");
  assert.deepEqual(posts.map((p) => p.url), ["https://t.me/canal/4"]);
});

test("telegram: canal a partir de @, nome ou URL", () => {
  assert.equal(telegramChannel("@canal"), "canal");
  assert.equal(telegramChannel("https://t.me/s/canal?before=5"), "canal");
  assert.equal(telegramChannel("canal"), "canal");
});

// ---------- Apify ----------
test("apify: mapeia campos comuns de actors de X e Instagram", () => {
  const tweet = mapApifyItem("x", { url: "https://x.com/fulano/status/9", text: "O PIB cresceu 3%", createdAt: "2026-10-01T12:00:00.000Z", likeCount: 10, retweetCount: 2, replyCount: 1, viewCount: 500 });
  assert.deepEqual(tweet, {
    external_id: "https://x.com/fulano/status/9",
    url: "https://x.com/fulano/status/9",
    posted_at: "2026-10-01T12:00:00.000Z",
    text: "O PIB cresceu 3%",
    media: [],
    metrics: { likes: 10, views: 500, shares: 2, comments: 1 },
  });
  const ig = mapApifyItem("instagram", { url: "https://www.instagram.com/p/ABC/", caption: "legenda", timestamp: 1_790_000_000, videoUrl: "https://cdn/v.mp4", displayUrl: "https://cdn/i.jpg", likesCount: 5 })!;
  assert.equal(ig.text, "legenda");
  assert.equal(ig.posted_at, new Date(1_790_000_000_000).toISOString());
  assert.deepEqual(ig.media.map((m) => m.type), ["video", "image"]);
});

test("apify: descarta item sem URL, de outra rede ou retweet", () => {
  assert.equal(mapApifyItem("x", { text: "sem url" }), null);
  assert.equal(mapApifyItem("x", { url: "https://www.instagram.com/p/A/", text: "x" }), null);
  assert.equal(mapApifyItem("x", { url: "https://x.com/a/status/1", text: "RT", isRetweet: true }), null);
  assert.equal(mapApifyItem("x", 5), null);
});

test("apify: sem APIFY_TOKEN ou sem APIFY_ACTOR_<PLATAFORMA>, nenhum coletor roda", () => {
  assert.equal(apifyCollectors({} as NodeJS.ProcessEnv).length, 0);
  assert.equal(apifyCollectors({ APIFY_TOKEN: "t" } as NodeJS.ProcessEnv).length, 0);
  const env = { APIFY_TOKEN: "t", APIFY_ACTOR_X: "apidojo/tweet-scraper", APIFY_ACTOR_INSTAGRAM: "apify/instagram-scraper" } as NodeJS.ProcessEnv;
  assert.deepEqual(apifyCollectors(env).map((c) => c.platform), ["x", "instagram"]);
  assert.equal(apifyCollectors({ APIFY_ACTOR_X: "a" } as NodeJS.ProcessEnv).length, 0);
});

test("apify: entrada do actor vem do modelo do ambiente com {{handle}} e {{url}}", () => {
  const acct = { handle: "@fulano", url: null };
  assert.deepEqual(apifyInput("x", acct, '{"twitterHandles":["{{handle}}"],"maxItems":20}'), { twitterHandles: ["fulano"], maxItems: 20 });
  assert.deepEqual(apifyInput("instagram", acct, '{"directUrls":["{{url}}"]}'), { directUrls: ["https://www.instagram.com/fulano/"] });
  assert.ok((apifyInput("x", acct, undefined) as { usernames: string[] }).usernames.includes("fulano"));
});

test("buildCollectors: bluesky, youtube e telegram sempre; Apify só com as variáveis", () => {
  assert.deepEqual([...buildCollectors({} as NodeJS.ProcessEnv).keys()], ["bluesky", "youtube", "telegram"]);
  const m = buildCollectors({ APIFY_TOKEN: "t", APIFY_ACTOR_TIKTOK: "x/y" } as NodeJS.ProcessEnv);
  assert.ok(m.has("tiktok") && !m.has("x"));
});

test("isDue: conta nunca coletada ou com intervalo vencido", () => {
  const now = Date.parse("2026-10-19T12:00:00Z");
  assert.equal(isDue({ last_polled_at: null }, 120_000, now), true);
  assert.equal(isDue({ last_polled_at: new Date(now - 60_000) }, 120_000, now), false);
  assert.equal(isDue({ last_polled_at: new Date(now - 120_000) }, 120_000, now), true);
});
