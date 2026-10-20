// Vídeos longos: decisão de duração/ao vivo, teto de tamanho, prazo da transcrição, blocos de extração, dedupe e corte.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  ABS_MAX_AUDIO_BYTES,
  DEFAULT_MAX_VIDEO_MIN,
  decideAudio,
  downloadTimeoutMs,
  maxAudioBytes,
  maxVideoMin,
  captionsArgs,
  parseYtDlpInfo,
  pickCaptionFile,
  preferCaptions,
  vttToText,
  wordCount,
  ytdlpAudio,
  ytdlpCaptions,
  type YtInfo,
} from "./ytdlp.ts";
import { pollIntervalMs, transcribeFile, transcriptionWaitMs, uploadTimeoutMs } from "./assemblyai.ts";
import { MAX_TOTAL_CLAIMS, CHUNK_OVERLAP_WORDS, CHUNK_WORDS, claimPriority, extractPostClaims, mergeChunkClaims, splitIntoChunks } from "./extract.ts";
import { LIVE_MAX_WAIT_MS, LIVE_RETRY_MS, liveWaitingIds, nextLiveWait } from "./process.ts";
import { archiveTodayEnabled, archiveWithRetry } from "./archive.ts";
import type { ExtractedClaim } from "./types.ts";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

const MIN = 60_000;
const info = (o: Partial<YtInfo>): Pick<YtInfo, "durationS" | "liveStatus" | "isLive"> => ({ durationS: null, liveStatus: null, isLive: false, ...o });

// ---------- duração, tamanho e ao vivo ----------
test("maxVideoMin: SOCIAL_MAX_VIDEO_MIN com padrão 180; valor inválido volta ao padrão", () => {
  assert.equal(DEFAULT_MAX_VIDEO_MIN, 180);
  assert.equal(maxVideoMin({} as NodeJS.ProcessEnv), 180);
  assert.equal(maxVideoMin({ SOCIAL_MAX_VIDEO_MIN: "90" } as NodeJS.ProcessEnv), 90);
  for (const bad of ["0", "-5", "abc", ""]) assert.equal(maxVideoMin({ SOCIAL_MAX_VIDEO_MIN: bad } as NodeJS.ProcessEnv), 180, bad);
});

test("maxAudioBytes: ~1 MB por minuto, piso de 10 MB e teto absoluto de 400 MB", () => {
  const MB = 1024 * 1024;
  assert.equal(maxAudioBytes(180), 180 * MB);
  assert.equal(maxAudioBytes(60.2), 61 * MB);
  assert.equal(maxAudioBytes(2), 10 * MB);
  assert.equal(maxAudioBytes(900), 400 * MB);
  assert.equal(ABS_MAX_AUDIO_BYTES, 400 * MB);
});

test("decideAudio: baixa até o limite; acima, desconhecida ou ao vivo não", () => {
  const ok = decideAudio(info({ durationS: 3 * 3600 }), 180);
  assert.deepEqual(ok, { action: "download", durationS: 10800, maxBytes: maxAudioBytes(180) });
  assert.deepEqual(decideAudio(info({ durationS: 3 * 3600 + 1 }), 180), { action: "skip", reason: "too_long" });
  assert.deepEqual(decideAudio(info({ durationS: 3600 }), 30), { action: "skip", reason: "too_long" }); // limite configurável
  assert.deepEqual(decideAudio(info({ durationS: null }), 180), { action: "skip", reason: "unknown_duration" });
  assert.deepEqual(decideAudio(info({ durationS: 0 }), 180), { action: "skip", reason: "unknown_duration" });
  assert.equal(decideAudio(info({ durationS: 600, liveStatus: "was_live" }), 180).action, "download"); // gravação de uma live
});

test("decideAudio: live em andamento, por começar ou processando espera (mesmo com duração)", () => {
  assert.deepEqual(decideAudio(info({ isLive: true }), 180), { action: "wait_live", liveStatus: "is_live" });
  assert.deepEqual(decideAudio(info({ durationS: 100, liveStatus: "is_live" }), 180), { action: "wait_live", liveStatus: "is_live" });
  assert.equal(decideAudio(info({ liveStatus: "is_upcoming" }), 180).action, "wait_live");
  assert.equal(decideAudio(info({ durationS: 7200, liveStatus: "post_live" }), 180).action, "wait_live");
});

test("parseYtDlpInfo: live_status e duração dos metadados", () => {
  const i = parseYtDlpInfo({ title: "t", extractor_key: "Youtube", duration: 5400, live_status: "was_live", formats: [{ vcodec: "avc1" }] });
  assert.equal(i.durationS, 5400);
  assert.equal(i.liveStatus, "was_live");
  assert.equal(i.isLive, false);
  assert.equal(parseYtDlpInfo({ live_status: "is_live" }).isLive, true);
});

test("ytdlpAudio: live e vídeo longo param antes de baixar; falha de metadados no YouTube não cai no download", async () => {
  const fake = (i: Partial<YtInfo>) => (async () => ({ text: "", postedAt: null, metrics: {}, hasVideo: true, durationS: null, isLive: false, liveStatus: null, thumbnail: null, ...i })) as never;
  const lookup = (async () => [{ address: "93.184.216.34", family: 4 }]) as never;
  const dir = path.join(os.tmpdir(), "nao-usado-" + process.pid);
  const url = "https://www.youtube.com/watch?v=abc";
  assert.deepEqual(await ytdlpAudio(url, dir, "audio", { info: fake({ isLive: true, liveStatus: "is_live" }), lookup }), { kind: "live", liveStatus: "is_live" });
  assert.deepEqual(await ytdlpAudio(url, dir, "audio", { info: fake({ durationS: 4 * 3600 }), lookup }), { kind: "skip", reason: "too_long" });
  assert.deepEqual(await ytdlpAudio(url, dir, "audio", { info: fake({ durationS: 7200 }), maxMin: 60, lookup }), { kind: "skip", reason: "too_long" });
  const upcoming = (async () => { throw new Error("yt-dlp falhou: [youtube] IwPyBQtVsaA: This live event will begin in 63 minutes."); }) as unknown as typeof import("./ytdlp.ts").ytdlpInfo;
  assert.deepEqual(await ytdlpAudio(url, dir, "audio", { info: upcoming, lookup }), { kind: "live", liveStatus: "is_upcoming" });
  assert.deepEqual(await ytdlpAudio(url, dir, "audio", { info: fake({}), lookup }), { kind: "skip", reason: "unknown_duration" });
  await assert.rejects(ytdlpAudio(url, dir, "audio", { info: (async () => { throw new Error("metadados"); }) as never, lookup }), /metadados/);
});

test("downloadTimeoutMs: 10 min no mínimo, cresce com a duração", () => {
  assert.equal(downloadTimeoutMs(null), 10 * MIN);
  assert.equal(downloadTimeoutMs(600), 10 * MIN);
  assert.equal(downloadTimeoutMs(3 * 3600), 32 * MIN);
});

// ---------- espera por transmissão ao vivo ----------
test("nextLiveWait: espera sem contar tentativa e desiste depois de 12 h", () => {
  const first = nextLiveWait(undefined, 1000);
  assert.deepEqual(first, { give_up: false, wait: { since: 1000, nextAt: 1000 + LIVE_RETRY_MS } });
  const again = nextLiveWait((first as { wait: { since: number; nextAt: number } }).wait, 1000 + LIVE_RETRY_MS);
  assert.deepEqual(again, { give_up: false, wait: { since: 1000, nextAt: 1000 + 2 * LIVE_RETRY_MS } });
  assert.deepEqual(nextLiveWait({ since: 1000, nextAt: 0 }, 1000 + LIVE_MAX_WAIT_MS), { give_up: true });
});

test("liveWaitingIds: só quem ainda não venceu a espera sai da fila", () => {
  const waits = new Map([[1, { since: 0, nextAt: 500 }], [2, { since: 0, nextAt: 100 }]]);
  assert.deepEqual(liveWaitingIds(200, waits), [1]);
  assert.deepEqual(liveWaitingIds(600, waits), []);
});

// ---------- AssemblyAI ----------
test("transcriptionWaitMs: 0,5 × duração + 10 min; sem duração, 15 min", () => {
  assert.equal(transcriptionWaitMs(3 * 3600), 100 * MIN);
  assert.equal(transcriptionWaitMs(1200), 20 * MIN);
  assert.equal(transcriptionWaitMs(null), 15 * MIN);
  assert.equal(transcriptionWaitMs(0), 15 * MIN);
  assert.equal(pollIntervalMs(600), 3000);
  assert.equal(pollIntervalMs(3 * 3600), 10_000);
  assert.equal(uploadTimeoutMs(1000), 5 * MIN);
  assert.ok(uploadTimeoutMs(180 * 1024 * 1024) > 5 * MIN);
});

test("transcribeFile: prazo proporcional à duração, e falha de consulta isolada não perde a transcrição", async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "social-long-"));
  const file = path.join(dir, "a.m4a");
  writeFileSync(file, "x");
  let polls = 0;
  const mk = (poll: () => Response | Error) => (async (url: string) => {
    const json = (o: unknown) => new Response(JSON.stringify(o), { status: 200 });
    if (url.endsWith("/v2/upload")) return json({ upload_url: "u" });
    if (url.endsWith("/v2/transcript")) return json({ id: "t" });
    polls++;
    const r = poll();
    if (r instanceof Error) throw r;
    return r;
  }) as unknown as typeof fetch;
  const ok = mk(() => (polls === 1 ? new Error("rede") : new Response(JSON.stringify(polls < 4 ? { status: "processing" } : { status: "completed", text: "pronto" }), { status: 200 })));
  assert.equal(await transcribeFile(file, "k", { fetchFn: ok, pollMs: 1, durationS: 3 * 3600 }), "pronto");
  polls = 0;
  const down = mk(() => new Response("", { status: 503 }));
  await assert.rejects(transcribeFile(file, "k", { fetchFn: down, pollMs: 1 }), /HTTP 503/);
  assert.equal(polls, 4); // desiste só depois de 4 falhas seguidas
  polls = 0;
  const slow = mk(() => new Response(JSON.stringify({ status: "processing" }), { status: 200 }));
  await assert.rejects(transcribeFile(file, "k", { fetchFn: slow, pollMs: 1, maxWaitMs: 20 }), /demorou demais/);
});

// ---------- extração por blocos ----------
const words = (n: number, from = 0) => Array.from({ length: n }, (_, i) => `p${from + i}`).join(" ");

test("splitIntoChunks: texto curto num bloco só; longo em blocos de ~1.500 palavras com 100 de sobreposição", () => {
  assert.deepEqual(splitIntoChunks("   "), []);
  assert.equal(splitIntoChunks(words(1500)).length, 1);
  assert.equal(splitIntoChunks(words(1799)).length, 1); // resto pequeno não vira bloco
  const text = words(4000);
  const chunks = splitIntoChunks(text);
  assert.equal(CHUNK_WORDS, 1500);
  assert.equal(CHUNK_OVERLAP_WORDS, 100);
  assert.equal(chunks.length, 3);
  const w = chunks.map((c) => c.split(" "));
  assert.equal(w[0]!.length, 1500);
  assert.equal(w[1]![0], "p1400"); // começa 100 palavras antes do fim do anterior
  assert.deepEqual(w[0]!.slice(-100), w[1]!.slice(0, 100));
  assert.equal(w[2]![0], "p2800");
  assert.equal(w[2]!.at(-1), "p3999"); // nada se perde no fim
  for (const c of chunks) assert.ok(text.includes(c)); // fatias literais do original
});

test("splitIntoChunks: preserva quebras e espaços do original dentro do bloco", () => {
  const t = "um  dois\ntrês " + words(2000);
  const [first] = splitIntoChunks(t);
  assert.ok(first!.startsWith("um  dois\ntrês p0"));
});

const claim = (c: string, cw: number, harm: ExtractedClaim["harm"] = "medio", quote = c): ExtractedClaim => ({ quote, claim: c, topic: null, checkworthiness: cw, harm });

test("mergeChunkClaims: dedupe entre blocos por citação igual ou Jaccard, ficando a de maior prioridade", () => {
  const a = claim("O governo gerou 2,5 milhões de empregos em 2024", 6, "baixo", "gerou 2,5 milhões");
  const b = claim("O governo gerou 2,5 milhões de empregos formais em 2024", 8, "alto", "gerou 2,5 milhões de empregos"); // parecida
  const c = claim("A inflação ficou em 4,2% em 2023", 5, "medio");
  const d = claim("Outra frase totalmente diferente sobre saneamento", 4, "baixo", "GEROU 2,5 MILHÕES DE EMPREGOS"); // mesma citação que a de b (caixa)
  const out = mergeChunkClaims([[a, c], [b, d]]);
  assert.equal(out.length, 2);
  assert.ok(out.includes(b) && !out.includes(a) && !out.includes(d) && out.includes(c));
  assert.ok(claimPriority(out[0]!) >= claimPriority(out[1]!));
  // fatos diferentes com números diferentes não se fundem
  assert.equal(mergeChunkClaims([[claim("O PIB cresceu 2,9% em 2023", 5)], [claim("O PIB cresceu 3,4% em 2024", 5)]]).length, 2);
});

test("mergeChunkClaims: corta em 15, ficando as de maior checabilidade e dano", () => {
  const uniq = (i: number) => [0, 1, 2, 3].map((k) => String.fromCharCode(97 + (i % 26)) + String.fromCharCode(97 + Math.floor(i / 26)) + String.fromCharCode(97 + k) + "xyzxyz").join(" ");
  const many = Array.from({ length: 30 }, (_, i) => claim(uniq(i), i % 10, i % 3 === 0 ? "alto" : "baixo"));
  const out = mergeChunkClaims([many.slice(0, 15), many.slice(15)]);
  assert.equal(MAX_TOTAL_CLAIMS, 15);
  assert.equal(out.length, 15);
  const cut = Math.min(...out.map(claimPriority));
  const dropped = many.filter((m) => !out.includes(m));
  assert.ok(dropped.every((m) => claimPriority(m) <= cut));
  // dano desempata checabilidade: alto passa à frente de baixo com a mesma nota
  const two = mergeChunkClaims([[claim("alfa beta gama delta", 7, "baixo"), claim("épsilon zeta eta theta", 7, "alto")]], 1);
  assert.equal(two[0]!.harm, "alto");
});

test("extractPostClaims: transcrição longa roda por bloco (concorrência 2), quote literal do bloco e dedupe", async () => {
  const transcript = words(4000);
  let active = 0;
  let peak = 0;
  const seen: string[] = [];
  const deps = {
    chatJson: (async (_schema: unknown, req: { messages: { content: string }[] }) => {
      active++;
      peak = Math.max(peak, active);
      await new Promise((r) => setTimeout(r, 5));
      active--;
      const content = req.messages.at(-1)!.content;
      const m = content.match(/p(\d+) p\d+ p\d+/); // primeiras palavras do bloco
      seen.push(m![0]);
      const quote = m![0];
      return { data: { claims: [{ quote, claim: `Afirmação sobre ${quote} com dado ${m![1]}`, topic: "x", checkworthiness: 7, harm: "medio" }, { quote: "citação inventada que não existe", claim: "Algo que o modelo inventou do nada", checkworthiness: 9, harm: "alto" }] } };
    }) as never,
  };
  process.env.MODEL_FAST ??= "m";
  const out = await extractPostClaims({ who: "X", platform: "youtube", postedAt: null, text: "", transcript }, deps);
  assert.equal(seen.length, 3);
  assert.equal(peak, 2);
  assert.equal(out.length, 3); // as citações inventadas caíram
  for (const c of out) assert.ok(transcript.includes(c.quote));
});

test("extractPostClaims: transcrição curta é uma chamada só", async () => {
  let calls = 0;
  const deps = { chatJson: (async () => { calls++; return { data: { claims: [] } }; }) as never };
  process.env.MODEL_FAST ??= "m";
  assert.deepEqual(await extractPostClaims({ who: "X", platform: "x", postedAt: null, text: "texto", transcript: null }, deps), []);
  assert.equal(calls, 1);
});

// ---------- arquivo ----------
test("archiveTodayEnabled: ligado por padrão; SOCIAL_ARCHIVE_TODAY=0 desliga", () => {
  assert.equal(archiveTodayEnabled({} as NodeJS.ProcessEnv), true);
  assert.equal(archiveTodayEnabled({ SOCIAL_ARCHIVE_TODAY: "1" } as NodeJS.ProcessEnv), true);
  assert.equal(archiveTodayEnabled({ SOCIAL_ARCHIVE_TODAY: "0" } as NodeJS.ProcessEnv), false);
});

test("archiveWithRetry: cai para o archive.today quando o web.archive.org falha; só grava com snapshot real", async () => {
  const saved: [number, string][] = [];
  const base = { setArchiveUrl: async (id: number, u: string) => void saved.push([id, u]), retryDelayMs: 1 };
  const ok = await archiveWithRetry({ id: 1, url: "https://a" }, undefined, { ...base, save: async () => { throw new Error("HTTP 429"); }, saveToday: async () => "https://archive.ph/AbC12" });
  assert.equal(ok, true);
  assert.deepEqual(saved, [[1, "https://archive.ph/AbC12"]]);
  // os dois sem endereço de cópia: nada gravado
  const none = await archiveWithRetry({ id: 2, url: "https://b" }, undefined, { ...base, save: async () => null, saveToday: async () => null });
  assert.equal(none, false);
  assert.equal(saved.length, 1);
  // desligado: só o web.archive.org
  let todayCalls = 0;
  await archiveWithRetry({ id: 3, url: "https://c" }, undefined, { ...base, save: async () => null, saveToday: null });
  assert.equal(todayCalls, 0);
  // web.archive.org OK: o archive.today nem é chamado
  await archiveWithRetry({ id: 4, url: "https://d" }, undefined, { ...base, save: async () => "https://web.archive.org/web/20261019000000/https://d", saveToday: async () => { todayCalls++; return "https://archive.ph/Zzzzz"; } });
  assert.equal(todayCalls, 0);
  assert.equal(saved.at(-1)![1].startsWith("https://web.archive.org/web/"), true);
});

// ---------- legendas automáticas do YouTube ----------
const fixture = readFileSync(new URL("./fixtures/youtube-auto-captions.vtt", import.meta.url), "utf8");

test("vttToText: legenda automática real vira texto corrido, sem tempos, tags, cabeçalho nem repetições", () => {
  assert.ok(fixture.includes("<c>") && fixture.includes("-->") && fixture.startsWith("WEBVTT")); // a fixture tem tudo o que deve sair
  assert.equal(
    vttToText(fixture),
    "que é o meu advogado aqui do Rio Grande do Sul. aqui é uma autorização que eu estou mandando para o senfito, senhor presidente do Tribunal Superior Eleitoral, abrindo o meu sigilo telefônico, meu sigilo e da minha família, dos meus cinco filhos e fingindo que o Flávio Bolsonaro faça o",
  );
  const out = vttToText(fixture);
  assert.doesNotMatch(out, /<|>|-->|WEBVTT|Kind:|\d\d:\d\d/);
  assert.equal(wordCount(out), 51);
});

test("vttToText: NOTE, entidades, CRLF e BOM", () => {
  const v = "\uFEFFWEBVTT\r\n\r\nNOTE isto é uma nota\r\ncom duas linhas\r\n\r\n1\r\n00:00:00.000 --> 00:00:02.000\r\nPT &amp; PSDB &gt; nada\r\n\r\n2\r\n00:00:02.000 --> 00:00:03.000\r\nPT &amp; PSDB &gt; nada\r\nfim\r\n";
  assert.equal(vttToText(v), "PT & PSDB > nada fim");
  assert.equal(vttToText("WEBVTT\n\n"), "");
});

test("captionsArgs: só pt-orig e pt (nunca pt.*), vtt, sem baixar o vídeo, saída na pasta do post; o `--` fica com quem chama", () => {
  const a = captionsArgs("/tmp/post-1", ["--extractor-args", "youtube:player_client=web_embedded"]);
  assert.equal(a[a.indexOf("--sub-langs") + 1], "pt-orig,pt");
  assert.equal(a[a.indexOf("--sub-format") + 1], "vtt");
  assert.ok(a.includes("--skip-download") && a.includes("--write-auto-subs"));
  assert.equal(a[a.indexOf("-o") + 1], "/tmp/post-1/captions.%(ext)s");
  assert.equal(a[a.indexOf("--extractor-args") + 1], "youtube:player_client=web_embedded");
  assert.ok(!a.includes("--"));
  assert.ok(!a.join(" ").includes("pt.*"));
});

test("pickCaptionFile: pt-orig antes de pt; outros idiomas não valem", () => {
  assert.equal(pickCaptionFile(["captions.pt.vtt", "captions.pt-orig.vtt"]), "captions.pt-orig.vtt");
  assert.equal(pickCaptionFile(["captions.pt.vtt"]), "captions.pt.vtt");
  assert.equal(pickCaptionFile(["captions.pt-PT.vtt", "captions.en.vtt", "audio.m4a"]), null);
});

test("preferCaptions: só com SOCIAL_PREFER_CAPTIONS=1", () => {
  assert.equal(preferCaptions({} as NodeJS.ProcessEnv), false);
  assert.equal(preferCaptions({ SOCIAL_PREFER_CAPTIONS: "1" } as NodeJS.ProcessEnv), true);
  assert.equal(preferCaptions({ SOCIAL_PREFER_CAPTIONS: "0" } as NodeJS.ProcessEnv), false);
});

test("ytdlpCaptions: só YouTube (outras redes não chamam o yt-dlp)", async () => {
  assert.equal(await ytdlpCaptions("https://x.com/a/status/1", path.join(os.tmpdir(), "nao-usado-caps")), null);
});

test("ytdlpAudio: no YouTube, áudio indisponível, grande demais ou com erro cai nas legendas; live e vídeo longo não", async () => {
  const lookup = (async () => [{ address: "93.184.216.34", family: 4 }]) as never;
  const info = (i: Partial<YtInfo>) => (async () => ({ text: "", postedAt: null, metrics: {}, hasVideo: true, durationS: 3600, isLive: false, liveStatus: "was_live", thumbnail: null, ...i })) as never;
  const caps = (t: string | null) => (async () => t) as never;
  const dir = path.join(os.tmpdir(), "nao-usado-" + process.pid);
  const url = "https://www.youtube.com/watch?v=abc";
  // preferir legendas: não baixa áudio (nenhum yt-dlp é chamado)
  assert.deepEqual(await ytdlpAudio(url, dir, "audio", { info: info({}), captions: caps("texto das legendas"), preferCaptions: true, lookup }), { kind: "captions", transcript: "texto das legendas" });
  // metadados falham (bot check): legendas; sem legendas, o erro original
  const botInfo = (async () => { throw new Error("yt-dlp falhou: Sign in to confirm you're not a bot"); }) as never;
  assert.deepEqual(await ytdlpAudio(url, dir, "audio", { info: botInfo, captions: caps("legenda"), lookup }), { kind: "captions", transcript: "legenda" });
  await assert.rejects(ytdlpAudio(url, dir, "audio", { info: botInfo, captions: caps(null), lookup }), /not a bot/);
  // live e vídeo acima do limite: nunca vão às legendas
  const never = (async () => { throw new Error("não devia chamar"); }) as never;
  assert.equal((await ytdlpAudio(url, dir, "audio", { info: info({ isLive: true, liveStatus: "is_live" }), captions: never, preferCaptions: true, lookup })).kind, "live");
  assert.equal((await ytdlpAudio(url, dir, "audio", { info: info({ durationS: 5 * 3600 }), captions: never, preferCaptions: true, lookup })).kind, "skip");
  // preferir legendas e elas não existem: segue para o áudio (aqui, o yt-dlp real falharia; só confirmamos que a tentativa de legendas foi feita antes)
  let tried = 0;
  await ytdlpAudio(url, path.join(dir, "x"), "audio", { info: info({}), captions: (async () => { tried++; return null; }) as never, preferCaptions: true, lookup, maxMin: 180, signal: AbortSignal.abort() }).catch(() => undefined);
  assert.equal(tried, 1);
});
