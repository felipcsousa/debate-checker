import { getLiveCached } from "@/lib/feed";
import { LIVE_CACHE, cachedJson } from "@/lib/http";

export const dynamic = "force-dynamic";

/** Estado recente (janela de ~90 s) com URL fixa: cacheável por CDN. Ver getLiveFresh. */
export async function GET(req: Request, { params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  return cachedJson(req, await getLiveCached(slug), LIVE_CACHE);
}
