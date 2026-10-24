import test from "node:test";
import assert from "node:assert/strict";
import { liveTitleFromPage, liveVideoIdFromPage } from "./side-lives";

test("liveVideoIdFromPage: só com canonical de vídeo e isLive", () => {
  const canon = '<link rel="canonical" href="https://www.youtube.com/watch?v=G2WEvs1HNV8">';
  assert.equal(liveVideoIdFromPage(canon + '"isLive":true'), "G2WEvs1HNV8");
  assert.equal(liveVideoIdFromPage(canon), null); // vídeo gravado ou estreia
  assert.equal(liveVideoIdFromPage('<link rel="canonical" href="https://www.youtube.com/channel/UCx">"isLive":true'), null);
  assert.equal(liveVideoIdFromPage(""), null);
});

test("liveTitleFromPage: decodifica entidades", () => {
  assert.equal(liveTitleFromPage('<meta name="title" content="Lula &amp; Flávio: &quot;debate&quot;">'), 'Lula & Flávio: "debate"');
  assert.equal(liveTitleFromPage("<html>"), null);
});
