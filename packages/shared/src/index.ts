// Tipos compartilhados entre worker e site. Espelham db/schema.sql.

export const DEBATE_STATUSES = ["idle", "live", "stopping", "ended"] as const;
export type DebateStatus = (typeof DEBATE_STATUSES)[number];
export const VERDICTS = ["verdadeiro", "falso", "impreciso", "enganoso", "sem_dados"] as const;
export type Verdict = (typeof VERDICTS)[number];
export type ClaimStatus = "pending" | "checking" | "done" | "error" | "hidden";
export type AnalysisStatus = "pending" | "done" | "skipped" | "error";

export function isDebateStatus(v: unknown): v is DebateStatus {
  return typeof v === "string" && (DEBATE_STATUSES as readonly string[]).includes(v);
}

export function isVerdict(v: unknown): v is Verdict {
  return typeof v === "string" && (VERDICTS as readonly string[]).includes(v);
}

/** Captura em andamento: ao vivo ou encerrando (o worker ainda processa o fim). */
export function isRunning(status: string): status is "live" | "stopping" {
  return status === "live" || status === "stopping";
}

export const VERDICT_LABEL: Record<Verdict, string> = {
  verdadeiro: "Verdadeiro",
  falso: "Falso",
  impreciso: "Impreciso",
  enganoso: "Enganoso",
  sem_dados: "Sem dados suficientes",
};

/** Pessoas especiais além dos candidatos. */
export const MEDIATOR = "mediador";
export const OTHER = "outro";
/** Intervalo comercial, anúncio, vinheta, chamada da emissora ou filler fora do debate. Nunca é analisado nem exibido. */
export const BREAK = "intervalo";
/** Quem pergunta e nunca é avaliado: jornalista convidado e eleitor (plateia ou vídeo). */
export const JOURNALIST = "jornalista";
export const VOTER = "eleitor";
/** Papéis que fazem perguntas (contexto da rubrica v2). */
export const ASKER_ROLES = [MEDIATOR, JOURNALIST, VOTER] as const;
export type AskerRole = (typeof ASKER_ROLES)[number];

export interface Candidate {
  id: string;
  name: string;
  color: string;
  party?: string; // ex.: "PT 13"
  photo_url?: string;
}

export interface Debate {
  id: number;
  slug: string;
  title: string;
  youtube_id: string | null;
  source_url: string | null;
  source_start_s: number;
  offset_s: number;
  /** Horário previsto de início (ISO); null = sem contagem regressiva. */
  starts_at: string | null;
  /** Espectadores simultâneos da live no YouTube, lido pelo worker; null = desconhecido. */
  live_viewers: number | null;
  candidates: Candidate[];
  status: DebateStatus;
  live_text: string;
  live_speaker: string | null;
  live_audio_ms: number;
  worker_heartbeat: string | null;
  /** Análise v2 liberada no site público (até lá, só o editor vê). */
  v2_published?: boolean;
  /** v2 calculada ao vivo pelo worker (turnos e revisões durante a transmissão). */
  v2_live?: boolean;
  /** formato do debate em texto livre (dica para a rubrica); só no feed do editor */
  format_hint?: string | null;
  rev: number;
}

export interface SpeakerMapEntry {
  label: string;
  person: string;
  source: "ai" | "editor";
  rev: number;
}

export interface Sentence {
  i: number;
  start_ms: number;
  end_ms: number;
  text: string;
}

export interface Quality {
  score: number; // 0-10, nota geral
  answered_question: boolean;
  clarity: number; // 0-10
  evasion: number; // 0-10 (10 = fugiu totalmente)
  substance?: number; // 0-10 (0 = vazia/slogan, 10 = concreta, com dados e propostas)
  personal_attack: boolean;
  summary: string; // 1-2 frases explicando a nota
  question: string | null; // pergunta a que a fala respondia, se houver
}

export interface Segment {
  id: number;
  speaker_label: string | null;
  speaker_override: string | null;
  /** pessoa atribuída pela IA a ESTE segmento (null = incerto/ainda não atribuído) */
  speaker_ai: string | null;
  /** motivo curto da atribuição da IA (só carregado onde for útil, ex.: painel do editor) */
  speaker_ai_reason?: string | null;
  start_ms: number;
  end_ms: number;
  text: string;
  sentences: Sentence[];
  quality: Quality | null;
  analysis_status: AnalysisStatus;
  rev: number;
}

export interface Source {
  title: string;
  url: string;
}

export interface Claim {
  id: number;
  segment_id: number;
  start_ms: number;
  quote: string;
  claim: string;
  duplicate_of: number | null;
  status: ClaimStatus;
  verdict: Verdict | null;
  explanation: string | null;
  sources: Source[];
  confidence: number | null;
  /** ms entre a fala estar disponível e o veredito do worker; null em checagens antigas/editadas à mão. */
  check_ms: number | null;
  edited_by_editor: boolean;
  rev: number;
}

// --- Análise v2 (método revisado; ver docs/analise-v2.md) ---

export const TURN_BLOCKS = ["pergunta", "confronto", "direito_de_resposta", "consideracoes_finais", "outro"] as const;
export type TurnBlock = (typeof TURN_BLOCKS)[number];

export const EVASION_TYPES = ["contra_ataque", "adiamento", "troca_de_tema", "generalidade"] as const;
export type EvasionType = (typeof EVASION_TYPES)[number];

/** Nota de um turno inteiro (pergunta → tudo o que o candidato disse até a vez passar). */
export interface TurnQuality {
  /** de onde veio a pergunta: de quem pergunta (mediador, jornalista, eleitor), de um adversário, ou não há */
  question_source: AskerRole | "adversario" | "nenhuma";
  /** quem fez a pergunta: id do candidato (adversario), o papel (mediador/jornalista/eleitor) ou null (nenhuma) */
  question_from?: string | null;
  /** a pergunta veio da marca "pergunta atual" do editor */
  question_by_editor?: boolean;
  /** bloco do debate em que o turno está */
  block?: TurnBlock;
  /** partes da pergunta (ex.: ["maioridade penal", "segurança pública"]); vazio sem pergunta */
  question_parts: string[];
  /** quantas partes o turno respondeu de fato (0..question_parts.length) */
  parts_answered: number;
  /** trecho literal do turno que responde; "" quando não respondeu */
  answer_quote: string;
  /** 0–2 responde logo e direto; 3–5 responde depois de desviar ou em parte; 6–8 outro assunto, toca de passagem; 9–10 não toca */
  evasion: number;
  /** null quando evasion <= 2 */
  evasion_type: EvasionType | null;
  clarity: number; // 0-10
  substance: number; // 0-10
  personal_attack: boolean;
  /** 1 a 2 frases neutras justificando */
  summary: string;
}

/** Proposta ou promessa feita no turno, com nota de concretude 0–4 (um ponto por elemento presente). */
export interface Proposal {
  text: string; // a proposta, normalizada
  quote: string; // trecho literal
  what: boolean; // o quê, específico
  how_much: boolean; // quanto ou meta
  how: boolean; // como, ou de onde vem o dinheiro
  when: boolean; // prazo
  score: number; // 0-4 = soma dos quatro
}

/** obsolete: o turno deixou de existir (falante corrigido, fala reagrupada). Nunca se apaga: o feed é por rev. */
export type TurnStatus = "pending" | "done" | "error" | "obsolete";

export interface Turn {
  id: number;
  person: string;
  segment_ids: number[];
  start_ms: number;
  end_ms: number;
  question: string | null;
  quality: TurnQuality | null;
  proposals: Proposal[];
  status: TurnStatus;
  rev: number;
}

/** Marca "pergunta atual" do editor (tabela question_marks). question null = automático. */
export interface QuestionMark {
  id: number;
  at_ms: number;
  question: string | null;
  created_at: string;
}

export interface ClaimReview {
  claim_id: number;
  verdict: Verdict;
  explanation: string;
  sources: Source[];
  confidence: number | null;
  parts: { fact: string; verdict: Verdict }[];
  /** veredito diferente do da v1 */
  changed: boolean;
  reason: string | null;
  rev?: number;
}

/** GET /api/debates/:slug/v2 — só com v2_published (ou editor autenticado). */
export interface V2Response {
  published: boolean;
  turns: Turn[];
  claim_reviews: ClaimReview[];
}

/**
 * GET /api/debates/:slug/feed?since=<rev> (editor; o site público usa /f/:slug/live.js e snapshot.js)
 * Retorna só o que mudou desde `since` (0 = tudo). O cliente guarda `rev` e
 * manda de volta na próxima chamada. Linhas com status "hidden" vêm no feed
 * (para o cliente removê-las); no feed público vêm sem conteúdo (só id/status/rev)
 * e o cliente público não as exibe.
 */
export interface FeedResponse {
  rev: number; // maior rev incluído (ou o `since` recebido se nada mudou)
  debate: Debate | null; // só vem se mudou
  speaker_map: SpeakerMapEntry[];
  segments: Segment[];
  claims: Claim[];
  /** v2 (turnos e revisões) com rev > since: no público só com v2_published; no editor sempre */
  turns?: Turn[];
  claim_reviews?: ClaimReview[];
}

/** Mapa rótulo → pessoa e o conjunto de rótulos cujo mapa é do editor (vence a atribuição por fala da IA). */
export interface SpeakerMaps {
  map: ReadonlyMap<string, string>;
  editorLabels: ReadonlySet<string>;
}

export function buildSpeakerMaps(entries: Iterable<{ label: string; person: string; source: string }>): SpeakerMaps {
  const map = new Map<string, string>();
  const editorLabels = new Set<string>();
  for (const e of entries) {
    map.set(e.label, e.person);
    if (e.source === "editor") editorLabels.add(e.label);
  }
  return { map, editorLabels };
}

/** De onde veio o falante resolvido de um segmento. */
export type SpeakerSource = "override" | "break" | "label-editor" | "ai" | "label-ai";

type SpeakerSeg = Pick<Segment, "speaker_label" | "speaker_override"> & { speaker_ai?: string | null };

/**
 * Resolve quem falou um segmento e por qual regra. Precedência:
 * override do editor no segmento > intervalo detectado pela IA > mapa de rótulo definido pelo editor
 * > atribuição da IA ao segmento > mapa de rótulo da IA > null.
 */
export function resolveSpeakerSource(
  seg: SpeakerSeg,
  maps: SpeakerMaps,
): { person: string; source: SpeakerSource } | { person: null; source: null } {
  if (seg.speaker_override) return { person: seg.speaker_override, source: "override" };
  // Intervalo comercial detectado na fala vence o mapa de rótulos: anúncios reaproveitam rótulos de voz.
  if (seg.speaker_ai === BREAK) return { person: BREAK, source: "break" };
  const mapped = seg.speaker_label ? maps.map.get(seg.speaker_label) ?? null : null;
  if (mapped && maps.editorLabels.has(seg.speaker_label!)) return { person: mapped, source: "label-editor" };
  if (seg.speaker_ai) return { person: seg.speaker_ai, source: "ai" };
  if (mapped) return { person: mapped, source: "label-ai" };
  return { person: null, source: null };
}

/** Quem falou um segmento (ver resolveSpeakerSource para a precedência). */
export function resolveSpeaker(seg: SpeakerSeg, maps: SpeakerMaps): string | null {
  return resolveSpeakerSource(seg, maps).person;
}

/** Posição no vídeo (segundos) de um instante do áudio capturado. */
export function videoSeconds(audioMs: number, debate: Pick<Debate, "offset_s">): number {
  return Math.max(0, audioMs / 1000 + debate.offset_s);
}
