import test from "node:test";
import assert from "node:assert/strict";
import { isPublicHost, parsePostUrl } from "./social-url";

// Tabela compartilhada com o worker (apps/worker/src/social/url.test.ts): a mesma URL gera sempre o mesmo trio.
const TABLE: [string, string, string][] = [
  ["https://bsky.app/profile/Lula.bsky.social/post/3kabc", "bluesky", "https://bsky.app/profile/lula.bsky.social/post/3kabc"],
  ["https://www.youtube.com/watch?v=LfaMVlDaQ24&feature=share", "youtube", "https://www.youtube.com/watch?v=LfaMVlDaQ24"],
  ["https://youtu.be/LfaMVlDaQ24?t=5", "youtube", "https://www.youtube.com/watch?v=LfaMVlDaQ24"],
  ["https://m.youtube.com/shorts/LfaMVlDaQ24", "youtube", "https://www.youtube.com/watch?v=LfaMVlDaQ24"],
  ["https://twitter.com/fulano/status/1789?s=20", "x", "https://x.com/fulano/status/1789"],
  ["https://mobile.twitter.com/fulano/status/1789", "x", "https://x.com/fulano/status/1789"],
  ["https://www.instagram.com/reel/CxYz123/?igshid=1", "instagram", "https://instagram.com/reel/CxYz123"],
  ["https://t.me/Canal/123", "telegram", "https://t.me/canal/123"],
  ["https://t.me/s/canal/123?embed=1", "telegram", "https://t.me/canal/123"],
  ["https://web.telegram.me/canal/123", "telegram", "https://t.me/canal/123"],
];

test("reconhece as plataformas; external_id e url são a URL canônica", () => {
  for (const [input, platform, canon] of TABLE) {
    assert.deepEqual(parsePostUrl(input), { platform, external_id: canon, url: canon }, input);
  }
});

test("site genérico: limpa rastreio e gera id estável", () => {
  const a = parsePostUrl("https://exemplo.com.br/noticia?utm_source=x&id=9#topo");
  const b = parsePostUrl("https://exemplo.com.br/noticia?id=9&fbclid=zzz");
  assert.ok(!("error" in a) && !("error" in b));
  assert.equal(a.platform, "site");
  assert.equal(a.url, "https://exemplo.com.br/noticia?id=9");
  assert.equal(a.external_id, b.external_id);
});

test("recusa esquemas estranhos, IP, localhost e links incompletos", () => {
  for (const bad of ["javascript:alert(1)", "ftp://a.com/x", "http://127.0.0.1/x", "http://localhost:3000/x", "https://intranet/x", "https://u:p@a.com/x", "não é url"]) {
    assert.ok("error" in parsePostUrl(bad), bad);
  }
  assert.ok("error" in parsePostUrl("https://x.com/fulano"));
  assert.ok("error" in parsePostUrl("https://www.youtube.com/@canal"));
  assert.equal(isPublicHost("exemplo.com"), true);
  assert.equal(isPublicHost("meu.servidor.internal"), false);
});

test("ponto final no host não escapa da checagem de host interno", () => {
  for (const u of ["http://localhost./x", "https://metadata.google.internal./latest", "http://intranet.local./a"]) {
    assert.ok("error" in parsePostUrl(u), u);
  }
  assert.equal(isPublicHost("localhost."), false);
});
