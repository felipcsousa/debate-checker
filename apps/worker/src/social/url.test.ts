import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { canonicalizePostUrl, normalizePostUrl, platformFromUrl } from "@debate/shared";
import { parseBlueskyFeed } from "./collectors/bluesky.ts";
import { parseYoutubeFeed } from "./collectors/youtube.ts";
import { parseTelegramChannel } from "./collectors/telegram.ts";
import { mapApifyItem } from "./collectors/apify.ts";

const fx = (n: string) => readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "fixtures", n), "utf8");

// [entrada, plataforma, forma canônica]. A mesma tabela vale no web (apps/web/src/lib/social-url.test.ts).
const TABLE: [string, string, string][] = [
  ["https://x.com/fulano/status/123", "x", "https://x.com/fulano/status/123"],
  ["https://twitter.com/fulano/status/123?s=20&t=abc", "x", "https://x.com/fulano/status/123"],
  ["https://mobile.twitter.com/fulano/status/123/", "x", "https://x.com/fulano/status/123"],
  ["https://www.instagram.com/p/ABC/?igsh=zzz", "instagram", "https://instagram.com/p/ABC"],
  ["https://instagr.am/p/ABC/", "instagram", "https://instagram.com/p/ABC"],
  ["https://www.facebook.com/watch/?v=123&ref=sharing&mibextid=x", "facebook", "https://facebook.com/watch?v=123"],
  ["https://fb.com/permalink.php?story_fbid=9&id=8&__cft__=zz", "facebook", "https://facebook.com/permalink.php?id=8&story_fbid=9"],
  ["https://fb.me/abc", "facebook", "https://fb.me/abc"],
  ["https://fb.watch/abc/", "facebook", "https://fb.watch/abc"],
  ["https://www.tiktok.com/@f/video/9?_t=8&_r=1", "tiktok", "https://tiktok.com/@f/video/9"],
  ["https://vm.tiktok.com/ZM123/", "tiktok", "https://vm.tiktok.com/ZM123"],
  ["https://www.threads.net/@fulano/post/abc", "threads", "https://threads.com/@fulano/post/abc"],
  ["https://www.threads.com/@fulano/post/abc?xmt=1", "threads", "https://threads.com/@fulano/post/abc"],
  ["https://youtu.be/dQw4w9WgXcQ?si=abc", "youtube", "https://www.youtube.com/watch?v=dQw4w9WgXcQ"],
  ["https://www.youtube.com/watch?v=dQw4w9WgXcQ&feature=share&t=10", "youtube", "https://www.youtube.com/watch?v=dQw4w9WgXcQ"],
  ["https://m.youtube.com/watch?v=dQw4w9WgXcQ", "youtube", "https://www.youtube.com/watch?v=dQw4w9WgXcQ"],
  ["https://www.youtube.com/shorts/dQw4w9WgXcQ", "youtube", "https://www.youtube.com/watch?v=dQw4w9WgXcQ"],
  ["https://m.youtube.com/live/dQw4w9WgXcQ?feature=share", "youtube", "https://www.youtube.com/watch?v=dQw4w9WgXcQ"],
  ["https://t.me/canal/12", "telegram", "https://t.me/canal/12"],
  ["https://t.me/s/Canal/12?embed=1", "telegram", "https://t.me/canal/12"],
  ["https://telegram.me/canal/12", "telegram", "https://t.me/canal/12"],
  ["https://web.telegram.me/canal/12", "telegram", "https://t.me/canal/12"],
  ["https://bsky.app/profile/A.bsky.social/post/3k?ref_src=x", "bluesky", "https://bsky.app/profile/a.bsky.social/post/3k"],
  ["http://www.Example.com/Materia/?utm_source=x&fbclid=1&id=7#topo", "site", "https://example.com/Materia?id=7"],
  ["https://example.com/a?b=2&a=1", "site", "https://example.com/a?a=1&b=2"],
];

test("tabela de URLs: plataforma e forma canônica (external_id = url)", () => {
  for (const [input, platform, canon] of TABLE) {
    assert.equal(platformFromUrl(input), platform, input);
    assert.equal(normalizePostUrl(input), canon, input);
    assert.deepEqual(canonicalizePostUrl(input), { platform, external_id: canon, url: canon }, input);
    assert.equal(normalizePostUrl(canon), canon, `idempotente: ${canon}`);
  }
});

test("entrada que não é URL http(s)", () => {
  assert.equal(platformFromUrl("não é url"), null);
  assert.equal(platformFromUrl("ftp://x.com/a"), null);
  assert.equal(canonicalizePostUrl("não é url"), null);
  assert.equal(normalizePostUrl("  texto solto "), "texto solto");
});

// O que cada coletor grava tem de ser igual ao que a normalização produz a partir da URL pública do mesmo post.
test("coletores × normalização: external_id e url batem com a URL pública", () => {
  const bsky = parseBlueskyFeed(JSON.parse(fx("bluesky-feed.json")), { handle: "bsky.app", external_id: null });
  const yt = parseYoutubeFeed(fx("youtube-feed.xml"));
  const tg = parseTelegramChannel(fx("telegram-channel.html"), "telegram").posts;
  assert.ok(bsky.length && yt.length && tg.length);
  const check = (platform: string, p: { external_id: string; url: string }, publicUrl: string) => {
    const c = canonicalizePostUrl(publicUrl)!;
    assert.equal(c.platform, platform, publicUrl);
    assert.equal(p.external_id, c.external_id, publicUrl);
    assert.equal(p.url, c.url, publicUrl);
  };
  for (const p of bsky) {
    const [, handle, rkey] = /bsky\.app\/profile\/([^/]+)\/post\/([^/]+)$/.exec(p.url)!;
    check("bluesky", p, `https://bsky.app/profile/${handle}/post/${rkey}?utm_source=x`);
  }
  for (const p of yt) {
    const id = new URL(p.url).searchParams.get("v")!;
    for (const v of [`https://youtu.be/${id}?si=a`, `https://m.youtube.com/watch?v=${id}&feature=share`, `https://www.youtube.com/shorts/${id}`]) check("youtube", p, v);
  }
  for (const p of tg) {
    const [chan, n] = new URL(p.url).pathname.split("/").filter(Boolean);
    for (const v of [`https://t.me/${chan}/${n}`, `https://t.me/s/${chan}/${n}?embed=1`, `https://telegram.me/${chan!.toUpperCase()}/${n}`]) check("telegram", p, v);
  }
  const x = mapApifyItem("x", { url: "https://twitter.com/fulano/status/1789?s=20", text: "oi" })!;
  check("x", x, "https://x.com/fulano/status/1789");
});
