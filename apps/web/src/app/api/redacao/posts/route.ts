import { json, fail } from "@/lib/http";
import { guard, jsonBody } from "@/lib/redacao-http";
import { listPosts, submitPost } from "@/lib/redes-editor";

export const dynamic = "force-dynamic";

const STATUSES = ["new", "fetching", "transcribing", "extracting", "done", "error", "ignored"];

export async function GET(req: Request) {
  const who = await guard(req);
  if (who instanceof Response) return who;
  const sp = new URL(req.url).searchParams;
  const status = sp.get("status");
  const limit = Number(sp.get("limit"));
  return json({
    posts: await listPosts({
      status: status && STATUSES.includes(status) ? status : undefined,
      limit: Number.isFinite(limit) && limit > 0 ? limit : 40,
    }),
  });
}

/** Envio de post por link (url, person_id e texto opcional). */
export async function POST(req: Request) {
  const who = await guard(req);
  if (who instanceof Response) return who;
  const body = await jsonBody(req);
  if (body instanceof Response) return body;
  const r = await submitPost(body, who);
  return r.ok ? json(r.value, r.value.existing ? 200 : 201) : fail(r.status, r.error);
}
