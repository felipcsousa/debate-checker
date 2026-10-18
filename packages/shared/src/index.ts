// Tipos compartilhados entre worker e site. Espelham db/schema.sql.

export type DebateStatus = "idle" | "live" | "stopping" | "ended";
export type Verdict = "verdadeiro" | "falso" | "impreciso" | "enganoso" | "sem_dados";
export type ClaimStatus = "pending" | "checking" | "done" | "error" | "hidden";
export type AnalysisStatus = "pending" | "done" | "skipped" | "error";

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
  edited_by_editor: boolean;
  rev: number;
}

/**
 * GET /api/debates/:slug/feed?since=<rev>
 * Retorna só o que mudou desde `since` (0 = tudo). O cliente guarda `rev` e
 * manda de volta na próxima chamada. Linhas com status "hidden" vêm no feed
 * (para o cliente removê-las), mas o cliente público não as exibe.
 */
export interface FeedResponse {
  rev: number; // maior rev incluído (ou o `since` recebido se nada mudou)
  debate: Debate | null; // só vem se mudou
  speaker_map: SpeakerMapEntry[];
  segments: Segment[];
  claims: Claim[];
}

/**
 * Resolve quem falou um segmento. Precedência:
 * override do editor no segmento > intervalo detectado pela IA > mapa de rótulo definido pelo editor
 * > atribuição da IA ao segmento
 * > mapa de rótulo da IA > null.
 * `editorLabels` = rótulos cujo mapa tem source 'editor' (sem ele, todo o mapa conta como da IA).
 */
export function resolveSpeaker(
  seg: Pick<Segment, "speaker_label" | "speaker_override"> & { speaker_ai?: string | null },
  map: Map<string, string>,
  editorLabels?: ReadonlySet<string>,
): string | null {
  if (seg.speaker_override) return seg.speaker_override;
  // Intervalo comercial detectado na fala vence o mapa de rótulos: anúncios reaproveitam rótulos de voz.
  if (seg.speaker_ai === BREAK) return BREAK;
  const mapped = seg.speaker_label ? map.get(seg.speaker_label) ?? null : null;
  if (mapped && editorLabels?.has(seg.speaker_label!)) return mapped;
  if (seg.speaker_ai) return seg.speaker_ai;
  return mapped;
}

/** Posição no vídeo (segundos) de um instante do áudio capturado. */
export function videoSeconds(audioMs: number, debate: Pick<Debate, "offset_s">): number {
  return Math.max(0, audioMs / 1000 + debate.offset_s);
}
