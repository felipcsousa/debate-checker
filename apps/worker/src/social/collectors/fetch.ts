// GET simples com tempo limite e User-Agent próprio, usado pelos coletores públicos (sem chave).
export const USER_AGENT = "Mozilla/5.0 (compatible; debates.cc-social-worker/1.0; +https://debates.cc)";

export class HttpStatusError extends Error {
  constructor(public status: number, url: string) {
    super(`HTTP ${status} em ${url}`);
  }
}

export async function getText(url: string, o: { timeoutMs?: number; headers?: Record<string, string> } = {}): Promise<string> {
  const res = await fetch(url, {
    headers: { "User-Agent": USER_AGENT, "Accept-Language": "pt-BR,pt;q=0.9,en;q=0.5", ...o.headers },
    redirect: "follow",
    signal: AbortSignal.timeout(o.timeoutMs ?? 20_000),
  });
  if (!res.ok) throw new HttpStatusError(res.status, url);
  return res.text();
}

export async function getJson(url: string, o: { timeoutMs?: number; headers?: Record<string, string> } = {}): Promise<unknown> {
  return JSON.parse(await getText(url, { ...o, headers: { Accept: "application/json", ...o.headers } }));
}
