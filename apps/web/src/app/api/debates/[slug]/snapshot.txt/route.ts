import { getSnapshotCached } from "@/lib/feed";
import { SNAPSHOT_CACHE, TXT_CONTENT_TYPE, cachedJson } from "@/lib/http";

export const dynamic = "force-dynamic";

/** Igual a /snapshot, com extensão .txt para a Cloudflare cachear (ver TXT_CONTENT_TYPE). */
export async function GET(req: Request, { params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  return cachedJson(req, await getSnapshotCached(slug), SNAPSHOT_CACHE, TXT_CONTENT_TYPE);
}
