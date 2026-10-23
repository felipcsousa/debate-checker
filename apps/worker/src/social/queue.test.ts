// A fila de posts (createPostQueue) de ponta a ponta, sem banco nem rede: PostStore em memória, memória de afirmações falsa
// e yt-dlp/AssemblyAI/modelo como fakes que contam chamadas.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { LIVE_RETRY_MS, MAX_ATTEMPTS, createPostQueue, type PostQueueDeps } from "./process.ts";
import { createMemoryPostStore } from "./postStore.memory.ts";
import type { ClaimMemory, PlaceResult } from "./memory.ts";
import { contentHash } from "./text.ts";
import type { AudioResult, YtInfo } from "./ytdlp.ts";
import type { ExtractedClaim, PostRow } from "./types.ts";

const TEXT = "Texto do post com mais de vinte caracteres.";
const claim = (n: number): ExtractedClaim => ({ quote: `citação ${n}`, claim: `afirmação ${n}`, topic: null, checkworthiness: 0.8, harm: "medio" });
const info = (o: Partial<YtInfo> = {}): YtInfo => ({ text: "", postedAt: null, metrics: {}, hasVideo: false, durationS: 60, isLive: false, liveStatus: null, thumbnail: null, ...o });

interface Harness {
  clock: { t: number };
  posts: ReturnType<typeof createMemoryPostStore>;
  queue: ReturnType<typeof createPostQueue>;
  audioDir: string;
  calls: { info: string[]; audio: string[]; transcribe: string[]; extract: PostRow["id"][]; place: { id: number; claim: string }[]; archive: number[] };
  deps: PostQueueDeps;
}

function setup(o: {
  ytdlpInfo?: PostQueueDeps["ytdlpInfo"];
  ytdlpAudio?: (url: string, dir: string, name: string, opts?: Parameters<PostQueueDeps["ytdlpAudio"]>[3]) => Promise<AudioResult>;
  transcribeFile?: PostQueueDeps["transcribeFile"];
  extract?: PostQueueDeps["extract"];
  place?: (post: PostRow, c: ExtractedClaim) => PlaceResult;
  env?: NodeJS.ProcessEnv;
} = {}): Harness {
  const clock = { t: 1_000_000 };
  const posts = createMemoryPostStore({ now: () => clock.t });
  const audioDir = mkdtempSync(path.join(os.tmpdir(), "queue-test-"));
  const calls: Harness["calls"] = { info: [], audio: [], transcribe: [], extract: [], place: [], archive: [] };
  const memory: ClaimMemory = {
    async place(post, c) {
      calls.place.push({ id: post.id, claim: c.claim });
      return o.place?.(post, c) ?? "created";
    },
  };
  const deps: PostQueueDeps = {
    posts,
    memory,
    ytdlpInfo: async (url, opts) => {
      calls.info.push(url);
      return o.ytdlpInfo ? o.ytdlpInfo(url, opts) : info();
    },
    // por padrão grava de verdade um arquivo de áudio dentro de `dir` (o código confere com existsSync)
    ytdlpAudio: async (url, dir, name, opts) => {
      calls.audio.push(url);
      if (o.ytdlpAudio) return o.ytdlpAudio(url, dir, name, opts);
      return fileIn(dir);
    },
    transcribeFile: async (file, key, opts) => {
      calls.transcribe.push(file);
      return o.transcribeFile ? o.transcribeFile(file, key, opts) : "transcrição do áudio";
    },
    extract: async (input, signal) => {
      calls.extract.push(0);
      return o.extract ? o.extract(input, signal) : [claim(1)];
    },
    requestArchive: (post) => void calls.archive.push(post.id),
    audioDir,
    env: o.env ?? { ASSEMBLYAI_API_KEY: "k", OPENROUTER_API_KEY: "x", MODEL_FAST: "m" },
    now: () => clock.t,
  };
  return { clock, posts, queue: createPostQueue(deps), audioDir, calls, deps };
}

function fileIn(dir: string): AudioResult {
  mkdirSync(dir, { recursive: true });
  const file = path.join(dir, "audio.m4a");
  writeFileSync(file, "áudio");
  return { kind: "file", file, durationS: 60 };
}

const postDir = (h: Harness, id: number) => path.join(h.audioDir, `post-${id}`);
const VIDEO = [{ type: "video" as const, url: "https://v.example/x.mp4" }];

test("fila: prepare segue para a mídia com um único ytdlpInfo e grava a transcrição", async () => {
  let received: Parameters<PostQueueDeps["ytdlpAudio"]>[3];
  const known = info({ text: "Texto lido pelo yt-dlp.", hasVideo: true, thumbnail: "https://t/x.jpg" });
  const h = setup({
    ytdlpInfo: async () => known,
    ytdlpAudio: async (_url, dir, _name, opts) => {
      received = opts;
      assert.ok(opts?.info, "a mídia deve receber os metadados já lidos");
      assert.equal(await opts.info!(), known); // devolve a mesma info, sem novo ytdlpInfo
      return fileIn(dir);
    },
    transcribeFile: async () => "fala do vídeo",
  });
  const p = h.posts.insert({ person_id: "p1", url: "https://www.youtube.com/watch?v=abc", platform: "youtube", source: "editor", text: "", status: "new" });
  await h.queue.processPost(p);
  const r = h.posts.get(p.id)!;
  assert.ok(received);
  assert.equal(h.calls.info.length, 1);
  assert.equal(h.calls.audio.length, 1);
  assert.equal(r.status, "extracting");
  assert.equal(r.transcript, "fala do vídeo");
  assert.equal(r.text, "Texto lido pelo yt-dlp.");
  assert.equal(r.content_hash, contentHash("Texto lido pelo yt-dlp.", "fala do vídeo"));
  assert.equal(r.attempts, 0);
  assert.equal(r.error, null);
  assert.equal(r.media[0]?.type, "video");
  assert.deepEqual(h.calls.archive, [p.id]);
});

test("fila: o post fica em transcribing durante a transcrição", async () => {
  let seen: string | undefined;
  const h = setup({
    transcribeFile: async () => {
      seen = h.posts.get(1)?.status;
      return "t";
    },
  });
  const p = h.posts.insert({ person_id: "p1", url: "https://www.youtube.com/watch?v=abc", platform: "youtube", text: TEXT, media: VIDEO, status: "fetching" });
  await h.queue.processPost(p);
  assert.equal(seen, "transcribing");
  assert.equal(h.posts.get(p.id)!.status, "extracting");
});

test("fila: reinício em transcribing refaz a mídia", async () => {
  const h = setup();
  const p = h.posts.insert({ person_id: "p1", url: "https://www.youtube.com/watch?v=abc", platform: "youtube", text: TEXT, media: VIDEO, status: "transcribing" });
  await h.queue.processPost(p);
  assert.equal(h.calls.audio.length, 1);
  assert.equal(h.calls.transcribe.length, 1);
  const r = h.posts.get(p.id)!;
  assert.equal(r.status, "extracting");
  assert.equal(r.transcript, "transcrição do áudio");
});

test("fila: a falha conta a tentativa a partir do status atual", async () => {
  const h = setup({
    transcribeFile: async () => {
      throw new Error("AssemblyAI fora do ar");
    },
  });
  const p = h.posts.insert({ person_id: "p1", url: "https://www.youtube.com/watch?v=abc", platform: "youtube", media: VIDEO, status: "fetching" });
  await h.queue.processPost(p);
  const r = h.posts.get(p.id)!;
  assert.equal(r.status, "transcribing");
  assert.equal(r.attempts, 1);
  assert.equal(r.error, "AssemblyAI fora do ar");
});

test("fila: na última tentativa, com texto, degrada para só o texto", async () => {
  const h = setup({
    ytdlpAudio: async () => {
      throw new Error("yt-dlp quebrou");
    },
  });
  const p = h.posts.insert({ person_id: "p1", url: "https://www.youtube.com/watch?v=abc", platform: "youtube", text: TEXT, media: VIDEO, status: "fetching", attempts: MAX_ATTEMPTS - 1, error: "antes" });
  await h.queue.processPost(p);
  const r = h.posts.get(p.id)!;
  assert.equal(r.status, "extracting");
  assert.equal(r.attempts, 0);
  assert.equal(r.error, null);
});

test("fila: na última tentativa, sem texto, vai para error", async () => {
  const h = setup({
    ytdlpAudio: async () => {
      throw new Error("yt-dlp quebrou");
    },
  });
  const p = h.posts.insert({ person_id: "p1", url: "https://www.youtube.com/watch?v=abc", platform: "youtube", text: "", media: VIDEO, status: "fetching", attempts: MAX_ATTEMPTS - 1 });
  await h.queue.processPost(p);
  const r = h.posts.get(p.id)!;
  assert.equal(r.status, "error");
  assert.equal(r.attempts, MAX_ATTEMPTS);
  assert.equal(r.error, "yt-dlp quebrou");
});

test("fila: a pasta do post é apagada com sucesso e com falha", async () => {
  const ok = setup();
  const a = ok.posts.insert({ person_id: "p1", url: "https://www.youtube.com/watch?v=a", platform: "youtube", text: TEXT, media: VIDEO, status: "fetching" });
  await ok.queue.processPost(a);
  assert.equal(ok.calls.transcribe.length, 1);
  assert.equal(existsSync(ok.calls.transcribe[0]!), false, "o arquivo de áudio some");
  assert.equal(existsSync(postDir(ok, a.id)), false);

  const bad = setup({
    transcribeFile: async () => {
      throw new Error("falhou");
    },
  });
  const b = bad.posts.insert({ person_id: "p1", url: "https://www.youtube.com/watch?v=b", platform: "youtube", text: TEXT, media: VIDEO, status: "fetching" });
  await bad.queue.processPost(b);
  assert.equal(bad.calls.transcribe.length, 1);
  assert.equal(existsSync(postDir(bad, b.id)), false);
});

test("fila: transmissão ao vivo espera sem contar tentativa e volta depois do intervalo", async () => {
  const h = setup({ ytdlpAudio: async () => ({ kind: "live", liveStatus: "is_upcoming" }) });
  const p = h.posts.insert({ person_id: "p1", url: "https://www.youtube.com/watch?v=live", platform: "youtube", text: TEXT, media: VIDEO, status: "fetching" });

  assert.equal(await h.queue.runOnce(1), 1);
  let r = h.posts.get(p.id)!;
  assert.equal(r.status, "fetching");
  assert.equal(r.attempts, 0);
  assert.deepEqual(h.queue.waitingIds(), [p.id]);
  assert.equal(existsSync(postDir(h, p.id)), false);

  // ainda dentro do intervalo: a fila não o pega de novo
  h.clock.t += LIVE_RETRY_MS - 1;
  assert.equal(await h.queue.runOnce(1), 0);
  assert.equal(h.calls.audio.length, 1);

  // passado o intervalo, volta a ser consultado (e continua sem contar tentativa)
  h.clock.t += 2;
  assert.deepEqual(h.queue.waitingIds(), []);
  assert.equal(await h.queue.runOnce(1), 1);
  assert.equal(h.calls.audio.length, 2);
  r = h.posts.get(p.id)!;
  assert.equal(r.status, "fetching");
  assert.equal(r.attempts, 0);
});

test("fila: post editado no meio da extração descarta o resultado", async () => {
  const h = setup({
    extract: async () => {
      await h.posts.patch(1, "extracting", { content_hash: "outro" });
      return [claim(1)];
    },
  });
  const p = h.posts.insert({ person_id: "p1", url: "https://x.example/1", text: TEXT, status: "extracting", content_hash: contentHash(TEXT, null) });
  await h.queue.processPost(p);
  assert.equal(h.calls.extract.length, 1);
  assert.equal(h.calls.place.length, 0);
  const r = h.posts.get(p.id)!;
  assert.equal(r.status, "extracting");
  assert.equal(r.content_hash, "outro");
});

test("fila: extração normal coloca cada afirmação na memória e termina em done", async () => {
  let who = "";
  const h = setup({
    extract: async (input) => {
      who = input.who;
      return [claim(1), claim(2)];
    },
    place: (_p, c) => (c.claim === "afirmação 1" ? "created" : "matched"),
  });
  h.posts.addPerson("p1", "Fulano", "Senador");
  const p = h.posts.insert({ person_id: "p1", url: "https://x.example/1", text: TEXT, status: "extracting", content_hash: contentHash(TEXT, null) });
  await h.queue.processPost(p);
  assert.equal(who, "Senador Fulano");
  assert.deepEqual(h.calls.place, [{ id: p.id, claim: "afirmação 1" }, { id: p.id, claim: "afirmação 2" }]);
  const r = h.posts.get(p.id)!;
  assert.equal(r.status, "done");
  assert.equal(r.error, null);
});

test("fila: runOnce começa pelos posts do editor", async () => {
  const h = setup({ ytdlpInfo: async () => info() });
  const col = h.posts.insert({ person_id: "p1", url: "https://x.example/col", text: TEXT, source: "collector", status: "new" });
  const ed = h.posts.insert({ person_id: "p1", url: "https://x.example/ed", text: TEXT, source: "editor", status: "new" });
  const steps = await h.queue.runOnce(1);
  assert.deepEqual(h.calls.archive.slice(0, 2), [ed.id, col.id]); // prepare do editor antes do coletor
  assert.equal(steps, 4); // prepare e extract, nos dois
  assert.equal(h.posts.get(ed.id)!.status, "done");
  assert.equal(h.posts.get(col.id)!.status, "done");
});

test("fila: runOnce dá no máximo 6 passos a um post que não sai do lugar", async () => {
  let n = 0;
  const h = setup({
    extract: async () => {
      // cada extração é descartada: o post é "editado" de novo
      await h.posts.patch(1, "extracting", { content_hash: `h${++n}` });
      return [claim(1)];
    },
  });
  const p = h.posts.insert({ person_id: "p1", url: "https://x.example/1", text: TEXT, status: "extracting", content_hash: contentHash(TEXT, null) });
  assert.equal(await h.queue.runOnce(1), 6);
  assert.equal(h.calls.extract.length, 6);
  assert.equal(h.calls.place.length, 0);
  assert.equal(h.posts.get(p.id)!.status, "extracting");
  // numa nova chamada, a conta recomeça
  assert.equal(await h.queue.runOnce(1), 6);
});
