import { getFeedCached, getFeedFresh } from "@/lib/feed";
import { fail, isEditor, json } from "@/lib/http";

export const dynamic = "force-dynamic";

const CACHE = "public, s-maxage=2, stale-while-revalidate=5";

export async function GET(req: Request, { params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const url = new URL(req.url);
  const since = Number(url.searchParams.get("since") ?? "0");
  if (!Number.isSafeInteger(since) || since < 0) return fail(400, "since deve ser um inteiro >= 0.");

  // Painel do editor: leitura sem cache (nem a de memória, nem a de CDN). Só vale com
  // token válido; sem ele, ?fresh=1 é ignorado e cai no caminho público (cacheado),
  // então o parâmetro não serve para amplificar carga no banco.
  if (url.searchParams.get("fresh") === "1" && isEditor(req)) {
    const feed = await getFeedFresh(slug, since, true);
    if (!feed) return fail(404, "Debate não encontrado.");
    return json(feed, 200, { "Cache-Control": "no-store" });
  }

  const r = await getFeedCached(slug, since);
  if (!r) return fail(404, "Debate não encontrado.");
  return new Response(r.body, {
    status: 200,
    headers: { "Content-Type": "application/json", "Cache-Control": CACHE },
  });
}
