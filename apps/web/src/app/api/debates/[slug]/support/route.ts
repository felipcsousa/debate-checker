import { VISITOR_ID_RE } from "@/lib/audience";
import { getPublicDebateCached } from "@/lib/feed";
import { clientIp, fail, json, readBody } from "@/lib/http";
import { allowRate } from "@/lib/ratelimit";
import { castSupport, getSupport, supportOptions } from "@/lib/support";
import { SLUG_RE } from "@/lib/validate";

export const runtime = "nodejs";

type Ctx = { params: Promise<{ slug: string }> };

export async function GET(req: Request, { params }: Ctx) {
  const { slug } = await params;
  if (!SLUG_RE.test(slug)) return fail(404, "Debate não encontrado.");
  const visitorId = new URL(req.url).searchParams.get("visitorId")?.toLowerCase();
  if (visitorId !== undefined && !VISITOR_ID_RE.test(visitorId)) return fail(400, "Visitante inválido.");
  try {
    const debate = await getPublicDebateCached(slug);
    if (!debate) return fail(404, "Debate não encontrado.");
    return json(await getSupport(debate.id, supportOptions(debate.candidates), visitorId));
  } catch (error) {
    console.error("[support] falha na leitura:", (error as Error).message);
    return fail(503, "Torcida temporariamente indisponível.");
  }
}

export async function POST(req: Request, { params }: Ctx) {
  const { slug } = await params;
  if (!SLUG_RE.test(slug)) return fail(404, "Debate não encontrado.");
  if (req.headers.get("sec-fetch-site") === "cross-site") return fail(403, "Origem inválida.");
  if (!req.headers.get("content-type")?.startsWith("application/json")) return fail(415, "Envie JSON.");
  if (Number(req.headers.get("content-length")) > 256) return fail(413, "Corpo muito grande.");
  const body = await readBody(req, 256);
  if (typeof body?.visitorId !== "string" || !VISITOR_ID_RE.test(body.visitorId)) return fail(400, "Visitante inválido.");
  const visitorId = body.visitorId.toLowerCase();
  if (body.choice !== null && typeof body.choice !== "string") return fail(400, "Opção inválida.");
  const choice: string | null = body.choice;
  try {
    const debate = await getPublicDebateCached(slug);
    if (!debate) return fail(404, "Debate não encontrado.");
    const options = supportOptions(debate.candidates);
    if (choice !== null && !options.includes(choice)) return fail(400, "Opção inválida.");
    if (debate.status !== "idle" && debate.status !== "live") return fail(409, "Debate encerrado.");
    const ip = clientIp(req);
    if ((ip && !(await allowRate(`support:ip:${ip}`, 20, 60))) || !(await allowRate(`support:v:${visitorId}`, 10, 60))) {
      return fail(429, "Muitas requisições.");
    }
    return json(await castSupport(debate.id, options, visitorId, choice));
  } catch (error) {
    console.error("[support] falha no voto:", (error as Error).message);
    return fail(503, "Torcida temporariamente indisponível.");
  }
}
