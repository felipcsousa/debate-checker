import { getPublicDebateCached } from "@/lib/feed";
import { fail, json, readBody } from "@/lib/http";
import { addMessage } from "@/lib/chat";
import { claimPix, fetchPixMessage, livepixConfigured, pixNick, pixText, releasePix, targetDebateSlug, webhookSecretOk } from "@/lib/livepix";

export const runtime = "nodejs";

const OBJECT_ID_RE = /^[a-f0-9]{24}$/i;

/**
 * Webhook do LivePix (URL cadastrada com ?secret=LIVEPIX_WEBHOOK_SECRET). O corpo só traz ids:
 * a mensagem é lida na API e entra no chat do debate com o valor. 200 encerra; erro faz o
 * LivePix reenviar (a cada 10 min por 24 h), e o id reservado evita duplicar.
 */
export async function POST(req: Request) {
  if (!livepixConfigured()) return fail(503, "LivePix não configurado.");
  if (!webhookSecretOk(new URL(req.url).searchParams.get("secret"))) return fail(401, "Não autorizado.");
  const body = await readBody(req, 4096);
  const resource = body?.resource as Record<string, unknown> | undefined;
  if (!body || !resource) return fail(400, "Corpo inválido.");
  if (body.clientId !== process.env.LIVEPIX_CLIENT_ID) return fail(403, "Cliente inválido.");
  if (body.event !== "new" || resource.type !== "message") return json({ ok: true, ignored: true });
  const id = resource.id;
  if (typeof id !== "string" || !OBJECT_ID_RE.test(id)) return fail(400, "Mensagem inválida.");

  try {
    if (!(await claimPix(id))) return json({ ok: true, duplicate: true });
    try {
      const pix = await fetchPixMessage(id);
      // 404 logo após o aviso pode ser atraso da API: erro faz o LivePix reenviar
      if (!pix) throw new Error(`mensagem ${id} não encontrada`);
      const slug = await targetDebateSlug();
      const debate = slug ? await getPublicDebateCached(slug) : null;
      if (!debate || (debate.status !== "live" && debate.status !== "idle")) {
        console.warn("[livepix] sem debate aberto para a mensagem", id);
        return json({ ok: true, ignored: true });
      }
      const message = await addMessage(debate.id, pixNick(pix.username), pixText(pix), { amount: pix.amount, currency: pix.currency });
      return json({ ok: true, id: message.id });
    } catch (error) {
      await releasePix(id).catch(() => {});
      throw error;
    }
  } catch (error) {
    console.error("[livepix] falha no webhook:", (error as Error).message);
    return fail(503, "Indisponível.");
  }
}
