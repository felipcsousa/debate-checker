import { query } from "@/lib/db";
import { DEBATE_COLS, rememberSlug, toDebate } from "@/lib/feed";
import { fail, json, readBody, requireEditor } from "@/lib/http";
import { SLUG_RE, optString, parseCandidates, parseYoutubeId } from "@/lib/validate";

export const dynamic = "force-dynamic";

/** Lista de debates (editor). */
export async function GET(req: Request) {
  const denied = requireEditor(req);
  if (denied) return denied;
  const rows = await query(`SELECT ${DEBATE_COLS} FROM debates ORDER BY created_at DESC`);
  return json({ debates: rows.map((r) => toDebate(r as never)) });
}

/** Cria debate (editor). */
export async function POST(req: Request) {
  const denied = requireEditor(req);
  if (denied) return denied;
  const body = await readBody(req);
  if (!body) return fail(400, "Corpo JSON inválido.");

  const slug = typeof body.slug === "string" ? body.slug.trim() : "";
  if (!SLUG_RE.test(slug)) return fail(400, "slug inválido (minúsculas, números e hífens).");
  const title = typeof body.title === "string" ? body.title.trim() : "";
  if (!title || title.length > 200) return fail(400, "title é obrigatório (até 200 caracteres).");

  const ytRaw = optString(body.youtube_id, 300);
  if (ytRaw === "invalid") return fail(400, "youtube_id inválido.");
  let youtube_id: string | null = null;
  if (ytRaw) {
    youtube_id = parseYoutubeId(ytRaw);
    if (!youtube_id) return fail(400, "youtube_id não parece um ID ou URL do YouTube.");
  }
  const source_url = optString(body.source_url, 2000);
  if (source_url === "invalid") return fail(400, "source_url inválido.");
  if (typeof source_url === "string" && !/^https?:\/\/[^\s]+$/i.test(source_url)) return fail(400, "source_url deve ser uma URL http(s).");

  let source_start_s = 0;
  if (body.source_start_s !== undefined && body.source_start_s !== null && body.source_start_s !== "") {
    source_start_s = Number(body.source_start_s);
    if (!Number.isInteger(source_start_s) || source_start_s < 0) return fail(400, "source_start_s deve ser inteiro >= 0.");
  }

  const candidates = parseCandidates(body.candidates);
  if (typeof candidates === "string") return fail(400, candidates);

  try {
    const rows = await query(
      `INSERT INTO debates (slug, title, youtube_id, source_url, source_start_s, candidates)
       VALUES ($1, $2, $3, $4, $5, $6::jsonb) RETURNING ${DEBATE_COLS}`,
      [slug, title, youtube_id, source_url ?? null, source_start_s, JSON.stringify(candidates)],
    );
    rememberSlug(slug);
    return json({ debate: toDebate(rows[0] as never) }, 201);
  } catch (e) {
    if ((e as { code?: string }).code === "23505") return fail(409, "Já existe um debate com esse slug.");
    throw e;
  }
}
