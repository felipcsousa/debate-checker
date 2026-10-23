import { test } from "node:test";
import assert from "node:assert/strict";
import { hlsIsLive, firstVariantUri, ffmpegHeaders, pipeViaYtdlp, liveFromProbe } from "./audio.ts";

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

test("pipeViaYtdlp: gravado fora do YouTube vai pelo yt-dlp; live fora do YouTube, ffmpeg direto", () => {
  assert.equal(pipeViaYtdlp(false, false), true); // Globo gravado: ffmpeg -re perdia áudio no HLS
  assert.equal(pipeViaYtdlp(false, true), false);
  assert.equal(pipeViaYtdlp(true, false), true);
  assert.equal(pipeViaYtdlp(true, true), true);
});

test("liveFromProbe: sonda que respondeu vale; falha mantém a live já conhecida e, na 1ª resolução, lança", () => {
  assert.equal(liveFromProbe(true, false), true);
  assert.equal(liveFromProbe(false, false), false);
  assert.equal(liveFromProbe(false, true), false); // ENDLIST: a live acabou
  assert.equal(liveFromProbe(null, true), true);
  assert.throws(() => liveFromProbe(null, false), /sonda HLS falhou/);
});
