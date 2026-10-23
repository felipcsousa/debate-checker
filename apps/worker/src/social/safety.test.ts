import { test } from "node:test";
import assert from "node:assert/strict";
import { assertPublicUrl, isPublicAddress, type LookupFn } from "./ssrf.ts";
import { backfillCutoff, isBeforeCutoff } from "./cutoff.ts";
import { maxHarm } from "./priority.ts";
import { Mutex } from "./mutex.ts";
import { GoneTracker, isGone, isYoutubeGone, urlIsGone } from "./deleted.ts";
import { archiveInBackground, archiveLocation, archiveWithRetry } from "./archive.ts";
import { audioArgs, isPartialFile } from "./ytdlp.ts";
import { ytClientAttempts, withClientFallback } from "../ytClients.ts";

const lookupTo = (...addresses: string[]): LookupFn => async () => addresses.map((address) => ({ address }));

// ---------- SSRF ----------
test("isPublicAddress: recusa loopback, privados, link-local, ULA, CGNAT e 0.0.0.0", () => {
  for (const ip of ["127.0.0.1", "127.9.9.9", "10.0.0.5", "172.16.0.1", "172.31.255.255", "192.168.1.1", "169.254.169.254", "100.64.0.1", "100.127.255.255", "0.0.0.0", "::1", "::", "fe80::1", "fc00::1", "fd12:3456::1", "::ffff:127.0.0.1", "::ffff:10.0.0.1"]) {
    assert.equal(isPublicAddress(ip), false, ip);
  }
  for (const ip of ["8.8.8.8", "1.1.1.1", "172.15.0.1", "172.32.0.1", "100.63.255.255", "100.128.0.1", "93.184.216.34", "2606:4700:4700::1111"]) {
    assert.equal(isPublicAddress(ip), true, ip);
  }
  assert.equal(isPublicAddress("não é ip"), false);
});

test("assertPublicUrl: só http(s) e só hosts que resolvem para endereços públicos", async () => {
  const u = await assertPublicUrl("https://exemplo.com/post/1", lookupTo("93.184.216.34", "2606:4700:4700::1111"));
  assert.equal(u.hostname, "exemplo.com");
  await assertPublicUrl("http://8.8.8.8/x", lookupTo()); // IP literal público não consulta o DNS
  await assert.rejects(assertPublicUrl("ftp://exemplo.com/x", lookupTo("8.8.8.8")), /http/);
  await assert.rejects(assertPublicUrl("file:///etc/passwd", lookupTo("8.8.8.8")), /http/);
  await assert.rejects(assertPublicUrl("não é url", lookupTo("8.8.8.8")), /inválida/);
  await assert.rejects(assertPublicUrl("http://localhost:8080/", lookupTo("127.0.0.1")), /não público/);
  await assert.rejects(assertPublicUrl("http://127.0.0.1/", lookupTo()), /não público/);
  await assert.rejects(assertPublicUrl("http://[::1]/", lookupTo()), /não público/);
  await assert.rejects(assertPublicUrl("http://169.254.169.254/latest/meta-data", lookupTo()), /não público/);
  await assert.rejects(assertPublicUrl("http://interno.exemplo.com/", lookupTo("10.1.2.3")), /não público/);
  // um único endereço privado entre vários públicos já recusa (rebinding por múltiplos registros)
  await assert.rejects(assertPublicUrl("http://misto.exemplo.com/", lookupTo("8.8.8.8", "192.168.0.10")), /não público/);
  await assert.rejects(assertPublicUrl("http://sem-dns.exemplo.com/", lookupTo()), /resolver/);
});

// ---------- corte de 72 h ----------
test("corte de 72 h: vale para qualquer coleta, não só a primeira", () => {
  const now = Date.parse("2026-10-19T12:00:00Z");
  const cutoff = backfillCutoff(72, now);
  assert.equal(cutoff.toISOString(), "2026-10-16T12:00:00.000Z");
  assert.equal(isBeforeCutoff("2026-10-16T11:59:59Z", cutoff), true);
  assert.equal(isBeforeCutoff("2026-10-16T12:00:00Z", cutoff), false);
  assert.equal(isBeforeCutoff(new Date("2026-10-19T00:00:00Z"), cutoff), false);
  assert.equal(isBeforeCutoff(null, cutoff), false); // sem data: entra
  assert.equal(isBeforeCutoff("data inválida", cutoff), false);
});

// ---------- dano ----------
test("maxHarm: baixo < medio < alto; ausente cede ao outro", () => {
  assert.equal(maxHarm("baixo", "medio"), "medio");
  assert.equal(maxHarm("alto", "baixo"), "alto");
  assert.equal(maxHarm("medio", "medio"), "medio");
  assert.equal(maxHarm(null, "baixo"), "baixo");
  assert.equal(maxHarm("alto", null), "alto");
  assert.equal(maxHarm(undefined, null), null);
});

// ---------- mutex ----------
test("Mutex: serializa, preserva a ordem e uma falha não trava a fila", async () => {
  const m = new Mutex();
  const log: string[] = [];
  const job = (name: string, ms: number, fail = false) =>
    m.run(async () => {
      log.push(`${name}:início`);
      await new Promise((r) => setTimeout(r, ms));
      log.push(`${name}:fim`);
      if (fail) throw new Error(name);
    });
  const r = await Promise.allSettled([job("a", 20), job("b", 1, true), job("c", 1)]);
  assert.deepEqual(log, ["a:início", "a:fim", "b:início", "b:fim", "c:início", "c:fim"]);
  assert.deepEqual(r.map((x) => x.status), ["fulfilled", "rejected", "fulfilled"]);
});

// ---------- apagamento ----------
function fakeFetch(plan: Record<string, { status: number; location?: string }>, calls: string[] = []): typeof fetch {
  return (async (url: string) => {
    calls.push(url);
    const r = plan[url] ?? { status: 200 };
    return new Response(null, { status: r.status, headers: r.location ? { location: r.location } : {} });
  }) as unknown as typeof fetch;
}
const pub = lookupTo("93.184.216.34");

test("urlIsGone: só 404 e 410; redirecionamentos manuais, no máximo 3, cada um revalidado", async () => {
  assert.equal(isGone(404) && isGone(410) && !isGone(403), true);
  for (const [s, gone] of [[404, true], [410, true], [200, false], [403, false], [429, false], [500, false]] as const) {
    assert.equal(await urlIsGone("https://x.com/a", { fetchFn: fakeFetch({ "https://x.com/a": { status: s } }), lookup: pub }), gone, String(s));
  }
  const calls: string[] = [];
  const hop = fakeFetch({ "https://x.com/a": { status: 301, location: "/b" }, "https://x.com/b": { status: 302, location: "https://y.com/c" }, "https://y.com/c": { status: 404 } }, calls);
  assert.equal(await urlIsGone("https://x.com/a", { fetchFn: hop, lookup: pub }), true);
  assert.deepEqual(calls, ["https://x.com/a", "https://x.com/b", "https://y.com/c"]);
  // 4 redirecionamentos: lança (não conta como apagado)
  const loop = fakeFetch({ "https://x.com/1": { status: 301, location: "/2" }, "https://x.com/2": { status: 301, location: "/3" }, "https://x.com/3": { status: 301, location: "/4" }, "https://x.com/4": { status: 301, location: "/5" } });
  await assert.rejects(urlIsGone("https://x.com/1", { fetchFn: loop, lookup: pub }), /redirecionamentos/);
});

test("urlIsGone: SSRF — a URL e cada destino de redirecionamento precisam ser públicos", async () => {
  await assert.rejects(urlIsGone("http://169.254.169.254/", { fetchFn: fakeFetch({}), lookup: pub }), /não público/);
  const lookup: LookupFn = async (h) => [{ address: h === "interno.local" ? "10.0.0.7" : "93.184.216.34" }];
  const calls: string[] = [];
  const f = fakeFetch({ "https://x.com/a": { status: 302, location: "http://interno.local/admin" } }, calls);
  await assert.rejects(urlIsGone("https://x.com/a", { fetchFn: f, lookup }), /não público/);
  assert.deepEqual(calls, ["https://x.com/a"]); // o destino interno nunca foi buscado
});

test("urlIsGone: YouTube usa o oEmbed (404 e 401 = removido)", async () => {
  assert.equal(isYoutubeGone(404) && isYoutubeGone(401) && !isYoutubeGone(200), true);
  const video = "https://www.youtube.com/watch?v=abc123";
  const oembed = `https://www.youtube.com/oembed?url=${encodeURIComponent(video)}&format=json`;
  for (const [s, gone] of [[404, true], [401, true], [200, false], [500, false]] as const) {
    const calls: string[] = [];
    assert.equal(await urlIsGone(video, { platform: "youtube", fetchFn: fakeFetch({ [oembed]: { status: s } }, calls), lookup: pub }), gone, String(s));
    assert.deepEqual(calls, [oembed]);
  }
});

test("GoneTracker: só a segunda leitura 'apagado', com 10 min ou mais de intervalo, confirma", () => {
  const t = new GoneTracker(10 * 60_000);
  assert.equal(t.observe(1, true, 0), false); // primeira leitura
  assert.equal(t.observe(1, true, 5 * 60_000), false); // cedo demais
  assert.equal(t.observe(1, true, 10 * 60_000), true);
  assert.equal(t.observe(2, true, 0), false);
  assert.equal(t.observe(2, false, 11 * 60_000), false); // voltou: zera
  assert.equal(t.observe(2, true, 12 * 60_000), false); // conta de novo desde o início
});

// ---------- arquivo ----------
test("archiveLocation: só um snapshot confirmado vale (Content-Location ou URL final)", () => {
  const snap = "https://web.archive.org/web/20261019120000/https://x.com/a/status/1";
  assert.equal(archiveLocation("/web/20261019120000/https://x.com/a/status/1", "https://web.archive.org/save/https://x.com/a/status/1"), snap);
  assert.equal(archiveLocation(null, snap), snap);
  assert.equal(archiveLocation(null, "https://web.archive.org/save/https://x.com/a/status/1"), null);
  assert.equal(archiveLocation("/outra/coisa", "https://web.archive.org/web/https://x.com/a"), null);
  assert.equal(archiveLocation(undefined, undefined), null);
});

test("archiveWithRetry: grava só com confirmação; no máximo duas tentativas", async () => {
  const saved: [number, string][] = [];
  const mk = (results: (string | null | Error)[]) => {
    let i = 0;
    return {
      calls: () => i,
      deps: {
        save: async () => {
          const r = results[i++]!;
          if (r instanceof Error) throw r;
          return r;
        },
        setArchiveUrl: async (id: number, url: string) => void saved.push([id, url]),
        retryDelayMs: 1,
      },
    };
  };
  const ok = mk(["https://web.archive.org/web/20261019000000/https://a"]);
  assert.equal(await archiveWithRetry({ id: 1, url: "https://a" }, undefined, ok.deps), true);
  assert.equal(ok.calls(), 1);
  const retry = mk([new Error("HTTP 429"), "https://web.archive.org/web/20261019000001/https://b"]);
  assert.equal(await archiveWithRetry({ id: 2, url: "https://b" }, undefined, retry.deps), true);
  const never = mk([null, new Error("HTTP 500"), "https://web.archive.org/web/20261019000002/https://c"]);
  assert.equal(await archiveWithRetry({ id: 3, url: "https://c" }, undefined, never.deps), false);
  assert.equal(never.calls(), 2); // nunca uma terceira
  assert.deepEqual(saved.map((s) => s[0]), [1, 2]); // a 3 ficou sem archive_url
  assert.equal(typeof archiveInBackground, "function");
});

// ---------- yt-dlp ----------
test("audioArgs: áudio de baixa taxa, teto proporcional, duração conhecida dentro do limite e sem ao vivo", () => {
  const a = audioArgs("/tmp/d", "audio", [], { maxMin: 180 });
  assert.equal(a[a.indexOf("--max-filesize") + 1], String(180 * 1024 * 1024));
  assert.equal(a[a.indexOf("-f") + 1], "bestaudio[abr<=96]/bestaudio/worst");
  const filter = a[a.indexOf("--match-filter") + 1]!;
  assert.match(filter, /duration<=10800/);
  assert.doesNotMatch(filter, /<=\?/); // duração desconhecida não passa
  assert.match(filter, /!is_live/);
  assert.equal(audioArgs("/tmp/d", "audio", [], { maxMin: 180, maxBytes: 12345 })[audioArgs("/tmp/d", "audio", [], { maxBytes: 12345 }).indexOf("--max-filesize") + 1], "12345");
});

test("audioArgs: cliente alternativo entra antes de a URL (o `--` fica a cargo de quem chama)", () => {
  const a = audioArgs("/tmp/d", "audio", ["--extractor-args", "youtube:player_client=mweb"]);
  assert.equal(a[a.indexOf("--extractor-args") + 1], "youtube:player_client=mweb");
  assert.ok(a.includes("--max-filesize") && !a.includes("--"));
});

test("ytClientAttempts: YouTube tenta web_embedded, tv_embedded e mweb; outras redes uma vez só", () => {
  const prev = process.env.YTDLP_EXTRA_ARGS;
  delete process.env.YTDLP_EXTRA_ARGS;
  try {
    const yt = ytClientAttempts("https://www.youtube.com/watch?v=x").map((x) => x[1] ?? "");
    assert.deepEqual(yt, ["", "youtube:player_client=web_embedded", "youtube:player_client=tv_embedded", "youtube:player_client=mweb"]);
    assert.equal(ytClientAttempts("https://x.com/a/status/1").length, 1);
    process.env.YTDLP_EXTRA_ARGS = "--extractor-args youtube:player_client=ios";
    assert.equal(ytClientAttempts("https://youtu.be/x").length, 1);
  } finally {
    if (prev === undefined) delete process.env.YTDLP_EXTRA_ARGS; else process.env.YTDLP_EXTRA_ARGS = prev;
  }
});

test("withClientFallback: repete só em erro de bot/login e para em erro de outro tipo", async () => {
  const prev = process.env.YTDLP_EXTRA_ARGS;
  delete process.env.YTDLP_EXTRA_ARGS;
  try {
    const seen: string[][] = [];
    const ok = await withClientFallback("https://www.youtube.com/watch?v=x", async (extra) => {
      seen.push(extra);
      if (seen.length < 3) throw new Error("yt-dlp falhou: Sign in to confirm you're not a bot");
      return "ok";
    });
    assert.equal(ok, "ok");
    assert.equal(seen.length, 3);
    let n = 0;
    await assert.rejects(withClientFallback("https://www.youtube.com/watch?v=x", async () => { n++; throw new Error("yt-dlp falhou: Video unavailable"); }), /unavailable/);
    assert.equal(n, 1);
  } finally {
    if (prev === undefined) delete process.env.YTDLP_EXTRA_ARGS; else process.env.YTDLP_EXTRA_ARGS = prev;
  }
});

test("isPartialFile: .part e afins nunca valem como áudio", () => {
  for (const n of ["audio.m4a.part", "audio.webm.ytdl", "audio.part", "audio.f251.webm.part-Frag3", "audio.m4a.temp"]) assert.equal(isPartialFile(n), true, n);
  for (const n of ["audio.m4a", "audio.opus", "audio.mp3"]) assert.equal(isPartialFile(n), false, n);
});
