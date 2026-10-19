import { json, fail } from "@/lib/http";
import { guard, jsonBody } from "@/lib/redacao-http";
import { updatePerson } from "@/lib/redes-editor";

export const dynamic = "force-dynamic";

/** Edita ou desativa (active: false) uma pessoa. Não há exclusão: a história das checagens fica. */
export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const who = await guard(req);
  if (who instanceof Response) return who;
  const id = (await params).id;
  if (!/^[a-z0-9][a-z0-9_-]{0,31}$/.test(id)) return fail(400, "id inválido.");
  const body = await jsonBody(req);
  if (body instanceof Response) return body;
  const r = await updatePerson(id, body);
  return r.ok ? json({ person: r.value }) : fail(r.status, r.error);
}
