// Transcrição em lote pela API REST assíncrona da AssemblyAI: upload → POST /v2/transcript → espera.
// Docs: https://www.assemblyai.com/docs/api-reference/transcripts/submit
import { createReadStream } from "node:fs";
import { Readable } from "node:stream";
import { sleepMs } from "./text.ts";

const BASE = () => process.env.ASSEMBLYAI_BASE_URL ?? "https://api.assemblyai.com";

export interface TranscribeOptions {
  fetchFn?: typeof fetch;
  pollMs?: number;
  /** tempo máximo de espera pela transcrição (padrão 15 min) */
  maxWaitMs?: number;
  /** cancela o upload e a espera (encerramento do worker) */
  signal?: AbortSignal;
}

export function transcriptRequestBody(audioUrl: string, env: NodeJS.ProcessEnv = process.env): Record<string, unknown> {
  const body: Record<string, unknown> = { audio_url: audioUrl, language_code: "pt" };
  if (env.ASSEMBLYAI_BATCH_SPEECH_MODEL) body.speech_model = env.ASSEMBLYAI_BATCH_SPEECH_MODEL;
  return body;
}

/** Transcreve um arquivo de áudio local e devolve o texto. Lança com a mensagem da API em caso de erro. */
export async function transcribeFile(file: string, apiKey: string, o: TranscribeOptions = {}): Promise<string> {
  const f = o.fetchFn ?? fetch;
  const headers = { Authorization: apiKey };
  const within = (ms: number) => (o.signal ? AbortSignal.any([o.signal, AbortSignal.timeout(ms)]) : AbortSignal.timeout(ms));
  // upload em stream (transferência em partes): o arquivo não é lido inteiro para a memória
  const body = Readable.toWeb(createReadStream(file)) as unknown as RequestInit["body"];
  const up = await f(`${BASE()}/v2/upload`, { method: "POST", headers: { ...headers, "Content-Type": "application/octet-stream" }, body, duplex: "half", signal: within(5 * 60_000) } as RequestInit);
  if (!up.ok) throw new Error(`AssemblyAI upload HTTP ${up.status}: ${(await up.text()).slice(0, 200)}`);
  const { upload_url } = (await up.json()) as { upload_url?: string };
  if (!upload_url) throw new Error("AssemblyAI: upload sem upload_url");
  const created = await f(`${BASE()}/v2/transcript`, { method: "POST", headers: { ...headers, "Content-Type": "application/json" }, body: JSON.stringify(transcriptRequestBody(upload_url)), signal: within(30_000) });
  if (!created.ok) throw new Error(`AssemblyAI transcript HTTP ${created.status}: ${(await created.text()).slice(0, 200)}`);
  const { id } = (await created.json()) as { id?: string };
  if (!id) throw new Error("AssemblyAI: resposta sem id");
  const deadline = Date.now() + (o.maxWaitMs ?? 15 * 60_000);
  for (;;) {
    const r = await f(`${BASE()}/v2/transcript/${id}`, { headers, signal: within(30_000) });
    if (!r.ok) throw new Error(`AssemblyAI consulta HTTP ${r.status}`);
    const j = (await r.json()) as { status?: string; text?: string | null; error?: string };
    if (j.status === "completed") return (j.text ?? "").trim();
    if (j.status === "error") throw new Error(`AssemblyAI: ${j.error ?? "erro na transcrição"}`);
    if (Date.now() > deadline) throw new Error("AssemblyAI: a transcrição demorou demais");
    if (o.signal?.aborted) throw new Error("cancelado");
    await sleepMs(o.pollMs ?? 3000);
  }
}
