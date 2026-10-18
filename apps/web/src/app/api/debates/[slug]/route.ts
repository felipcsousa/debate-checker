import type { DebateStatus } from "@debate/shared";
import { query } from "@/lib/db";
import { DEBATE_COLS, getDebateRowBySlug, toDebate } from "@/lib/feed";
import { fail, json, readBody, requireEditor } from "@/lib/http";
import { optString, parseCandidates, parseYoutubeId } from "@/lib/validate";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ slug: string }> };
const STATUSES: DebateStatus[] = ["idle", "live", "stopping", "ended"];

/** Debate completo (editor). */
export async function GET(req: Request, { params }: Ctx) {
  const denied = requireEditor(req);
  if (denied) return denied;
  const { slug } = await params;
  const debate = await getDebateRowBySlug(slug);
  if (!debate) return fail(404, "Debate não encontrado.");
  return json({ debate, now: new Date().toISOString() });
}

/** Atualiza campos do debate (editor). Só atualiza o que vier no corpo. */
export async function PATCH(req: Request, { params }: Ctx) {
  const denied = requireEditor(req);
  if (denied) return denied;
  const { slug } = await params;
  const current = await getDebateRowBySlug(slug);
  if (!current) return fail(404, "Debate não encontrado.");
  const body = await readBody(req);
  if (!body) return fail(400, "Corpo JSON inválido.");

  const sets: string[] = [];
  const vals: unknown[] = [];
  const add = (col: string, val: unknown, cast = "") => {
    vals.push(val);
    sets.push(`${col} = $${vals.length}${cast}`);
  };
  let nextSource = current.source_url;

  if (body.title !== undefined) {
    const t = typeof body.title === "string" ? body.title.trim() : "";
    if (!t || t.length > 200) return fail(400, "title inválido.");
    add("title", t);
  }
  if (body.youtube_id !== undefined) {
    const raw = optString(body.youtube_id, 300);
    if (raw === "invalid") return fail(400, "youtube_id inválido.");
    if (raw === null || raw === undefined) add("youtube_id", null);
    else {
      const id = parseYoutubeId(raw);
      if (!id) return fail(400, "youtube_id não parece um ID ou URL do YouTube.");
      add("youtube_id", id);
    }
  }
  if (body.source_url !== undefined) {
    const raw = optString(body.source_url, 2000);
    if (raw === "invalid") return fail(400, "source_url inválido.");
    nextSource = raw ?? null;
    add("source_url", nextSource);
  }
  if (body.source_start_s !== undefined) {
    const n = Number(body.source_start_s);
    if (!Number.isInteger(n) || n < 0) return fail(400, "source_start_s deve ser inteiro >= 0.");
    add("source_start_s", n);
  }
  if (body.starts_at !== undefined) {
    if (body.starts_at === null || body.starts_at === "") add("starts_at", null);
    else {
      const t = typeof body.starts_at === "string" ? Date.parse(body.starts_at) : NaN;
      if (!Number.isFinite(t)) return fail(400, "starts_at inválido (use data ISO).");
      add("starts_at", new Date(t).toISOString());
    }
  }
  if (body.offset_s !== undefined) {
    const n = Number(body.offset_s);
    if (!Number.isFinite(n) || Math.abs(n) > 86_400) return fail(400, "offset_s inválido.");
    add("offset_s", Math.round(n * 100) / 100);
  }
  if (body.candidates !== undefined) {
    const c = parseCandidates(body.candidates);
    if (typeof c === "string") return fail(400, c);
    add("candidates", JSON.stringify(c), "::jsonb");
  }
  if (body.status !== undefined) {
    if (typeof body.status !== "string" || !STATUSES.includes(body.status as DebateStatus)) {
      return fail(400, "status deve ser idle, live, stopping ou ended.");
    }
    if (body.status === "live" && !nextSource) return fail(400, "Defina o source_url antes de iniciar.");
    add("status", body.status);
  }
  if (sets.length === 0) return fail(400, "Nada para atualizar.");

  vals.push(current.id);
  const rows = await query(
    `UPDATE debates SET ${sets.join(", ")} WHERE id = $${vals.length} RETURNING ${DEBATE_COLS}`,
    vals,
  );
  return json({ debate: toDebate(rows[0] as never) });
}
