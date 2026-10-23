import { isDebateStatus, isPlayerMode } from "@debate/shared";
import { query } from "@/lib/db";
import { DEBATE_COLS, getDebateRowBySlug, toDebate } from "@/lib/feed";
import { fail, json, readBody, requireEditor } from "@/lib/http";
import { optString, parseCandidates, parseGloboId, parseYoutubeId, validWatchUrl } from "@/lib/validate";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ slug: string }> };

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
  if (body.globo_id !== undefined) {
    const raw = optString(body.globo_id, 300);
    if (raw === "invalid") return fail(400, "globo_id inválido.");
    if (raw === null || raw === undefined) add("globo_id", null);
    else {
      const id = parseGloboId(raw);
      if (!id) return fail(400, "globo_id não parece um ID ou URL da Globo.");
      add("globo_id", id);
    }
  }
  if (body.player_mode !== undefined) {
    if (!isPlayerMode(body.player_mode)) return fail(400, "player_mode deve ser auto, globo, youtube ou none.");
    add("player_mode", body.player_mode);
  }
  if (body.watch_url !== undefined) {
    const raw = optString(body.watch_url, 500);
    if (raw === "invalid") return fail(400, "watch_url deve ter até 500 caracteres.");
    // Só valida valor novo: o formulário reenvia o watch_url atual a cada salvamento.
    if (typeof raw === "string" && raw !== current.watch_url && !validWatchUrl(raw)) {
      return fail(400, "watch_url deve ser uma URL https.");
    }
    add("watch_url", raw ?? null);
  }
  if (body.source_url !== undefined) {
    const raw = optString(body.source_url, 2000);
    if (raw === "invalid") return fail(400, "source_url inválido.");
    // Só valida valor novo: o formulário reenvia o source_url atual a cada salvamento.
    if (typeof raw === "string" && raw !== current.source_url && !/^https?:\/\/[^\s]+$/i.test(raw)) {
      return fail(400, "source_url deve ser uma URL http(s).");
    }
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
    if (!isDebateStatus(body.status)) {
      return fail(400, "status deve ser idle, live, stopping ou ended.");
    }
    if (body.status === "live" && !nextSource) return fail(400, "Defina o source_url antes de iniciar.");
    add("status", body.status);
  }
  if (body.format_hint !== undefined) {
    // Formato do debate em texto livre (dica para a rubrica da v2); vazio limpa.
    const hint = optString(body.format_hint, 2000);
    if (hint === "invalid") return fail(400, "format_hint deve ser texto de até 2000 caracteres.");
    add("format_hint", hint ?? null);
  }
  for (const col of ["v2_live", "v2_published"] as const) {
    if (body[col] === undefined) continue;
    if (typeof body[col] !== "boolean") return fail(400, `${col} deve ser verdadeiro ou falso.`);
    add(col, body[col]);
  }
  if (sets.length === 0) return fail(400, "Nada para atualizar.");

  vals.push(current.id);
  const rows = await query(
    `UPDATE debates SET ${sets.join(", ")} WHERE id = $${vals.length} RETURNING ${DEBATE_COLS}`,
    vals,
  );
  return json({ debate: toDebate(rows[0] as never) });
}
