import { fail, json } from "@/lib/http";
import { badId, guard, jsonBody, parseId } from "@/lib/redacao-http";
import { mergeFactChecks } from "@/lib/factchecks-editor";

export const dynamic = "force-dynamic";

/**
 * Junta esta checagem à `into`: move as ocorrências, descarta esta e registra o evento `merged` nas duas.
 * O corpo leva `base` (o `editorial_hash` desta checagem que o editor viu): se mudou, 409 com a versão atual em `current`.
 */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const who = await guard(req);
  if (who instanceof Response) return who;
  const id = parseId((await params).id);
  if (id === null) return badId();
  const body = await jsonBody(req);
  if (body instanceof Response) return body;
  const into = typeof body.into === "number" ? body.into : Number(body.into);
  if (!Number.isSafeInteger(into) || into <= 0 || into > 2147483647) return fail(400, "Informe a checagem de destino (into).");
  const res = await mergeFactChecks(id, into, who, body);
  if (!res.ok) return json({ error: res.error, current: res.current ?? null }, res.status);
  return json(res.detail);
}
