import { spawn, type ChildProcess } from "node:child_process";
import { ytDlpBaseArgs } from "./audio.ts";
import * as db from "./db.ts";
import { errMsg, log } from "./log.ts";

const FIRST_MS = 20_000;
const BASE_MS = 120_000;
const MAX_MS = 600_000;
const TIMEOUT_MS = 45_000;

/** Lê `concurrent_view_count` do live do YouTube via yt-dlp e grava em debates.live_viewers. Nunca lança. */
export class ViewerPoller {
  private timer: NodeJS.Timeout | undefined;
  private child: ChildProcess | undefined;
  private stopped = false;
  private interval = BASE_MS;
  private failing = false;

  constructor(
    private debateId: number,
    private url: string,
    private extra: string[],
  ) {}

  start(): void {
    this.schedule(FIRST_MS);
  }

  stop(): void {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    this.child?.kill("SIGKILL");
  }

  private schedule(ms: number): void {
    if (this.stopped) return;
    this.timer = setTimeout(() => void this.tick(), ms);
  }

  private async tick(): Promise<void> {
    try {
      const n = parseViewerCount(await this.read());
      if (n === null) throw new Error("concurrent_view_count indisponível");
      await db.setLiveViewers(this.debateId, n);
      if (this.failing) log("viewers", `leitura de espectadores voltou (${n})`);
      this.failing = false;
      this.interval = BASE_MS;
    } catch (e) {
      if (this.stopped) return;
      if (!this.failing) log("viewers", `falha ao ler espectadores (novas falhas em silêncio): ${errMsg(e)}`);
      this.failing = true;
      this.interval = Math.min(this.interval * 2, MAX_MS);
    }
    this.schedule(this.interval);
  }

  private read(): Promise<string> {
    return new Promise((resolve, reject) => {
      const args = ["--no-update", "--skip-download", "--print", "%(concurrent_view_count)s", ...ytDlpBaseArgs(), ...this.extra, this.url];
      const child = spawn("yt-dlp", args, { stdio: ["ignore", "pipe", "pipe"] });
      this.child = child;
      let out = "";
      let err = "";
      const kill = setTimeout(() => child.kill("SIGKILL"), TIMEOUT_MS);
      child.stdout.on("data", (b) => (out += b));
      child.stderr.on("data", (b) => (err = (err + b).slice(-2000)));
      child.on("error", (e) => {
        clearTimeout(kill);
        reject(e);
      });
      child.on("close", (code, sig) => {
        clearTimeout(kill);
        if (this.child === child) this.child = undefined;
        if (code === 0) resolve(out);
        else reject(new Error(sig ? `yt-dlp encerrado (${sig})` : `yt-dlp saiu com ${code}: ${err.trim().split("\n").slice(-1)[0] ?? ""}`));
      });
    });
  }
}

export function parseViewerCount(out: string): number | null {
  const s = out.trim().split("\n").pop()?.trim() ?? "";
  if (!/^\d+$/.test(s)) return null;
  const n = Number(s);
  return Number.isSafeInteger(n) && n <= 2_147_483_647 ? n : null;
}
