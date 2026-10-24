import test from "node:test";
import assert from "node:assert/strict";
import { liveVideoIdFromPage } from "./side-lives";

test("liveVideoIdFromPage: só com canonical de vídeo e isLive", () => {
  const canon = '<link rel="canonical" href="https://www.youtube.com/watch?v=G2WEvs1HNV8">';
  assert.equal(liveVideoIdFromPage(canon + '"isLive":true'), "G2WEvs1HNV8");
  assert.equal(liveVideoIdFromPage(canon), null); // vídeo gravado ou estreia
  assert.equal(liveVideoIdFromPage('<link rel="canonical" href="https://www.youtube.com/channel/UCx">"isLive":true'), null);
  assert.equal(liveVideoIdFromPage(""), null);
});
