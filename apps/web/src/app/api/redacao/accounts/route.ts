import { json, fail } from "@/lib/http";
import { guard, jsonBody } from "@/lib/redacao-http";
import { createAccount, listAccounts } from "@/lib/redes-editor";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const who = await guard(req);
  if (who instanceof Response) return who;
  return json({ accounts: await listAccounts() });
}

export async function POST(req: Request) {
  const who = await guard(req);
  if (who instanceof Response) return who;
  const body = await jsonBody(req);
  if (body instanceof Response) return body;
  const r = await createAccount(body);
  return r.ok ? json({ account: r.value }, 201) : fail(r.status, r.error);
}
