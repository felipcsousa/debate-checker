import { query } from "@/lib/db";
import { EDITOR_SEGMENT_COLS, getDebateRowBySlug } from "@/lib/feed";
import { fail, json, readBody, requireEditor } from "@/lib/http";
import { validPerson } from "@/lib/validate";

export const dynamic = "force-dynamic";

/**
 * Define (ou limpa, com null) o falante de um segmento, vencendo o mapa de rótulos.
 * Com `{ reanalyze: true }`, devolve a fala para a fila de análise: a varredura do worker (a cada 15 s) extrai
 * de novo as afirmações e as manda para checagem. Só vale com o debate ao vivo e para falas sem afirmações
 * (o worker não reextrai segmento que já tem afirmações).
 */
export async function PATCH(req: Request, { params }: { params: Promise<{ slug: string; id: string }> }) {
  const denied = requireEditor(req);
  if (denied) return denied;
  const { slug, id } = await params;
  const segId = Number(id);
  if (!Number.isSafeInteger(segId)) return fail(400, "id inválido.");
  const debate = await getDebateRowBySlug(slug);
  if (!debate) return fail(404, "Debate não encontrado.");
  const body = await readBody(req);

  if (body && body.reanalyze === true) {
    if (debate.status !== "live") return fail(409, "Só funciona com o debate ao vivo (o worker precisa estar rodando).");
    const rows = await query(
      `UPDATE segments SET analysis_status = 'pending'
        WHERE id = $1 AND debate_id = $2 AND analysis_status <> 'pending'
          AND NOT EXISTS (SELECT 1 FROM claims WHERE segment_id = segments.id)
        RETURNING ${EDITOR_SEGMENT_COLS}`,
      [segId, debate.id],
    );
    if (rows[0]) return json({ segment: rows[0] });
    const cur = await query<{ analysis_status: string; has_claims: boolean }>(
      `SELECT analysis_status, EXISTS (SELECT 1 FROM claims WHERE segment_id = segments.id) AS has_claims
         FROM segments WHERE id = $1 AND debate_id = $2`,
      [segId, debate.id],
    );
    if (!cur[0]) return fail(404, "Segmento não encontrado.");
    if (cur[0].has_claims) return fail(409, "Esta fala já tem afirmações; o worker não reextrai.");
    return fail(409, "Esta fala já está na fila de análise.");
  }

  if (!body || !("speaker_override" in body)) return fail(400, "Informe speaker_override (string ou null) ou reanalyze: true.");

  const v = body.speaker_override;
  if (v !== null && (typeof v !== "string" || !validPerson(v, debate.candidates))) {
    return fail(400, "speaker_override deve ser id de candidato, 'mediador', 'jornalista', 'eleitor', 'outro' ou null.");
  }

  const rows = await query(
    `UPDATE segments SET speaker_override = $1 WHERE id = $2 AND debate_id = $3 RETURNING ${EDITOR_SEGMENT_COLS}`,
    [v, segId, debate.id],
  );
  if (!rows[0]) return fail(404, "Segmento não encontrado.");
  return json({ segment: rows[0] });
}
