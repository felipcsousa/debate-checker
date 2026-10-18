import type { Verdict } from "@debate/shared";
import { query } from "@/lib/db";
import { CLAIM_COLS, getDebateRowBySlug } from "@/lib/feed";
import { fail, json, readBody, requireEditor } from "@/lib/http";

export const dynamic = "force-dynamic";

const VERDICTS: Verdict[] = ["verdadeiro", "falso", "impreciso", "enganoso", "sem_dados"];

/** Oculta/mostra ou edita veredito e explicação de uma checagem (marca edited_by_editor). */
export async function PATCH(req: Request, { params }: { params: Promise<{ slug: string; id: string }> }) {
  const denied = requireEditor(req);
  if (denied) return denied;
  const { slug, id } = await params;
  const claimId = Number(id);
  if (!Number.isSafeInteger(claimId)) return fail(400, "id inválido.");
  const debate = await getDebateRowBySlug(slug);
  if (!debate) return fail(404, "Debate não encontrado.");
  const body = await readBody(req);
  if (!body) return fail(400, "Corpo JSON inválido.");

  const existing = await query<{ verdict: string | null }>(
    `SELECT verdict FROM claims WHERE id = $1 AND debate_id = $2`,
    [claimId, debate.id],
  );
  if (!existing[0]) return fail(404, "Checagem não encontrada.");

  const sets: string[] = ["edited_by_editor = true"];
  const vals: unknown[] = [];
  const add = (col: string, val: unknown) => {
    vals.push(val);
    sets.push(`${col} = $${vals.length}`);
  };

  let nextVerdict = existing[0].verdict;
  if (body.verdict !== undefined) {
    if (typeof body.verdict !== "string" || !VERDICTS.includes(body.verdict as Verdict)) {
      return fail(400, "verdict inválido.");
    }
    nextVerdict = body.verdict;
    add("verdict", body.verdict);
  }
  if (body.explanation !== undefined) {
    if (typeof body.explanation !== "string" || body.explanation.length > 4000) return fail(400, "explanation inválida.");
    add("explanation", body.explanation.trim());
  }
  if (body.status !== undefined) {
    if (body.status !== "hidden" && body.status !== "done") return fail(400, "status deve ser 'hidden' ou 'done'.");
    if (body.status === "done" && !nextVerdict) return fail(400, "Defina um veredito antes de mostrar a checagem.");
    add("status", body.status);
  }

  vals.push(claimId, debate.id);
  const rows = await query(
    `UPDATE claims SET ${sets.join(", ")} WHERE id = $${vals.length - 1} AND debate_id = $${vals.length} RETURNING ${CLAIM_COLS}`,
    vals,
  );
  return json({ claim: rows[0] });
}
