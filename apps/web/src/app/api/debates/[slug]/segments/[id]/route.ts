import { query } from "@/lib/db";
import { EDITOR_SEGMENT_COLS, getDebateRowBySlug } from "@/lib/feed";
import { fail, json, readBody, requireEditor } from "@/lib/http";
import { validPerson } from "@/lib/validate";

export const dynamic = "force-dynamic";

/** Define (ou limpa, com null) o falante de um segmento, vencendo o mapa de rótulos. */
export async function PATCH(req: Request, { params }: { params: Promise<{ slug: string; id: string }> }) {
  const denied = requireEditor(req);
  if (denied) return denied;
  const { slug, id } = await params;
  const segId = Number(id);
  if (!Number.isSafeInteger(segId)) return fail(400, "id inválido.");
  const debate = await getDebateRowBySlug(slug);
  if (!debate) return fail(404, "Debate não encontrado.");
  const body = await readBody(req);
  if (!body || !("speaker_override" in body)) return fail(400, "Informe speaker_override (string ou null).");

  const v = body.speaker_override;
  if (v !== null && (typeof v !== "string" || !validPerson(v, debate.candidates))) {
    return fail(400, "speaker_override deve ser id de candidato, 'mediador', 'outro' ou null.");
  }

  const rows = await query(
    `UPDATE segments SET speaker_override = $1 WHERE id = $2 AND debate_id = $3 RETURNING ${EDITOR_SEGMENT_COLS}`,
    [v, segId, debate.id],
  );
  if (!rows[0]) return fail(404, "Segmento não encontrado.");
  return json({ segment: rows[0] });
}
