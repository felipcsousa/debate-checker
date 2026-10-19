import { json, fail } from "@/lib/http";
import { badId, guard, parseId } from "@/lib/redacao-http";
import { retryPost } from "@/lib/redes-editor";

export const dynamic = "force-dynamic";

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const who = await guard(req);
  if (who instanceof Response) return who;
  const id = parseId((await params).id);
  if (id === null) return badId();
  const r = await retryPost(id);
  return r.ok ? json({ post: r.value }) : fail(r.status, r.error);
}
