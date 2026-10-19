import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  MAX_ATTEMPTS,
  emptyContentOutcome,
  failureOutcome,
  hasPlayableMedia,
  llmConfigError,
  mergeEnrichment,
  statusAfterDownload,
  statusAfterPrepare,
  stepFor,
} from "./process.ts";
import { detectEdit } from "./store.ts";
import { mediaSourceUrl, parseYtDlpInfo } from "./ytdlp.ts";
import { transcribeFile, transcriptRequestBody } from "./assemblyai.ts";
import { contentHash } from "./text.ts";
import { parseSeed } from "../../scripts/social-seed.ts";
import type { PostStatus } from "@debate/shared";

const video = [{ type: "video" as const, url: "https://v/x.m3u8" }];
const image = [{ type: "image" as const, url: "https://i/x.jpg" }];

// ---------- transições de status ----------
test("stepFor: cada status em andamento tem um passo; done/error/ignored não", () => {
  assert.equal(stepFor("new"), "prepare");
  assert.equal(stepFor("fetching"), "download");
  assert.equal(stepFor("transcribing"), "transcribe");
  assert.equal(stepFor("extracting"), "extract");
  for (const s of ["done", "error", "ignored"] as PostStatus[]) assert.equal(stepFor(s), null);
});

test("statusAfterPrepare: vídeo sem transcrição e com chave vai buscar o áudio; o resto vai direto à extração", () => {
  assert.equal(statusAfterPrepare({ transcript: null, media: video }, true), "fetching");
  assert.equal(statusAfterPrepare({ transcript: null, media: video }, false), "extracting"); // sem ASSEMBLYAI_API_KEY: só o texto
  assert.equal(statusAfterPrepare({ transcript: "já transcrito", media: video }, true), "extracting"); // reextração após edição
  assert.equal(statusAfterPrepare({ transcript: null, media: image }, true), "extracting");
  assert.equal(statusAfterPrepare({ transcript: null, media: [] }, true), "extracting");
  assert.equal(hasPlayableMedia([{ type: "audio", url: "a" }]), true);
});

test("statusAfterDownload: sem arquivo (longo demais ou ao vivo) segue só com o texto", () => {
  assert.equal(statusAfterDownload("/tmp/post-1.m4a"), "transcribing");
  assert.equal(statusAfterDownload(null), "extracting");
});

test("failureOutcome: tenta de novo até MAX_ATTEMPTS; erro fatal vai direto para error", () => {
  assert.equal(MAX_ATTEMPTS, 3);
  assert.deepEqual(failureOutcome(0, false), { attempts: 1, status: "retry" });
  assert.deepEqual(failureOutcome(1, false), { attempts: 2, status: "retry" });
  assert.deepEqual(failureOutcome(2, false), { attempts: 3, status: "error" });
  assert.deepEqual(failureOutcome(0, true), { attempts: 1, status: "error" });
});

test("transcribe: sem o arquivo, a volta fetching → transcribing conta a tentativa (statusAfterDownload não zera attempts)", () => {
  // o laço só termina porque `attempts` cresce a cada volta: 0 → 1 → 2 → 3 (degrada para texto ou erro)
  let attempts = 0;
  let laps = 0;
  while (failureOutcome(attempts, false).status === "retry") {
    attempts = failureOutcome(attempts, false).attempts;
    laps++;
  }
  assert.equal(laps, MAX_ATTEMPTS - 1);
});

test("emptyContentOutcome: texto suficiente segue; sem nada, ignora (ou erra se havia vídeo sem transcrição)", () => {
  const p = (text: string, transcript: string | null, media: { type: "image" | "video" | "audio"; url: string }[] = image) => ({ text, transcript, media });
  assert.equal(emptyContentOutcome(p("O PIB cresceu 3% no trimestre", null)), "ok");
  assert.equal(emptyContentOutcome(p("", "x".repeat(40), video)), "ok");
  assert.equal(emptyContentOutcome(p("bom dia", null)), "ignored");
  assert.equal(emptyContentOutcome(p("", null, image)), "ignored");
  assert.equal(emptyContentOutcome(p("", null, video)), "error");
});

test("llmConfigError: mensagem clara listando o que falta", () => {
  assert.equal(llmConfigError({ OPENROUTER_API_KEY: "k", MODEL_FAST: "m" } as NodeJS.ProcessEnv), null);
  const msg = llmConfigError({} as NodeJS.ProcessEnv)!;
  assert.match(msg, /OPENROUTER_API_KEY, MODEL_FAST/);
  assert.match(msg, /devolva o post a "new"/);
  assert.match(llmConfigError({ OPENROUTER_API_KEY: "k" } as NodeJS.ProcessEnv)!, /MODEL_FAST\./);
});

test("mergeEnrichment: o que a redação enviou vence; o yt-dlp preenche o resto e acha o vídeo", () => {
  const info = parseYtDlpInfo({ extractor_key: "Twitter", description: "texto do yt-dlp", timestamp: 1_790_000_000, like_count: 5, view_count: 900, vcodec: "avc1", duration: 30 });
  const sent = { text: "", posted_at: null, metrics: {}, media: [], url: "https://x.com/a/status/1" };
  const m = mergeEnrichment(sent, info);
  assert.equal(m.text, "texto do yt-dlp");
  assert.equal(m.posted_at, new Date(1_790_000_000_000).toISOString());
  assert.deepEqual(m.metrics, { likes: 5, views: 900 });
  assert.deepEqual(m.media, [{ type: "video", url: "https://x.com/a/status/1" }]);
  const own = mergeEnrichment({ ...sent, text: "texto da redação", posted_at: new Date("2026-10-01T00:00:00Z"), metrics: { views: 1 }, media: image }, info);
  assert.equal(own.text, "texto da redação");
  assert.equal(own.posted_at, "2026-10-01T00:00:00.000Z");
  assert.deepEqual(own.metrics, { likes: 5, views: 1 });
  assert.deepEqual(own.media, image);
});

// ---------- edição ----------
test("detectEdit: texto igual não é edição; texto diferente é; primeira coleta (sem hash) nunca é", () => {
  const h = contentHash("texto", null);
  assert.deepEqual(detectEdit({ content_hash: h, transcript: null }, "texto"), { edited: false, hash: h });
  const e = detectEdit({ content_hash: h, transcript: null }, "texto corrigido");
  assert.equal(e.edited, true);
  assert.equal(e.hash, contentHash("texto corrigido", null));
  // a transcrição guardada entra no hash: texto igual + transcrição continua sem edição
  const ht = contentHash("texto", "fala");
  assert.equal(detectEdit({ content_hash: ht, transcript: "fala" }, "texto").edited, false);
  assert.equal(detectEdit({ content_hash: null, transcript: null }, "qualquer").edited, false);
});

// ---------- yt-dlp ----------
test("parseYtDlpInfo: tweet com vídeo (descrição é o texto) e vídeo do YouTube (título + descrição)", () => {
  const tweet = parseYtDlpInfo({
    extractor_key: "Twitter",
    title: "Fulano - O desemprego caiu para 5,6% em 2024.",
    description: "O desemprego caiu para 5,6% em 2024.",
    timestamp: 1729339200,
    like_count: 1200,
    repost_count: 340,
    comment_count: 88,
    view_count: 150000,
    duration: 42.5,
    formats: [{ vcodec: "avc1.64001f", acodec: "mp4a.40.2" }, { vcodec: "none", acodec: "mp4a.40.2" }],
    thumbnail: "https://pbs.twimg.com/t.jpg",
  });
  assert.equal(tweet.text, "O desemprego caiu para 5,6% em 2024.");
  assert.equal(tweet.postedAt, "2024-10-19T12:00:00.000Z");
  assert.deepEqual(tweet.metrics, { likes: 1200, shares: 340, comments: 88, views: 150000 });
  assert.equal(tweet.hasVideo, true);
  assert.equal(tweet.durationS, 42.5);
  assert.equal(tweet.isLive, false);

  const yt = parseYtDlpInfo({ extractor_key: "Youtube", title: "Discurso", description: "Íntegra do discurso.", upload_date: "20261001", is_live: true, formats: [{ vcodec: "vp9" }] });
  assert.equal(yt.text, "Discurso\n\nÍntegra do discurso.");
  assert.equal(yt.postedAt, "2026-10-01T12:00:00.000Z");
  assert.equal(yt.isLive, true);

  const img = parseYtDlpInfo({ extractor_key: "Instagram", description: "só foto", formats: [{ vcodec: "none", acodec: "none" }] });
  assert.equal(img.hasVideo, false);
  assert.deepEqual(parseYtDlpInfo(null).metrics, {});
});

test("mediaSourceUrl: Bluesky/Telegram usam o arquivo de mídia; as demais, a URL do post", () => {
  assert.equal(mediaSourceUrl({ platform: "bluesky", url: "https://bsky.app/p", media: video }), "https://v/x.m3u8");
  assert.equal(mediaSourceUrl({ platform: "x", url: "https://x.com/a/status/1", media: video }), "https://x.com/a/status/1");
  assert.equal(mediaSourceUrl({ platform: "bluesky", url: "https://bsky.app/p", media: image }), "https://bsky.app/p");
});

// ---------- AssemblyAI (sem rede: fetch falso) ----------
test("transcriptRequestBody: português fixo", () => {
  assert.deepEqual(transcriptRequestBody("https://up/1", {} as NodeJS.ProcessEnv), { audio_url: "https://up/1", language_code: "pt" });
});

test("transcribeFile: upload, POST /v2/transcript com language_code pt e espera até completar", async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "social-test-"));
  const file = path.join(dir, "a.m4a");
  writeFileSync(file, "audio-falso");
  const calls: { url: string; method: string; auth: string | null; body?: string }[] = [];
  let polls = 0;
  const fetchFn = (async (url: string, init: RequestInit = {}) => {
    const h = new Headers(init.headers);
    calls.push({ url, method: init.method ?? "GET", auth: h.get("authorization"), body: typeof init.body === "string" ? init.body : undefined });
    const json = (o: unknown) => new Response(JSON.stringify(o), { status: 200 });
    if (url.endsWith("/v2/upload")) return json({ upload_url: "https://cdn/up1" });
    if (url.endsWith("/v2/transcript")) return json({ id: "t1" });
    polls++;
    return json(polls < 2 ? { status: "processing" } : { status: "completed", text: " Olá, mundo. " });
  }) as unknown as typeof fetch;
  const text = await transcribeFile(file, "chave", { fetchFn, pollMs: 1 });
  assert.equal(text, "Olá, mundo.");
  assert.deepEqual(calls.map((c) => `${c.method} ${new URL(c.url).pathname}`), ["POST /v2/upload", "POST /v2/transcript", "GET /v2/transcript/t1", "GET /v2/transcript/t1"]);
  assert.ok(calls.every((c) => c.auth === "chave"));
  assert.deepEqual(JSON.parse(calls[1]!.body!), { audio_url: "https://cdn/up1", language_code: "pt" });
});

test("transcribeFile: erro da API vira exceção com a mensagem", async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "social-test-"));
  const file = path.join(dir, "a.m4a");
  writeFileSync(file, "x");
  const fetchFn = (async (url: string) => {
    const json = (o: unknown) => new Response(JSON.stringify(o), { status: 200 });
    if (url.endsWith("/v2/upload")) return json({ upload_url: "u" });
    if (url.endsWith("/v2/transcript")) return json({ id: "t" });
    return json({ status: "error", error: "áudio inválido" });
  }) as unknown as typeof fetch;
  await assert.rejects(transcribeFile(file, "k", { fetchFn, pollMs: 1 }), /áudio inválido/);
});

// ---------- sementes ----------
test("parseSeed: valida pessoas e contas", () => {
  const ok = parseSeed({ people: [{ id: "lula", name: "Lula", accounts: [{ platform: "x", handle: "LulaOficial" }, { platform: "bluesky", handle: "a.bsky.social" }] }] });
  assert.equal(ok[0]!.accounts!.length, 2);
  assert.throws(() => parseSeed({}), /people/);
  assert.throws(() => parseSeed({ people: [{ id: "Com Espaço", name: "X" }] }), /slug/);
  assert.throws(() => parseSeed({ people: [{ id: "a", name: "A", accounts: [{ platform: "orkut", handle: "x" }] }] }), /plataforma/);
  assert.throws(() => parseSeed({ people: [{ id: "a", name: "A", accounts: [{ platform: "x", handle: "h" }, { platform: "x", handle: "H" }] }] }), /repetida/);
});
