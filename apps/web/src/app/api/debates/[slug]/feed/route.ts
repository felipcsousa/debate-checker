import { getFeedFresh } from "@/lib/feed";
import { fail, json, requireEditor } from "@/lib/http";

export const dynamic = "force-dynamic";

/**
 * Feed incremental do painel do editor, sem cache (nem em memória, nem na CDN).
 * O site público lê /f/<slug>/live.js e /f/<slug>/snapshot.js.
 */
export async function GET(req: Request, { params }: { params: Promise<{ slug: string }> }) {
  const denied = requireEditor(req);
  if (denied) return denied;
  const { slug } = await params;
  const since = Number(new URL(req.url).searchParams.get("since") ?? "0");
  if (!Number.isSafeInteger(since) || since < 0) return fail(400, "since deve ser um inteiro >= 0.");
  const feed = await getFeedFresh(slug, since, true);
  if (!feed) return fail(404, "Debate não encontrado.");
  return json(feed, 200, { "Cache-Control": "no-store" });
}
