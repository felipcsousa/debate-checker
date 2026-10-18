import { getPublicDebateCached } from "@/lib/feed";
import { fail, json, readBody } from "@/lib/http";
import { recordVisitor } from "@/lib/presence";
import { VISITOR_ID_RE } from "@/lib/audience";
import { SLUG_RE } from "@/lib/validate";

export const runtime = "nodejs";

export async function POST(req: Request, { params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  if (!SLUG_RE.test(slug)) return fail(404, "Debate não encontrado.");
  // Heartbeats são JSON e só podem partir do próprio site, inclusive atrás do proxy.
  if (req.headers.get("sec-fetch-site") === "cross-site") return fail(403, "Origem inválida.");
  if (!req.headers.get("content-type")?.startsWith("application/json")) return fail(415, "Envie JSON.");
  if (Number(req.headers.get("content-length")) > 256) return fail(413, "Corpo muito grande.");
  const body = await readBody(req);
  if (typeof body?.visitorId !== "string" || !VISITOR_ID_RE.test(body.visitorId)) return fail(400, "Visitante inválido.");
  try {
    const debate = await getPublicDebateCached(slug);
    if (!debate) return fail(404, "Debate não encontrado.");
    if (debate.status === "ended" || debate.status === "stopping") return json({ count: 0, now: Date.now() });
    const count = await recordVisitor(debate.id, body.visitorId);
    return json({ count, now: Date.now() });
  } catch (error) {
    console.error("[presence] falha no heartbeat:", (error as Error).message);
    return fail(503, "Contagem temporariamente indisponível.");
  }
}
