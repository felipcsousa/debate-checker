import { json, fail } from "@/lib/http";
import { createEditor, listEditors, requireChief } from "@/lib/editors";
import { guard, jsonBody } from "@/lib/redacao-http";

export const dynamic = "force-dynamic";

/** Equipe: só para o chefe. O token de um editor novo aparece uma única vez, na resposta do POST. */
export async function GET(req: Request) {
  const who = await guard(req);
  if (who instanceof Response) return who;
  const denied = requireChief(who);
  if (denied) return denied;
  return json({ editors: await listEditors() });
}

export async function POST(req: Request) {
  const who = await guard(req);
  if (who instanceof Response) return who;
  const denied = requireChief(who);
  if (denied) return denied;
  const body = await jsonBody(req);
  if (body instanceof Response) return body;
  const r = await createEditor(body.name, body.role);
  return r.ok ? json({ editor: r.editor, token: r.token }, 201) : fail(r.status, r.error);
}
