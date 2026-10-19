import type { Platform } from "@debate/shared";
import type { Collector } from "../types.ts";
import { apifyCollectors } from "./apify.ts";
import { blueskyCollector } from "./bluesky.ts";
import { telegramCollector } from "./telegram.ts";
import { youtubeCollector } from "./youtube.ts";

/** Coletores disponíveis neste ambiente: os três sem chave e os do Apify cujas variáveis estão definidas. */
export function buildCollectors(env: NodeJS.ProcessEnv = process.env): Map<Platform, Collector> {
  const m = new Map<Platform, Collector>();
  for (const c of [blueskyCollector, youtubeCollector, telegramCollector, ...apifyCollectors(env)]) m.set(c.platform, c);
  return m;
}
