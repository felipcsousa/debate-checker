import { json, fail } from "@/lib/http";
import { guard, jsonBody } from "@/lib/redacao-http";
import { createPerson, listPeople } from "@/lib/redes-editor";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const who = await guard(req);
  if (who instanceof Response) return who;
  return json({ people: await listPeople() });
}

export async function POST(req: Request) {
  const who = await guard(req);
  if (who instanceof Response) return who;
  const body = await jsonBody(req);
  if (body instanceof Response) return body;
  const r = await createPerson(body);
  return r.ok ? json({ person: r.value }, 201) : fail(r.status, r.error);
}
