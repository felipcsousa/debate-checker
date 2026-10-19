import type { SpeakerMapEntry } from "@debate/shared";
import { query } from "@/lib/db";
import { getDebateRowBySlug } from "@/lib/feed";
import { fail, json, readBody, requireEditor } from "@/lib/http";
import { validPerson } from "@/lib/validate";

export const dynamic = "force-dynamic";

/** Mapeia um rótulo do diarizador para uma pessoa (editor sempre vence a IA). */
export async function PUT(req: Request, { params }: { params: Promise<{ slug: string }> }) {
  const denied = requireEditor(req);
  if (denied) return denied;
  const { slug } = await params;
  const debate = await getDebateRowBySlug(slug);
  if (!debate) return fail(404, "Debate não encontrado.");
  const body = await readBody(req);
  if (!body) return fail(400, "Corpo JSON inválido.");

  const label = typeof body.label === "string" ? body.label.trim() : "";
  const person = typeof body.person === "string" ? body.person.trim() : "";
  if (!label || label.length > 40) return fail(400, "label inválido.");
  if (!validPerson(person, debate.candidates)) {
    return fail(400, "person deve ser o id de um candidato, 'mediador', 'jornalista', 'eleitor' ou 'outro'.");
  }

  const rows = await query<SpeakerMapEntry>(
    `INSERT INTO speaker_map (debate_id, label, person, source) VALUES ($1, $2, $3, 'editor')
     ON CONFLICT (debate_id, label) DO UPDATE SET person = EXCLUDED.person, source = 'editor'
     RETURNING label, person, source, rev`,
    [debate.id, label, person],
  );
  return json({ speaker: rows[0] });
}
