import { isPlayerMode } from "@debate/shared";
import { query } from "@/lib/db";
import { DEBATE_COLS, rememberSlug, toDebate } from "@/lib/feed";
import { fail, json, readBody, requireEditor } from "@/lib/http";
import { SLUG_RE, optString, parseCandidates, parseGloboId, parseYoutubeId, validWatchUrl } from "@/lib/validate";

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
  const globoRaw = optString(body.globo_id, 300);
  if (globoRaw === "invalid") return fail(400, "globo_id inválido.");
  let globo_id: string | null = null;
  if (globoRaw) {
    globo_id = parseGloboId(globoRaw);
    if (!globo_id) return fail(400, "globo_id não parece um ID ou URL da Globo.");
  }
  let player_mode = "auto";
  if (body.player_mode !== undefined && body.player_mode !== null && body.player_mode !== "") {
    if (!isPlayerMode(body.player_mode)) return fail(400, "player_mode deve ser auto, globo, youtube ou none.");
    player_mode = body.player_mode;
  }
  const watch_url = optString(body.watch_url, 500);
  if (watch_url === "invalid") return fail(400, "watch_url deve ter até 500 caracteres.");
  if (typeof watch_url === "string" && !validWatchUrl(watch_url)) return fail(400, "watch_url deve ser uma URL https.");
  let source_url = optString(body.source_url, 2000);
  if (source_url === "invalid") return fail(400, "source_url inválido.");
  // Sem fonte informada, a página da Globo serve de fonte (como o EditorHome faz com o YouTube).
  if (!source_url && globo_id) source_url = `https://globoplay.globo.com/v/${globo_id}/`;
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
      `INSERT INTO debates (slug, title, youtube_id, globo_id, player_mode, watch_url, source_url, source_start_s, candidates, v2_live, v2_published)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, true, true) RETURNING ${DEBATE_COLS}`,
      [slug, title, youtube_id, globo_id, player_mode, watch_url ?? null, source_url ?? null, source_start_s, JSON.stringify(candidates)],
    );
    rememberSlug(slug);
    return json({ debate: toDebate(rows[0] as never) }, 201);
  } catch (e) {
    if ((e as { code?: string }).code === "23505") return fail(409, "Já existe um debate com esse slug.");
    throw e;
  }
}
