// Análise v2: avalia UM turno com o modelo (identifica a pergunta e aplica a rubrica). Separado de turns.ts/context.ts
// porque aqueles são puros; este chama o OpenRouter. O mesmo módulo roda ao vivo depois (docs/analise-v2.md, 1.3).

import { ASKER_ROLES, type Candidate, type SpeakerMaps } from "@debate/shared";
import { matchCandidate, normName } from "../analysis.ts";
import { chatJson } from "../llm.ts";
import { pickQuestionMark, turnContext, type MarkLike } from "./context.ts";
import { turnPrompt } from "./prompts.ts";
import { turnSchema, type TurnEvaluation } from "./schemas.ts";
import type { DraftTurn, TurnSegment } from "./turns.ts";

export const RUBRIC_TIMEOUT_MS = 90_000;
export const RUBRIC_CONCURRENCY = 4;

export function rubricModel(): string {
  return process.env.MODEL_RUBRIC || "anthropic/claude-sonnet-5.5";
}

export const candidateName = (id: string, candidates: readonly Candidate[]): string => candidates.find((c) => c.id === id)?.name ?? id;

/**
 * Passos finais, no código, sobre a saída validada do modelo:
 * - `question_from` de um adversário: o NOME dito pelo modelo vira o id do candidato (mesmo casamento por nome da
 *   atribuição de falante); se não casar, ou se for o próprio candidato do turno, null;
 * - `question_by_editor`: true só quando o editor passou uma pergunta, o modelo devolveu pergunta e ela é de quem pergunta
 *   (mediador/jornalista/eleitor) fora de direito de resposta e considerações finais; em confronto direto a pergunta é do adversário.
 */
export function finalizeEvaluation(ev: TurnEvaluation, turnPerson: string, candidates: readonly Candidate[], editorQuestion: string | null): TurnEvaluation {
  const q = ev.quality;
  let from = q.question_from ?? null;
  if (q.question_source === "adversario") {
    const id = from ? matchCandidate(normName(from), [...candidates]) : null;
    from = id && id !== turnPerson ? id : null;
  }
  const byEditor =
    !!editorQuestion && ev.question !== null && (ASKER_ROLES as readonly string[]).includes(q.question_source) && q.block !== "direito_de_resposta" && q.block !== "consideracoes_finais";
  return { ...ev, quality: { ...q, question_from: from, question_by_editor: byEditor } };
}

export interface EvaluateOpts {
  debateTitle?: string;
  /** formato do debate escrito pelo editor (debates.format_hint) */
  formatHint?: string | null;
  /** marcas "pergunta atual" do editor; vale a última com at_ms <= turn.end_ms */
  marks?: readonly MarkLike[];
  /** agrupamento do debate inteiro, se quem chama já o tem (evita reagrupar a cada turno) */
  allTurns?: readonly DraftTurn[];
  signal?: AbortSignal;
  label?: string;
  /** prazo por tentativa e retentativas (padrão RUBRIC_TIMEOUT_MS e 1; ao vivo, prazo curto e mais tentativas) */
  timeoutMs?: number;
  retries?: number;
}

export async function evaluateTurn(
  turn: DraftTurn,
  allSegments: readonly TurnSegment[],
  maps: SpeakerMaps,
  candidates: readonly Candidate[],
  opts: EvaluateOpts = {},
): Promise<TurnEvaluation & { model: string; provider: string | null }> {
  const ctx = turnContext(turn, allSegments, maps, candidates, opts.allTurns);
  const who = `Candidato ${candidateName(turn.person, candidates)}`;
  const editorQuestion = pickQuestionMark(opts.marks ?? [], turn.end_ms);
  const { data, model, provider } = await chatJson(turnSchema, {
    model: rubricModel(),
    messages: turnPrompt(who, {
      debateTitle: opts.debateTitle,
      candidateNames: candidates.map((c) => c.name),
      formatHint: opts.formatHint,
      currentQuestion: editorQuestion,
      turnStartMs: turn.start_ms,
      askerLines: ctx.askerLines,
      opponentLines: ctx.opponentLines.map((l) => ({ name: candidateName(l.person, candidates), text: l.text })),
      text: ctx.text,
    }),
    temperature: 0.1,
    jsonMode: true,
    timeoutMs: opts.timeoutMs ?? RUBRIC_TIMEOUT_MS,
    retries: opts.retries ?? 1,
    signal: opts.signal,
    label: opts.label ?? `turno ${turn.start_ms}`,
  });
  return { ...finalizeEvaluation(data, turn.person, candidates, editorQuestion), model, provider: provider ?? null };
}
