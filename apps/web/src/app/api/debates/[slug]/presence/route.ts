import { getPublicDebateCached } from "@/lib/feed";
import { fail, json, readBody } from "@/lib/http";
import { allowHeartbeat, recordVisitor, removeVisitor } from "@/lib/presence";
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
  // Atrás da Cloudflare o IP real vem em cf-connecting-ip; senão, o primeiro do x-forwarded-for.
  const ip = req.headers.get("cf-connecting-ip")?.trim() || req.headers.get("x-forwarded-for")?.split(",")[0].trim() || null;
  try {
    if (!(await allowHeartbeat(ip))) return fail(429, "Muitas requisições.");
    const debate = await getPublicDebateCached(slug);
    if (!debate) return fail(404, "Debate não encontrado.");
    // Saída imediata (pagehide do cliente); sem corpo, o navegador ignora a resposta.
    if (body.leave === true) {
      await removeVisitor(debate.id, body.visitorId);
      return new Response(null, { status: 204, headers: { "Cache-Control": "no-store" } });
    }
    if (debate.status === "ended" || debate.status === "stopping") return json({ count: 0, now: Date.now() });
    const count = await recordVisitor(debate.id, body.visitorId);
    return json({ count, now: Date.now() });
  } catch (error) {
    console.error("[presence] falha no heartbeat:", (error as Error).message);
    return fail(503, "Contagem temporariamente indisponível.");
  }
}
