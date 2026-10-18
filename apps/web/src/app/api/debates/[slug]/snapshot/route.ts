import { getSnapshotCached } from "@/lib/feed";
import { SNAPSHOT_CACHE, cachedJson } from "@/lib/http";

export const dynamic = "force-dynamic";

/** Estado completo (equivale a /feed?since=0) com URL fixa: cacheável por CDN. */
export async function GET(req: Request, { params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  return cachedJson(req, await getSnapshotCached(slug), SNAPSHOT_CACHE);
}
