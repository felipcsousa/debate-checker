import { json, fail } from "@/lib/http";
import { badId, guard, jsonBody, parseId } from "@/lib/redacao-http";
import { updateAccount } from "@/lib/redes-editor";

export const dynamic = "force-dynamic";

export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const who = await guard(req);
  if (who instanceof Response) return who;
  const id = parseId((await params).id);
  if (id === null) return badId();
  const body = await jsonBody(req);
  if (body instanceof Response) return body;
  const r = await updateAccount(id, body);
  return r.ok ? json({ account: r.value }) : fail(r.status, r.error);
}
