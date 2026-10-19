import type { QuestionMark } from "@debate/shared";
import { query } from "@/lib/db";
import { getDebateRowBySlug } from "@/lib/feed";
import { fail, json, readBody, requireEditor } from "@/lib/http";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ slug: string }> };

const MAX_QUESTION = 1000;

interface MarkRow {
  id: number;
  at_ms: number;
  question: string | null;
  created_at: Date | string;
}

const toMark = (r: MarkRow): QuestionMark => ({ ...r, created_at: new Date(r.created_at).toISOString() });

/** Última marca de "pergunta atual" do debate (a vigente), ou null. `server_now` serve ao "há quanto tempo" do painel. */
export async function GET(req: Request, { params }: Ctx) {
  const denied = requireEditor(req);
  if (denied) return denied;
  const { slug } = await params;
  const debate = await getDebateRowBySlug(slug);
  if (!debate) return fail(404, "Debate não encontrado.");
  const rows = await query<MarkRow>(
    `SELECT id, at_ms, question, created_at FROM question_marks WHERE debate_id = $1 ORDER BY id DESC LIMIT 1`,
    [debate.id],
  );
  return json({ mark: rows[0] ? toMark(rows[0]) : null, server_now: new Date().toISOString() }, 200, { "Cache-Control": "no-store" });
}

/**
 * Marca a pergunta em vigor. `question: null` volta ao automático (o modelo identifica a pergunta).
 * `at_ms` (tempo da mídia da marca) é opcional: sem ele vale o maior end_ms dos segmentos do debate.
 * Não reavalia turnos já fechados (a nota ao vivo não fica pulando).
 */
export async function POST(req: Request, { params }: Ctx) {
  const denied = requireEditor(req);
  if (denied) return denied;
  const { slug } = await params;
  const debate = await getDebateRowBySlug(slug);
  if (!debate) return fail(404, "Debate não encontrado.");
  const body = await readBody(req);
  if (!body) return fail(400, "Corpo JSON inválido.");

  let question: string | null;
  if (body.question === null) question = null;
  else if (typeof body.question === "string") {
    question = body.question.trim();
    if (!question || question.length > MAX_QUESTION) return fail(400, `question deve ter de 1 a ${MAX_QUESTION} caracteres (ou null para voltar ao automático).`);
  } else return fail(400, "question deve ser texto ou null.");

  let atMs: number | null = null;
  if (body.at_ms !== undefined && body.at_ms !== null) {
    const n = Number(body.at_ms);
    if (!Number.isFinite(n) || n < 0 || n > 86_400_000 * 2) return fail(400, "at_ms deve ser um número de milissegundos >= 0.");
    atMs = Math.round(n);
  }

  const rows = await query<MarkRow>(
    `INSERT INTO question_marks (debate_id, at_ms, question)
     VALUES ($1, COALESCE($2::bigint, (SELECT max(end_ms) FROM segments WHERE debate_id = $1), 0), $3)
     RETURNING id, at_ms, question, created_at`,
    [debate.id, atMs, question],
  );
  return json({ mark: toMark(rows[0]), server_now: new Date().toISOString() });
}
