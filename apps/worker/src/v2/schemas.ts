// Análise v2: schemas zod da saída do modelo (rubrica do turno e revisão de checagem).
// Tolerantes no formato (números como texto, "true"/"false") e rígidos nos limites (docs/analise-v2.md, 1.3 e 1.4).

import { z } from "zod";
import { ASKER_ROLES, EVASION_TYPES, TURN_BLOCKS, VERDICTS, type EvasionType, type Proposal, type TurnBlock, type TurnQuality, type Verdict } from "@debate/shared";

/** Número limitado ao intervalo (aceita "7" como texto). */
const num = (min: number, max: number) =>
  z.preprocess(
    (v) => (typeof v === "string" && v.trim() !== "" ? Number(v) : v),
    z.number().finite().transform((n) => Math.min(max, Math.max(min, n))),
  );
const bool = z.preprocess((v) => (v === "true" ? true : v === "false" ? false : v), z.boolean());
const verdictEnum = z.preprocess((v) => (typeof v === "string" ? v.trim().toLowerCase().replace(/\s+/g, "_") : v), z.enum(VERDICTS));
const confidence01 = z.preprocess((v) => {
  const n = typeof v === "string" && v.trim() !== "" ? Number(v) : v;
  return typeof n === "number" && n > 1 && n <= 100 ? n / 100 : n;
}, num(0, 1));
/** texto opcional: vazio, "null" e "none" viram null */
const textOrNull = z
  .string()
  .nullish()
  .transform((v) => {
    const t = (v ?? "").trim();
    return t && !/^(null|none|nenhuma?)$/i.test(t) ? t : null;
  });

export const MAX_PROPOSALS = 6;
/** Tetos de tamanho (o excedente é cortado, não rejeitado): a saída vai para o banco e para a página. */
export const LIMITS = { parts: 6, part: 200, summary: 400, quote: 600, explanation: 1200, reason: 300, facts: 8, fact: 300, from: 80 } as const;
const cut = (s: string, max: number) => (s.length > max ? s.slice(0, max).trimEnd() : s);
/** De onde veio a pergunta: de quem pergunta (mediador, jornalista, eleitor), de um adversário, ou não há. */
export const QUESTION_SOURCES = [...ASKER_ROLES, "adversario", "nenhuma"] as const;
export type QuestionSource = (typeof QUESTION_SOURCES)[number];

/** minúsculas, sem acentos, espaços e hífens viram "_" ("Direito de Resposta" → "direito_de_resposta") */
const slugify = (v: unknown): string =>
  typeof v === "string" ? v.normalize("NFD").replace(/[\u0300-\u036f]/g, "").trim().toLowerCase().replace(/[\s-]+/g, "_") : "";

const proposalSchema = z
  .object({
    text: z.string().default(""),
    quote: z.string().default(""),
    what: bool.default(false),
    how_much: bool.default(false),
    how: bool.default(false),
    when: bool.default(false),
  })
  .transform((p): Proposal => ({ ...p, text: p.text.trim(), quote: p.quote.trim(), score: Number(p.what) + Number(p.how_much) + Number(p.how) + Number(p.when) }));

/** evasion_type fora do enum (ou "null", "") vira null; o fallback "generalidade" quando evasion > 2 é aplicado no fim */
const evasionType = z.preprocess(
  (v) => (typeof v === "string" ? v.trim().toLowerCase().replace(/[\s-]+/g, "_") : v),
  z.unknown().transform((v): EvasionType | null => ((EVASION_TYPES as readonly unknown[]).includes(v) ? (v as EvasionType) : null)),
);

export interface TurnEvaluation {
  question: string | null;
  quality: TurnQuality;
  proposals: Proposal[];
}

/**
 * Saída da rubrica do turno. O `score` das propostas é a soma dos quatro booleanos (calculada aqui, não pelo modelo).
 * Normalizações:
 * - `parts_answered` limitado a `question_parts.length`;
 * - sem pergunta (question_source "nenhuma" ou question vazia): sem partes, 0 respondidas, sem pergunta;
 * - `answer_quote` vazio quando nenhuma parte foi respondida;
 * - `evasion_type` null quando evasion ≤ 2; com evasion > 2 e tipo ausente ou fora do enum, "generalidade";
 * - `question_source` inválido com pergunta presente vira "mediador" (a pergunta não se perde);
 * - `block` "consideracoes_finais" nunca tem pergunta (source "nenhuma"); bloco ausente ou inválido é deduzido da fonte;
 * - `question_from`: o papel quando a fonte é mediador/jornalista/eleitor, null sem pergunta, e o nome (ainda não o id) em "adversario";
 * - tetos de tamanho (LIMITS): textos longos são cortados;
 * - no máximo MAX_PROPOSALS propostas, descartando as sem texto.
 */
export const turnSchema = z
  .object({
    question: textOrNull.default(null),
    // inválido/ausente fica null e é resolvido abaixo pela presença da pergunta
    question_source: z.unknown().optional().transform((v): QuestionSource | null => {
      const t = slugify(v);
      return (QUESTION_SOURCES as readonly string[]).includes(t) ? (t as QuestionSource) : null;
    }),
    // nome do candidato que perguntou (adversario) ou o papel; o nome vira id em rubric.ts (precisa da lista de candidatos)
    question_from: textOrNull.default(null),
    // inválido/ausente fica null e é deduzido abaixo
    block: z.unknown().optional().transform((v): TurnBlock | null => {
      const t = slugify(v);
      return (TURN_BLOCKS as readonly string[]).includes(t) ? (t as TurnBlock) : null;
    }),
    question_parts: z
      .array(z.string())
      .nullish()
      .transform((v) => (v ?? []).map((s) => cut(s.trim(), LIMITS.part)).filter(Boolean).slice(0, LIMITS.parts)),
    parts_answered: num(0, 100).nullish().transform((v) => Math.round(v ?? 0)),
    answer_quote: z.string().nullish().transform((v) => cut((v ?? "").trim(), LIMITS.quote)),
    evasion: num(0, 10),
    evasion_type: evasionType.optional(),
    clarity: num(0, 10),
    substance: num(0, 10),
    personal_attack: bool.default(false),
    summary: z.string().min(1),
    proposals: z.array(proposalSchema).nullish().transform((v) => (v ?? []).filter((p) => p.text).slice(0, MAX_PROPOSALS)),
  })
  .transform((o): TurnEvaluation => {
    // fonte inválida com pergunta presente: a pergunta fica (assume o mediador); "nenhuma" explícita ou sem pergunta: sem pergunta
    const source = o.question_source ?? (o.question ? "mediador" : "nenhuma");
    // considerações finais não respondem a pergunta: ficam fora das respostas diretas e a evasão é contra o tema
    const noQuestion = source === "nenhuma" || !o.question || o.block === "consideracoes_finais";
    const parts = noQuestion ? [] : o.question_parts;
    const answered = Math.min(o.parts_answered, parts.length);
    const finalSource: QuestionSource = noQuestion ? "nenhuma" : source;
    // bloco ausente ou inválido: deduzido da fonte da pergunta
    const block: TurnBlock = o.block ?? (finalSource === "adversario" ? "confronto" : finalSource === "nenhuma" ? "outro" : "pergunta");
    return {
      question: noQuestion ? null : o.question,
      quality: {
        question_source: finalSource,
        // adversario: o NOME dito pelo modelo (rubric.ts troca pelo id); papéis: o próprio papel; sem pergunta: null
        question_from: finalSource === "adversario" ? (o.question_from ? cut(o.question_from, LIMITS.from) : null) : finalSource === "nenhuma" ? null : finalSource,
        block,
        question_parts: parts,
        parts_answered: answered,
        answer_quote: answered > 0 ? o.answer_quote : "",
        evasion: o.evasion,
        evasion_type: o.evasion <= 2 ? null : (o.evasion_type ?? "generalidade"),
        clarity: o.clarity,
        substance: o.substance,
        personal_attack: o.personal_attack,
        summary: cut(o.summary.trim(), LIMITS.summary),
      },
      proposals: o.proposals,
    };
  });

// ---------- revisão de checagem ----------

export interface ReviewPart {
  fact: string;
  verdict: Verdict;
  /** O fato carrega o ponto da afirmação (o número, o superlativo, quem fez); falso para contexto (data, local, quem falou). */
  central?: boolean;
}

/** `true`/`false` (ou as strings) → booleano; qualquer outra coisa → ausente. */
const optBool = z.preprocess((v) => (v === true || v === "true" ? true : v === false || v === "false" ? false : undefined), z.boolean().optional());

/** Saída da revisão: fatos atômicos, veredito final, explicação, fontes, confiança e o motivo da mudança. */
export const reviewSchema = z.object({
  parts: z
    .array(z.object({ fact: z.string().min(1).transform((f) => cut(f.trim(), LIMITS.fact)), verdict: verdictEnum, central: optBool }))
    .nullish()
    .transform((v): ReviewPart[] => (v ?? []).slice(0, LIMITS.facts).map(({ central, ...p }) => (central === undefined ? p : { ...p, central }))),
  verdict: verdictEnum,
  explanation: z.string().min(1).transform((e) => cut(e.trim(), LIMITS.explanation)),
  sources: z
    .array(z.object({ title: z.string().nullish().transform((v) => v ?? ""), url: z.string() }))
    .nullish()
    .transform((v) => v ?? []),
  confidence: confidence01.nullish(),
  reason: textOrNull.transform((r) => (r === null ? null : cut(r, LIMITS.reason))).default(null),
});
export type ReviewOutput = z.infer<typeof reviewSchema>;
