import { fail, json } from "@/lib/http";
import { SIDE_CHANNELS, liveTitleFromPage, liveVideoIdFromPage, type SideChannel, type SideLive } from "@/lib/side-lives";
import { SLUG_RE } from "@/lib/validate";

export const runtime = "nodejs";

const TTL_MS = 60_000;
// Uma consulta ao YouTube por debate e minuto, compartilhada entre os leitores.
const cache = new Map<string, { at: number; lives: Promise<SideLive[]> }>();

async function resolve(ch: SideChannel): Promise<SideLive | null> {
  try {
    const res = await fetch(`https://www.youtube.com/channel/${ch.channelId}/live`, {
      headers: { "Accept-Language": "pt-BR,pt;q=0.9", "User-Agent": "Mozilla/5.0 (compatible; debates.cc)" },
      signal: AbortSignal.timeout(6000),
      cache: "no-store",
    });
    if (!res.ok) return null;
    const html = await res.text();
    const videoId = liveVideoIdFromPage(html);
    return videoId ? { name: ch.name, videoId, title: liveTitleFromPage(html) } : null;
  } catch {
    return null;
  }
}

/** Lives de terceiros no ar agora para a segunda tela do debate (ver lib/side-lives.ts). */
export async function GET(_req: Request, { params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  if (!SLUG_RE.test(slug)) return fail(404, "Debate não encontrado.");
  const channels = SIDE_CHANNELS[slug];
  if (!channels) return json({ lives: [] }, 200, { "Cache-Control": "public, max-age=300" });
  let hit = cache.get(slug);
  if (!hit || Date.now() - hit.at > TTL_MS) {
    hit = { at: Date.now(), lives: Promise.all(channels.map(resolve)).then((r) => r.filter((l): l is SideLive => l != null)) };
    cache.set(slug, hit);
  }
  return json({ lives: await hit.lives }, 200, { "Cache-Control": "public, max-age=30" });
}
