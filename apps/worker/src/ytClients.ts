// Clientes alternativos do extrator do YouTube no yt-dlp: usados na captura dos debates (audio.ts) e nos posts (social/ytdlp.ts).

/** Erros do YouTube que um cliente alternativo do extrator costuma contornar. */
export const YT_RETRYABLE = /not a bot|Sign in|page needs to be reloaded|Requested format is not available/i;

/** Tentativas por URL: a normal e, no YouTube, uma por cliente alternativo (a menos que YTDLP_EXTRA_ARGS já fixe um). */
export function ytClientAttempts(url: string): string[][] {
  const attempts: string[][] = [[]];
  if (/youtube\.com|youtu\.be/i.test(url) && !process.env.YTDLP_EXTRA_ARGS?.includes("player_client")) {
    for (const c of ["web_embedded", "tv_embedded", "mweb"]) attempts.push(["--extractor-args", `youtube:player_client=${c}`]);
  }
  return attempts;
}

/** Roda `fn` com cada conjunto de argumentos extras até um funcionar; só segue para o próximo em erro de bot/login. */
export async function withClientFallback<T>(url: string, fn: (extra: string[]) => Promise<T>, signal?: AbortSignal): Promise<T> {
  let lastErr: unknown;
  for (const extra of ytClientAttempts(url)) {
    if (signal?.aborted) throw new Error("cancelado");
    try {
      return await fn(extra);
    } catch (e) {
      lastErr = e;
      if (!YT_RETRYABLE.test(e instanceof Error ? e.message : String(e))) break;
    }
  }
  throw lastErr;
}
