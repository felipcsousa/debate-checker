/**
 * Máquina de estados pura da redação (docs/redes.md, 2.3). Não toca em banco nem em rede:
 * recebe o estado atual da checagem, quem age e o que pediu, e devolve o que gravar (campos + evento)
 * ou o erro. `lib/factchecks-editor.ts` aplica o resultado dentro de uma transação (FactCheckStore). As regras que
 * dependem de leitura do banco (reopen, junção, base) também moram aqui, como funções puras sobre o que foi lido.
 *
 *   triage    → checking (assign) | discarded (discard)
 *   checking  → review (submit) | triage (unassign) | discarded (discard)
 *   review    → published (publish; reviewer ≠ assignee, salvo chefe) | checking (return, com nota)
 *   triage | checking (livre ou minha) → published (validate: só o chefe, a partir de um rascunho da IA confiável)
 *   published → published (correct, com nota pública)
 *   discarded → triage (reopen)
 *   qualquer estado não descartado: recheck (pede nova checagem à IA); qualquer estado: note
 */
import { isVerdict, type FactEventKind, type FactStatus, type Source, type Verdict } from "@debate/shared";

export type Role = "editor" | "chefe";
export interface Actor {
  name: string;
  role: Role;
}

export const FACT_ACTIONS = [
  "assign", "unassign", "edit", "submit", "return", "publish", "validate", "correct", "discard", "reopen", "recheck", "note",
] as const;
export type FactAction = (typeof FACT_ACTIONS)[number];
export function isFactAction(v: unknown): v is FactAction {
  return typeof v === "string" && (FACT_ACTIONS as readonly string[]).includes(v);
}

export const LIMITS = {
  claim: 600,
  topic: 60,
  headline: 140,
  explanation: 1500,
  note: 1000,
  sources: 20,
  sourceTitle: 200,
  sourceUrl: 2000,
} as const;

/** Campos editoriais: o que a redação escreve (a IA nunca toca neles). */
export interface EditableFields {
  claim: string;
  topic: string | null;
  verdict: Verdict | null;
  headline: string | null;
  explanation: string | null;
  sources: Source[];
}
export type FieldsPatch = Partial<EditableFields>;
export const EDITABLE_KEYS = ["claim", "topic", "verdict", "headline", "explanation", "sources"] as const;

/** Rascunho da IA, como a validação o enxerga. Ausente (testes, junção) vale como "sem rascunho". */
export interface AiDraft {
  status: "pending" | "checking" | "done" | "error";
  verdict: Verdict | null;
  explanation: string | null;
  sources: Source[];
  confidence: number | null;
  headline: string | null;
}

export interface FlowState extends EditableFields {
  status: FactStatus;
  assignee: string | null;
  reviewer: string | null;
  ai?: AiDraft;
}

/** Confiança mínima da IA para a validação rápida (validar e publicar de uma vez). */
export const VALIDATE_MIN_CONFIDENCE = 0.6;

/** O que a transição manda gravar. Só estas colunas são tocadas. */
export interface FlowSet extends FieldsPatch {
  status?: FactStatus;
  assignee?: string | null;
  reviewer?: string | null;
  discard_reason?: string | null;
  ai_status?: "pending";
  ai_error?: null;
}

export interface FlowEvent {
  kind: FactEventKind;
  note: string | null;
  diff: Record<string, unknown> | null;
  public: boolean;
}

export type FlowResult =
  | { ok: true; set: FlowSet; event: FlowEvent | null; needsSlug: boolean; setPublishedAt: boolean }
  | { ok: false; status: 400 | 403 | 409 | 422; error: string };

export interface FlowInput {
  fields?: unknown;
  note?: unknown;
  /** validate: a `draftRev` do rascunho da IA que o chefe conferiu. */
  draft?: unknown;
}

/** Ações que mudam texto e por isso exigem a `base` (editorial_hash) lida; as demais são protegidas pelo próprio estado. */
export const REV_REQUIRED: ReadonlySet<FactAction> = new Set(["edit", "submit", "return", "publish", "validate", "correct"]);

// ---------------------------------------------------------------------------
// Validação de campos
// ---------------------------------------------------------------------------

export function isHttpUrl(v: string): boolean {
  if (v.length > LIMITS.sourceUrl || /\s/.test(v)) return false;
  try {
    const u = new URL(v);
    return (u.protocol === "http:" || u.protocol === "https:") && u.hostname.includes(".");
  } catch {
    return false;
  }
}

function optText(v: unknown, max: number, label: string): { ok: true; value: string | null } | { ok: false; error: string } {
  if (v === null) return { ok: true, value: null };
  if (typeof v !== "string") return { ok: false, error: `${label} deve ser texto.` };
  const t = v.trim();
  if (t.length > max) return { ok: false, error: `${label} passa de ${max} caracteres.` };
  return { ok: true, value: t || null };
}

/** Valida e normaliza uma lista de fontes (título e URL http(s)); a mesma regra vale para o cliente e para o rascunho da IA. */
export function parseSources(raw: unknown[]): { ok: true; sources: Source[] } | { ok: false; error: string } {
  const list: Source[] = [];
  for (const s of raw) {
    const o = s as Record<string, unknown> | null;
    const title = typeof o?.title === "string" ? o.title.trim() : "";
    const url = typeof o?.url === "string" ? o.url.trim() : "";
    if (!title || title.length > LIMITS.sourceTitle) return { ok: false, error: `Cada fonte precisa de título (até ${LIMITS.sourceTitle} caracteres).` };
    if (!isHttpUrl(url)) return { ok: false, error: `URL inválida na fonte "${title}". Use um endereço http(s) completo.` };
    list.push({ title, url });
  }
  return { ok: true, sources: list };
}

/** Valida e normaliza um `fields` vindo do cliente. Chaves desconhecidas são ignoradas. */
export function parseFields(raw: unknown): { ok: true; fields: FieldsPatch } | { ok: false; error: string } {
  if (raw === undefined) return { ok: true, fields: {} };
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { ok: false, error: "fields deve ser um objeto." };
  const r = raw as Record<string, unknown>;
  const out: FieldsPatch = {};

  if (r.claim !== undefined) {
    const v = optText(r.claim, LIMITS.claim, "A afirmação");
    if (!v.ok) return v;
    if (!v.value) return { ok: false, error: "A afirmação não pode ficar vazia." };
    out.claim = v.value;
  }
  if (r.topic !== undefined) {
    const v = optText(r.topic, LIMITS.topic, "O tema");
    if (!v.ok) return v;
    out.topic = v.value;
  }
  if (r.verdict !== undefined) {
    if (r.verdict !== null && !isVerdict(r.verdict)) return { ok: false, error: "Veredito inválido." };
    out.verdict = r.verdict;
  }
  if (r.headline !== undefined) {
    const v = optText(r.headline, LIMITS.headline, "O título");
    if (!v.ok) return v;
    out.headline = v.value;
  }
  if (r.explanation !== undefined) {
    const v = optText(r.explanation, LIMITS.explanation, "A explicação");
    if (!v.ok) return v;
    out.explanation = v.value;
  }
  if (r.sources !== undefined) {
    if (!Array.isArray(r.sources)) return { ok: false, error: "sources deve ser uma lista." };
    if (r.sources.length > LIMITS.sources) return { ok: false, error: `No máximo ${LIMITS.sources} fontes.` };
    const list = parseSources(r.sources);
    if (!list.ok) return list;
    out.sources = list.sources;
  }
  return { ok: true, fields: out };
}

export function mergeFields<T extends EditableFields>(state: T, patch: FieldsPatch): T {
  return { ...state, ...patch };
}

/** Campos que mudaram, como { campo: [antes, depois] }. */
/** Comparação estável: a ordem das chaves em jsonb vem do banco e não pode gerar diff falso. */
export function stable(v: unknown): string {
  if (Array.isArray(v)) return "[" + v.map(stable).join(",") + "]";
  if (v && typeof v === "object") {
    const o = v as Record<string, unknown>;
    return "{" + Object.keys(o).sort().map((k) => JSON.stringify(k) + ":" + stable(o[k])).join(",") + "}";
  }
  return JSON.stringify(v ?? null);
}

export function diffFields(before: EditableFields, after: EditableFields): Record<string, [unknown, unknown]> {
  const diff: Record<string, [unknown, unknown]> = {};
  for (const k of EDITABLE_KEYS) {
    if (stable(before[k]) !== stable(after[k])) diff[k] = [before[k] ?? null, after[k] ?? null];
  }
  return diff;
}

/** O que falta para a checagem poder ir para revisão ou ser publicada. */
export function missingForReview(f: EditableFields): string[] {
  const missing: string[] = [];
  if (!f.verdict) missing.push("veredito");
  if (!f.headline) missing.push("título");
  if (!f.explanation) missing.push("explicação");
  if (f.verdict !== "sem_dados" && f.sources.length === 0) missing.push("pelo menos uma fonte");
  return missing;
}

function incomplete(f: EditableFields): FlowResult | null {
  const missing = missingForReview(f);
  if (missing.length === 0) return null;
  return { ok: false, status: 422, error: `Faltam: ${missing.join(", ")}.` };
}

/**
 * Por que o rascunho da IA não pode ser validado direto (null = pode). Pura: a mesa usa o mesmo motivo que a ação devolve em 422.
 * Não olha para quem age nem para o estado da checagem; isso é da transição.
 */
export function validationBlocker(state: Pick<FlowState, "ai">): string | null {
  const ai = state.ai;
  if (!ai) return "A IA ainda não fez um rascunho.";
  if (ai.status === "pending" || ai.status === "checking") return "A IA ainda está preparando o rascunho.";
  if (ai.status === "error") return "A IA falhou neste rascunho: revise e edite antes de publicar.";
  if (!ai.verdict) return "A IA não chegou a um veredito: revise e edite antes de publicar.";
  if (ai.verdict === "sem_dados") return "A IA não encontrou dados suficientes: revise e edite antes de publicar.";
  if (ai.confidence == null) return "A IA não informou a confiança: revise e edite antes de publicar.";
  if (ai.confidence < VALIDATE_MIN_CONFIDENCE) {
    return `Confiança da IA abaixo de ${Math.round(VALIDATE_MIN_CONFIDENCE * 100)}%: revise e edite antes de publicar.`;
  }
  if (!ai.explanation?.trim()) return "O rascunho da IA não tem explicação: revise e edite antes de publicar.";
  if (ai.explanation.trim().length > LIMITS.explanation) return `A explicação do rascunho da IA passa de ${LIMITS.explanation} caracteres: revise e edite antes de publicar.`;
  if (ai.sources.length === 0) return "O rascunho da IA não tem fontes: revise e edite antes de publicar.";
  if (ai.sources.length > LIMITS.sources) return `O rascunho da IA tem mais de ${LIMITS.sources} fontes: revise e edite antes de publicar.`;
  const src = parseSources(ai.sources);
  if (!src.ok) return `Fonte inválida no rascunho da IA (${src.error}) Revise e edite antes de publicar.`;
  return null;
}

/**
 * Identidade do rascunho da IA (FNV-1a de 32 bits, em hex). A `base` não cobre os campos ai_*: sem isto, uma rechecagem
 * entre abrir o cartão e clicar publicaria um rascunho que ninguém conferiu. Pura e sem node:crypto, porque a mesa também usa.
 */
export function draftRev(ai: Pick<AiDraft, "verdict" | "explanation" | "sources" | "confidence">): string {
  const s = stable({ verdict: ai.verdict, explanation: ai.explanation, sources: ai.sources, confidence: ai.confidence });
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193);
  return (h >>> 0).toString(16).padStart(8, "0");
}

/**
 * A checagem já tem veredito, explicação ou fontes salvos que diferem do rascunho da IA? Validar sobrescreveria esse trabalho
 * (só o título pode diferir). Pura: a mesa e a ação usam a mesma regra.
 */
export function savedWorkConflict(saved: Pick<EditableFields, "verdict" | "explanation" | "sources">, ai: Pick<AiDraft, "verdict" | "explanation" | "sources">): boolean {
  const t = (v: string | null) => (v ?? "").trim();
  return (
    (saved.verdict !== null && saved.verdict !== ai.verdict) ||
    (t(saved.explanation) !== "" && t(saved.explanation) !== t(ai.explanation)) ||
    (saved.sources.length > 0 && stable(saved.sources) !== stable(ai.sources))
  );
}

function cleanNote(v: unknown, max: number = LIMITS.note): { ok: true; value: string | null } | { ok: false; error: string } {
  if (v === undefined || v === null) return { ok: true, value: null };
  if (typeof v !== "string") return { ok: false, error: "A nota deve ser texto." };
  const t = v.trim();
  if (t.length > max) return { ok: false, error: `A nota passa de ${max} caracteres.` };
  return { ok: true, value: t || null };
}

// ---------------------------------------------------------------------------
// Permissões
// ---------------------------------------------------------------------------

export const isChief = (a: Actor) => a.role === "chefe";
/** Pode mexer na checagem em andamento: quem assumiu ou o chefe. */
export const ownsCheck = (s: Pick<FlowState, "assignee">, a: Actor) => isChief(a) || s.assignee === a.name;
/** Regra das duas pessoas: quem checou não publica, salvo o chefe. */
export const canPublish = (s: Pick<FlowState, "assignee">, a: Actor) => isChief(a) || s.assignee !== a.name;

const wrongState = (action: string, s: FactStatus): FlowResult => ({
  ok: false,
  status: 409,
  error: `Não dá para "${action}" uma checagem em estado "${s}". Atualize a página.`,
});
const forbidden = (error: string): FlowResult => ({ ok: false, status: 403, error });
const bad = (error: string): FlowResult => ({ ok: false, status: 400, error });

// ---------------------------------------------------------------------------
// Transição
// ---------------------------------------------------------------------------

export function transition(state: FlowState, action: FactAction, actor: Actor, input: FlowInput = {}): FlowResult {
  const parsed = parseFields(input.fields);
  if (!parsed.ok) return bad(parsed.error);
  const patch = parsed.fields;
  const noteMax = action === "discard" || action === "correct" ? 500 : LIMITS.note;
  const note = cleanNote(input.note, noteMax);
  if (!note.ok) return bad(note.error);
  const n = note.value;

  switch (action) {
    case "assign": {
      if (state.status === "triage") {
        return {
          ok: true,
          set: { status: "checking", assignee: actor.name },
          event: { kind: "assigned", note: n, diff: { assignee: [null, actor.name] }, public: false },
          needsSlug: false,
          setPublishedAt: false,
        };
      }
      // O chefe pode assumir de quem sumiu.
      if (state.status === "checking" && isChief(actor) && state.assignee !== actor.name) {
        return {
          ok: true,
          set: { assignee: actor.name },
          event: { kind: "assigned", note: n ?? "Chefe assumiu a checagem.", diff: { assignee: [state.assignee, actor.name] }, public: false },
          needsSlug: false,
          setPublishedAt: false,
        };
      }
      if (state.status === "checking") return { ok: false, status: 409, error: `Já assumida por ${state.assignee ?? "outra pessoa"}.` };
      return wrongState(action, state.status);
    }

    case "unassign": {
      if (state.status !== "checking") return wrongState(action, state.status);
      if (!ownsCheck(state, actor)) return forbidden("Só quem assumiu (ou o chefe) pode devolver à triagem.");
      return {
        ok: true,
        set: { status: "triage", assignee: null },
        event: { kind: "unassigned", note: n ?? "Devolvida à triagem.", diff: { assignee: [state.assignee, null] }, public: false },
        needsSlug: false,
        setPublishedAt: false,
      };
    }

    case "edit": {
      if (state.status !== "checking") {
        return state.status === "published"
          ? bad('Checagem publicada só muda por "correct", com nota pública.')
          : wrongState(action, state.status);
      }
      if (!ownsCheck(state, actor)) return forbidden(`${state.assignee ?? "Outra pessoa"} está com esta checagem.`);
      const diff = diffFields(state, mergeFields(state, patch));
      if (Object.keys(diff).length === 0) return { ok: true, set: {}, event: null, needsSlug: false, setPublishedAt: false };
      return {
        ok: true,
        set: patch,
        event: { kind: "edited", note: n, diff, public: false },
        needsSlug: false,
        setPublishedAt: false,
      };
    }

    case "submit": {
      if (state.status !== "checking") return wrongState(action, state.status);
      if (!ownsCheck(state, actor)) return forbidden(`${state.assignee ?? "Outra pessoa"} está com esta checagem.`);
      const merged = mergeFields(state, patch);
      const inc = incomplete(merged);
      if (inc) return inc;
      const diff = diffFields(state, merged);
      return {
        ok: true,
        set: { ...patch, status: "review", reviewer: null },
        event: { kind: "submitted", note: n, diff: Object.keys(diff).length ? diff : null, public: false },
        needsSlug: false,
        setPublishedAt: false,
      };
    }

    case "return": {
      if (state.status !== "review") return wrongState(action, state.status);
      if (!n) return bad("Explique à pessoa que checou o que precisa mudar (nota obrigatória).");
      return {
        ok: true,
        set: { status: "checking", reviewer: null },
        event: { kind: "returned", note: n, diff: { by: actor.name, assignee: state.assignee }, public: false },
        needsSlug: false,
        setPublishedAt: false,
      };
    }

    case "publish": {
      if (state.status !== "review") return wrongState(action, state.status);
      if (!canPublish(state, actor)) return forbidden("Quem checou não pode publicar a própria checagem. Peça a outra pessoa da redação.");
      const inc = incomplete(state);
      if (inc) return inc;
      const self = state.assignee === actor.name;
      return {
        ok: true,
        set: { status: "published", reviewer: actor.name },
        event: {
          kind: "published",
          note: n,
          diff: { assignee: state.assignee, reviewer: actor.name, self_published: self },
          public: false,
        },
        needsSlug: true,
        setPublishedAt: true,
      };
    }

    case "validate": {
      if (!isChief(actor)) return forbidden("Só o chefe valida e publica direto do rascunho da IA.");
      if (state.status !== "triage" && state.status !== "checking") return wrongState(action, state.status);
      if (state.status === "checking" && state.assignee && state.assignee !== actor.name) {
        return { ok: false, status: 409, error: `Já assumida por ${state.assignee}.` };
      }
      const blocker = validationBlocker(state);
      if (blocker) return { ok: false, status: 422, error: blocker };
      const ai = state.ai!;
      if (input.draft !== draftRev(ai)) {
        return { ok: false, status: 409, error: "O rascunho da IA mudou desde que você abriu a checagem. Confira a nova versão antes de validar." };
      }
      if (savedWorkConflict(state, ai)) {
        return { ok: false, status: 409, error: "Esta checagem já tem veredito, explicação ou fontes salvos diferentes do rascunho da IA. Edite e publique pelo fluxo normal." };
      }
      // O conteúdo publicado é o do rascunho da IA; do cliente só vale o título (e afirmação/tema, como em qualquer edição).
      const sources = parseSources(ai.sources);
      if (!sources.ok) return { ok: false, status: 422, error: sources.error }; // o blocker já cobre; guarda de tipo
      const headline = patch.headline !== undefined ? patch.headline : ai.headline?.trim() || null;
      if (headline && headline.length > LIMITS.headline) return { ok: false, status: 422, error: `O título passa de ${LIMITS.headline} caracteres.` };
      const content = { ...(patch.claim !== undefined ? { claim: patch.claim } : {}), ...(patch.topic !== undefined ? { topic: patch.topic } : {}), verdict: ai.verdict, explanation: ai.explanation!.trim(), sources: sources.sources, headline };
      const merged = mergeFields(state, content);
      const inc = incomplete(merged);
      if (inc) return inc;
      return {
        ok: true,
        set: { ...content, status: "published", assignee: actor.name, reviewer: actor.name },
        event: {
          kind: "published",
          note: n,
          diff: { assignee: actor.name, reviewer: actor.name, self_published: true, validated: true, headline_edited: (headline ?? "") !== (ai.headline ?? "").trim() },
          public: false,
        },
        needsSlug: true,
        setPublishedAt: true,
      };
    }

    case "correct": {
      if (state.status !== "published") return wrongState(action, state.status);
      if (!n) return bad("Uma correção precisa de nota pública explicando o que mudou e por quê.");
      if (Object.keys(patch).length === 0) return bad("Informe os campos corrigidos.");
      const merged = mergeFields(state, patch);
      const diff = diffFields(state, merged);
      if (Object.keys(diff).length === 0) return bad("Nenhuma alteração em relação ao texto publicado.");
      const inc = incomplete(merged);
      if (inc) return inc;
      return {
        ok: true,
        set: patch,
        event: { kind: "corrected", note: n, diff, public: true },
        needsSlug: false,
        setPublishedAt: false,
      };
    }

    case "discard": {
      if (state.status !== "triage" && state.status !== "checking") return wrongState(action, state.status);
      if (state.status === "checking" && !ownsCheck(state, actor)) return forbidden("Só quem assumiu (ou o chefe) pode descartar.");
      if (!n) return bad("Diga o motivo do descarte.");
      return {
        ok: true,
        set: { status: "discarded", discard_reason: n, assignee: null, reviewer: null },
        event: { kind: "discarded", note: n, diff: { from: state.status }, public: false },
        needsSlug: false,
        setPublishedAt: false,
      };
    }

    case "reopen": {
      if (state.status !== "discarded") return wrongState(action, state.status);
      return {
        ok: true,
        set: { status: "triage", discard_reason: null, assignee: null, reviewer: null },
        event: { kind: "reopened", note: n ?? "Reaberta para triagem.", diff: { status: ["discarded", "triage"] }, public: false },
        needsSlug: false,
        setPublishedAt: false,
      };
    }

    case "recheck": {
      if (state.status === "discarded") return wrongState(action, state.status);
      return {
        ok: true,
        set: { ai_status: "pending", ai_error: null },
        event: { kind: "recheck", note: n ?? "Rechecagem pela IA solicitada.", diff: { recheck: true }, public: false },
        needsSlug: false,
        setPublishedAt: false,
      };
    }

    case "note": {
      if (!n) return bad("Escreva a nota.");
      return { ok: true, set: {}, event: { kind: "note", note: n, diff: null, public: false }, needsSlug: false, setPublishedAt: false };
    }
  }
}

// ---------------------------------------------------------------------------
// Base (editorial_hash), reopen e junção
// ---------------------------------------------------------------------------

/** Recusa de uma regra: o status HTTP e a mensagem para a redação. */
export interface Rejection {
  status: 400 | 403 | 404 | 409 | 422;
  error: string;
}

export const STALE_BASE: Rejection = {
  status: 409,
  error: "Outra pessoa alterou esta checagem antes de você. Nada foi sobrescrito.",
};

const HASH_RE = /^[0-9a-f]{40}$/;

/** A `base` do corpo: um sha1 em hex. `required`: a ação muda texto, então sem ela é 400. Ausente e não exigida, segue sem. */
export function parseBase(raw: unknown, required: boolean): { ok: true; base?: string } | { ok: false; error: string } {
  if (raw !== undefined && raw !== null) {
    if (typeof raw !== "string" || !HASH_RE.test(raw)) return { ok: false, error: "base inválida." };
    return { ok: true, base: raw };
  }
  if (required) return { ok: false, error: "Informe a base (editorial_hash) da versão que você leu. Recarregue a página se ela estava aberta antes de uma atualização." };
  return { ok: true };
}

/** Reabrir uma checagem descartada exige ao menos uma ocorrência: sem ela não há o que checar. */
export function checkReopen(occurrences: number): Rejection | null {
  return occurrences === 0 ? { status: 422, error: "Não dá para reabrir: a checagem não tem nenhuma ocorrência." } : null;
}

/** O que a junção precisa saber de cada ponta. */
export type MergeSide = Pick<FlowState, "status" | "assignee">;

export function checkMergePair(sourceId: number, targetId: number): Rejection | null {
  return sourceId === targetId ? { status: 400, error: "Escolha outra checagem para juntar." } : null;
}

/**
 * Pode juntar `src` em `tgt`? Origem em triagem ou em checagem (em checagem, só quem assumiu ou o chefe) e destino não descartado.
 * `baseMatches`: o hash editorial da origem ainda é o que o editor viu.
 */
export function checkMerge(src: MergeSide | undefined, tgt: MergeSide | undefined, actor: Actor, baseMatches: boolean): Rejection | null {
  if (!src || !tgt) return { status: 404, error: "Checagem não encontrada." };
  if (!baseMatches) return STALE_BASE;
  if (src.status !== "triage" && src.status !== "checking") return { status: 409, error: "Só dá para juntar checagens em triagem ou em checagem." };
  if (src.status === "checking" && !ownsCheck(src, actor)) return { status: 403, error: `${src.assignee ?? "Outra pessoa"} está com esta checagem.` };
  if (tgt.status === "discarded") return { status: 409, error: "A checagem de destino foi descartada." };
  return null;
}

// ---------------------------------------------------------------------------
// Slug
// ---------------------------------------------------------------------------

/** Slug legível de um título: sem acento, minúsculo, hífens, cortado em palavra quando possível. 58 + sufixo "-NN" cabe nos 63 caracteres que o SLUG_RE público aceita. */
export function slugifyTitle(s: string, max = 58): string {
  const base = s
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  if (base.length <= max) return base;
  const cut = base.slice(0, max);
  const lastDash = cut.lastIndexOf("-");
  return (lastDash > max * 0.6 ? cut.slice(0, lastDash) : cut).replace(/-+$/g, "");
}

/** Primeiro slug livre: `base`, `base-2`, `base-3`… `taken` é o conjunto já usado. */
export function pickSlug(base: string, taken: ReadonlySet<string>): string {
  if (!taken.has(base)) return base;
  for (let i = 2; ; i++) {
    const s = `${base}-${i}`;
    if (!taken.has(s)) return s;
  }
}

// ---------------------------------------------------------------------------
// Apresentação
// ---------------------------------------------------------------------------

/** Parte um texto em trechos, marcando onde `quote` aparece (sem diferenciar maiúsculas/acentos de caixa). */
export function splitHighlight(text: string, quote: string): { text: string; hit: boolean }[] {
  const q = quote.trim();
  if (!q) return [{ text, hit: false }];
  const i = text.toLowerCase().indexOf(q.toLowerCase());
  if (i < 0) return [{ text, hit: false }];
  const parts = [
    { text: text.slice(0, i), hit: false },
    { text: text.slice(i, i + q.length), hit: true },
    { text: text.slice(i + q.length), hit: false },
  ];
  return parts.filter((p) => p.text.length > 0);
}

/** Engajamento de um post (não é alcance): visualizações se houver; senão curtidas + compartilhamentos + comentários. */
export function engagementOf(metrics: Record<string, unknown> | null | undefined): number {
  if (!metrics) return 0;
  const num = (k: string) => (typeof metrics[k] === "number" && Number.isFinite(metrics[k]) ? (metrics[k] as number) : 0);
  return num("views") || num("likes") + num("shares") + num("comments");
}
