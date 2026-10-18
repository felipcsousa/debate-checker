import { getPublicDebateCached } from "@/lib/feed";
import { fail, json, readBody, requireEditor, clientIp } from "@/lib/http";
import { allowRate } from "@/lib/ratelimit";
import { VISITOR_ID_RE } from "@/lib/audience";
import { SLUG_RE } from "@/lib/validate";
import { checkText } from "@/lib/profanity";
import { addMessage, cleanNick, cleanText, deleteMessage, isRepeat, markSent, readChat, retryAfterS } from "@/lib/chat";

export const runtime = "nodejs";

type Ctx = { params: Promise<{ slug: string }> };

const isOpen = (status: string) => status === "idle" || status === "live";
const BLOCKED_MESSAGE = "Mensagem bloqueada pelo filtro.";

export async function GET(req: Request, { params }: Ctx) {
  const { slug } = await params;
  if (!SLUG_RE.test(slug)) return fail(404, "Debate não encontrado.");
  const afterParam = Number(new URL(req.url).searchParams.get("after"));
  const after = Number.isSafeInteger(afterParam) && afterParam > 0 ? afterParam : 0;
  try {
    const debate = await getPublicDebateCached(slug);
    if (!debate) return fail(404, "Debate não encontrado.");
    const { messages, deleted } = await readChat(debate.id, after);
    return json({ messages, deleted, open: isOpen(debate.status) });
  } catch (error) {
    console.error("[chat] falha na leitura:", (error as Error).message);
    return fail(503, "Chat temporariamente indisponível.");
  }
}

export async function POST(req: Request, { params }: Ctx) {
  const { slug } = await params;
  if (!SLUG_RE.test(slug)) return fail(404, "Debate não encontrado.");
  // Só o próprio site, em JSON, com corpo pequeno.
  if (req.headers.get("sec-fetch-site") === "cross-site") return fail(403, "Origem inválida.");
  if (!req.headers.get("content-type")?.startsWith("application/json")) return fail(415, "Envie JSON.");
  if (Number(req.headers.get("content-length")) > 1024) return fail(413, "Corpo muito grande.");
  const body = await readBody(req, 1024);
  if (typeof body?.visitorId !== "string" || !VISITOR_ID_RE.test(body.visitorId)) return fail(400, "Visitante inválido.");
  const visitorId = body.visitorId.toLowerCase();

  const nick = cleanNick(body.nick);
  if (!nick.ok) return json({ error: nick.error, reason: "nick" }, 400);
  const text = cleanText(body.text);
  if (!text.ok) return json({ error: text.error, reason: "text" }, 400);
  if (!checkText(nick.value).ok || !checkText(text.value).ok) return json({ error: BLOCKED_MESSAGE, reason: "blocked" }, 400);

  try {
    const debate = await getPublicDebateCached(slug);
    if (!debate) return fail(404, "Debate não encontrado.");
    if (!isOpen(debate.status)) return fail(409, "Debate encerrado.");

    const ip = clientIp(req);
    if (!(await allowRate(`chat:v:${visitorId}`, 1, 3))) {
      const wait = retryAfterS(3);
      return json({ error: "Calma, aguarde um instante para enviar de novo.", retryAfterS: wait }, 429, { "Retry-After": String(wait) });
    }
    if (ip && !(await allowRate(`chat:ip:${ip}`, 30, 60))) {
      const wait = retryAfterS(60);
      return json({ error: "Muitas mensagens deste endereço. Tente novamente em instantes.", retryAfterS: wait }, 429, {
        "Retry-After": String(wait),
      });
    }
    if (await isRepeat(debate.id, visitorId, text.value)) return json({ error: "Mensagem repetida.", reason: "text" }, 400);

    const message = await addMessage(debate.id, nick.value, text.value);
    await markSent(debate.id, visitorId, text.value).catch(() => {});
    return json({ message });
  } catch (error) {
    console.error("[chat] falha ao enviar:", (error as Error).message);
    return fail(503, "Chat temporariamente indisponível.");
  }
}

export async function DELETE(req: Request, { params }: Ctx) {
  const denied = requireEditor(req);
  if (denied) return denied;
  const { slug } = await params;
  if (!SLUG_RE.test(slug)) return fail(404, "Debate não encontrado.");
  const id = Number(new URL(req.url).searchParams.get("id"));
  if (!Number.isSafeInteger(id) || id < 1) return fail(400, "Mensagem inválida.");
  try {
    const debate = await getPublicDebateCached(slug);
    if (!debate) return fail(404, "Debate não encontrado.");
    await deleteMessage(debate.id, id);
    return new Response(null, { status: 204, headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    console.error("[chat] falha ao apagar:", (error as Error).message);
    return fail(503, "Chat temporariamente indisponível.");
  }
}
