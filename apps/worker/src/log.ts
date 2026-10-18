export function log(scope: string, msg: string, extra?: unknown): void {
  const ts = new Date().toISOString();
  const tail = extra === undefined ? "" : " " + (extra instanceof Error ? extra.stack ?? extra.message : typeof extra === "string" ? extra : JSON.stringify(extra));
  console.log(`${ts} [${scope}] ${msg}${tail}`);
}

export function errMsg(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

export const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
