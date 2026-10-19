import { json, fail } from "@/lib/http";
import { requireChief, updateEditor } from "@/lib/editors";
import { badId, guard, jsonBody, parseId } from "@/lib/redacao-http";

export const dynamic = "force-dynamic";

/** Desativa/reativa, muda o papel ou gera um token novo (rotate: true, mostrado uma vez). Só o chefe. */
export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const who = await guard(req);
  if (who instanceof Response) return who;
  const denied = requireChief(who);
  if (denied) return denied;
  const id = parseId((await params).id);
  if (id === null) return badId();
  const body = await jsonBody(req);
  if (body instanceof Response) return body;
  const r = await updateEditor(id, body, who.name);
  return r.ok ? json({ editor: r.editor, token: r.token ?? null }) : fail(r.status, r.error);
}
