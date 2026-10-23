// Ciclo de coleta: lê as contas automáticas devidas, chama o coletor de cada uma e grava os posts novos.
import pLimit from "p-limit";
import type { Platform } from "@debate/shared";
import { errMsg, log } from "../log.ts";
import { backfillCutoff as cutoffFor, DEFAULT_BACKFILL_HOURS } from "./cutoff.ts";
import { createPgPostLifecycle, type PostLifecycle } from "./postLifecycle.ts";
import * as store from "./store.ts";
import type { AccountRow, Collector } from "./types.ts";

export const POLL_CONCURRENCY = 3;
export const DEFAULT_POLL_MS = 120_000;

export const pollMs = (env: NodeJS.ProcessEnv = process.env): number => Number(env.SOCIAL_POLL_MS) || DEFAULT_POLL_MS;
export const backfillHours = (env: NodeJS.ProcessEnv = process.env): number => Number(env.SOCIAL_BACKFILL_HOURS) || DEFAULT_BACKFILL_HOURS;

/** A conta está devida? Nunca coletada, ou o intervalo (o do coletor, se maior, ou SOCIAL_POLL_MS) já passou. */
export function isDue(account: Pick<AccountRow, "last_polled_at">, intervalMs: number, now = Date.now()): boolean {
  return !account.last_polled_at || now - account.last_polled_at.getTime() >= intervalMs;
}

export interface PollSummary {
  accounts: number;
  inserted: number;
  edited: number;
  errors: number;
}

/** Coleta uma conta. Erros ficam em `last_error` e não param as outras. */
export async function pollAccount(account: AccountRow, collector: Collector, backfillCutoff: Date, posts: PostLifecycle = createPgPostLifecycle()): Promise<{ inserted: number; edited: number }> {
  let inserted = 0;
  let edited = 0;
  try {
    const r = await collector.poll(account);
    for (const raw of r.posts) {
      const res = await posts.upsert(account, raw, { backfillCutoff });
      if (res === "inserted") inserted++;
      else if (res === "edited") edited++;
    }
    await store.finishPoll(account.id, { followers: r.followers, externalId: r.externalId, error: null });
    if (inserted || edited) log("redes", `${account.platform}/${account.handle}: ${inserted} post(s) novo(s), ${edited} editado(s)`);
  } catch (e) {
    log("redes", `${account.platform}/${account.handle}: falha na coleta: ${errMsg(e)}`);
    await store.finishPoll(account.id, { error: errMsg(e).slice(0, 500) }).catch((e2) => log("redes", `não consegui gravar o erro da conta ${account.id}: ${errMsg(e2)}`));
    throw e;
  }
  return { inserted, edited };
}

export async function runPollOnce(
  collectors: Map<Platform, Collector>,
  env: NodeJS.ProcessEnv = process.env,
  signal?: AbortSignal,
  posts: PostLifecycle = createPgPostLifecycle(),
): Promise<PollSummary> {
  const all = await store.listAutoAccounts();
  const cutoff = cutoffFor(backfillHours(env));
  const limit = pLimit(POLL_CONCURRENCY);
  const sum: PollSummary = { accounts: 0, inserted: 0, edited: 0, errors: 0 };
  await Promise.all(
    all.map((a) =>
      limit(async () => {
        if (signal?.aborted) return;
        const c = collectors.get(a.platform);
        if (!c) {
          const msg = `sem coletor para ${a.platform} neste ambiente (para X, Instagram, Facebook, TikTok e Threads defina APIFY_TOKEN e APIFY_ACTOR_${a.platform.toUpperCase()}; senão deixe a conta em modo manual)`;
          if (a.last_error !== msg) await store.finishPoll(a.id, { error: msg }).catch(() => undefined);
          return;
        }
        if (!isDue(a, Math.max(pollMs(env), c.minIntervalMs ?? 0))) return;
        sum.accounts++;
        try {
          const r = await pollAccount(a, c, cutoff, posts);
          sum.inserted += r.inserted;
          sum.edited += r.edited;
        } catch {
          sum.errors++;
        }
      }),
    ),
  );
  return sum;
}
