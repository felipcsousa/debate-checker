// Transcrição em lote pela API REST assíncrona da AssemblyAI: upload → POST /v2/transcript → espera.
// Docs: https://www.assemblyai.com/docs/api-reference/transcripts/submit
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { Readable } from "node:stream";
import { sleepMs } from "./text.ts";

const BASE = () => process.env.ASSEMBLYAI_BASE_URL ?? "https://api.assemblyai.com";

/** Espera padrão quando a duração não é conhecida. */
export const DEFAULT_MAX_WAIT_MS = 15 * 60_000;

/** Prazo da transcrição: 0,5 × a duração do áudio + 10 min (3 h → 100 min). Sem duração, 15 min. */
export function transcriptionWaitMs(durationS: number | null | undefined): number {
  return durationS && durationS > 0 ? Math.round(durationS * 500) + 10 * 60_000 : DEFAULT_MAX_WAIT_MS;
}

/** Intervalo entre consultas: 3 s, ou 10 s para áudio de mais de 30 min (a transcrição leva minutos). */
export function pollIntervalMs(durationS: number | null | undefined): number {
  return durationS && durationS > 30 * 60 ? 10_000 : 3000;
}

/** Prazo do upload: 5 min, ou o tempo de enviar o arquivo a 200 KB/s se isso for mais (130 MB → 11 min). */
export function uploadTimeoutMs(bytes: number): number {
  return Math.max(5 * 60_000, Math.ceil(bytes / 200_000) * 1000);
}

/** Falhas seguidas de consulta (rede, 5xx) toleradas: a transcrição já foi paga e segue rodando no servidor. */
const MAX_POLL_ERRORS = 4;

export interface TranscribeOptions {
  fetchFn?: typeof fetch;
  /** intervalo entre consultas (padrão: por duração, `pollIntervalMs`) */
  pollMs?: number;
  /** duração do áudio em segundos: define o prazo (`transcriptionWaitMs`) e o intervalo de consulta */
  durationS?: number | null;
  /** tempo máximo de espera pela transcrição (padrão: por duração) */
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
  const size = (await stat(file)).size;
  const up = await f(`${BASE()}/v2/upload`, { method: "POST", headers: { ...headers, "Content-Type": "application/octet-stream" }, body, duplex: "half", signal: within(uploadTimeoutMs(size)) } as RequestInit);
  if (!up.ok) throw new Error(`AssemblyAI upload HTTP ${up.status}: ${(await up.text()).slice(0, 200)}`);
  const { upload_url } = (await up.json()) as { upload_url?: string };
  if (!upload_url) throw new Error("AssemblyAI: upload sem upload_url");
  const created = await f(`${BASE()}/v2/transcript`, { method: "POST", headers: { ...headers, "Content-Type": "application/json" }, body: JSON.stringify(transcriptRequestBody(upload_url)), signal: within(30_000) });
  if (!created.ok) throw new Error(`AssemblyAI transcript HTTP ${created.status}: ${(await created.text()).slice(0, 200)}`);
  const { id } = (await created.json()) as { id?: string };
  if (!id) throw new Error("AssemblyAI: resposta sem id");
  const deadline = Date.now() + (o.maxWaitMs ?? transcriptionWaitMs(o.durationS));
  let pollErrors = 0;
  for (;;) {
    if (o.signal?.aborted) throw new Error("cancelado");
    try {
      const r = await f(`${BASE()}/v2/transcript/${id}`, { headers, signal: within(30_000) });
      if (!r.ok) throw new Error(`AssemblyAI consulta HTTP ${r.status}`);
      const j = (await r.json()) as { status?: string; text?: string | null; error?: string };
      pollErrors = 0;
      if (j.status === "completed") return (j.text ?? "").trim();
      if (j.status === "error") throw new PermanentTranscriptError(`AssemblyAI: ${j.error ?? "erro na transcrição"}`);
    } catch (e) {
      if (e instanceof PermanentTranscriptError || o.signal?.aborted || ++pollErrors >= MAX_POLL_ERRORS) throw e;
    }
    if (Date.now() > deadline) throw new Error("AssemblyAI: a transcrição demorou demais");
    await sleepMs(o.pollMs ?? pollIntervalMs(o.durationS));
  }
}

class PermanentTranscriptError extends Error {}
