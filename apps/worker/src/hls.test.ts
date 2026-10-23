import { test } from "node:test";
import assert from "node:assert/strict";
import { hlsIsLive, firstVariantUri, ffmpegHeaders } from "./audio.ts";

const master = "#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=800000\nvariant/low.m3u8\n#EXT-X-STREAM-INF:BANDWIDTH=2000000\nvariant/high.m3u8\n";
const vod = "#EXTM3U\n#EXT-X-TARGETDURATION:6\n#EXTINF:6.0,\na.ts\n#EXTINF:6.0,\nb.ts\n#EXT-X-ENDLIST\n";
const live = "#EXTM3U\n#EXT-X-TARGETDURATION:6\n#EXT-X-MEDIA-SEQUENCE:100\n#EXTINF:6.0,\na.ts\n#EXTINF:6.0,\nb.ts\n";

test("hlsIsLive: media sem ENDLIST é ao vivo", () => {
  assert.equal(hlsIsLive(live), true);
  assert.equal(hlsIsLive(vod), false);
  assert.equal(hlsIsLive(master), false);
  assert.equal(hlsIsLive("<html>"), false);
});

test("firstVariantUri: master devolve a primeira variante; media devolve null", () => {
  assert.equal(firstVariantUri(master), "variant/low.m3u8");
  assert.equal(firstVariantUri("#EXTM3U\r\n#EXT-X-STREAM-INF:BANDWIDTH=1\r\nhttps://x.com/a.m3u8\r\n"), "https://x.com/a.m3u8");
  assert.equal(firstVariantUri(live), null);
});

test("variante relativa resolve contra a URL da master", () => {
  const u = new URL(firstVariantUri(master)!, "https://playback.video.globo.com/v/abc/master.m3u8?x=1");
  assert.equal(u.toString(), "https://playback.video.globo.com/v/abc/variant/low.m3u8");
});

test("ffmpegHeaders: só cabeçalhos relevantes, CRLF", () => {
  assert.equal(ffmpegHeaders({ "User-Agent": "UA", Referer: "https://g/", "Accept-Encoding": "gzip" }), "User-Agent: UA\r\nReferer: https://g/\r\n");
  assert.equal(ffmpegHeaders({ "Accept-Encoding": "gzip" }), null);
  assert.equal(ffmpegHeaders(undefined), null);
});
