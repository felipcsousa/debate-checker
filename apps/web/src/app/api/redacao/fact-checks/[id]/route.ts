import { fail, json } from "@/lib/http";
import { badId, guard, jsonBody, parseId } from "@/lib/redacao-http";
import { applyAction, getDetail } from "@/lib/factchecks-editor";
import { isFactAction } from "@/lib/factcheck-flow";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

export async function GET(req: Request, { params }: Ctx) {
  const who = await guard(req);
  if (who instanceof Response) return who;
  const id = parseId((await params).id);
  if (id === null) return badId();
  const detail = await getDetail(id);
  return detail ? json(detail) : fail(404, "Checagem não encontrada.");
}

/**
 * Salva campos (action "edit", o padrão) ou faz uma transição:
 * assign, unassign, submit, return, publish, correct, discard, reopen, recheck, note.
 * Nas ações edit, submit, return, publish e correct o corpo leva `base` (o `editorial_hash` lido). Se outra pessoa
 * mudou algo editorial antes, a resposta é 409 com a versão atual em `current`; mudança só do worker não conta.
 */
export async function PATCH(req: Request, { params }: Ctx) {
  const who = await guard(req);
  if (who instanceof Response) return who;
  const id = parseId((await params).id);
  if (id === null) return badId();
  const body = await jsonBody(req);
  if (body instanceof Response) return body;
  const action = body.action ?? "edit";
  if (!isFactAction(action)) return fail(400, "action inválida.");
  const res = await applyAction(id, action, who, body);
  if (!res.ok) return json({ error: res.error, current: res.current ?? null }, res.status);
  return json(res.detail);
}
