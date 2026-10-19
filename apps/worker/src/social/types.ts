// Tipos internos do worker de redes (docs/redes.md, seção 1). Os tipos públicos moram em packages/shared.
import type { AccountMode, Harm, Platform, PostMedia, PostMetrics, PostStatus } from "@debate/shared";

/** Post como o coletor o devolve, antes de entrar no banco. */
export interface RawPost {
  /** identifica o post dentro da plataforma; por padrão é a URL normalizada (igual ao envio pela redação) */
  external_id: string;
  url: string;
  posted_at: string | null;
  text: string;
  media: PostMedia[];
  metrics: PostMetrics;
}

export interface PollResult {
  posts: RawPost[];
  /** último item visto (informativo; a deduplicação é pelo upsert) */
  cursor: string | null;
  followers?: number | null;
  /** id resolvido pelo coletor (did do Bluesky, channel_id do YouTube) para gravar em social_accounts.external_id */
  externalId?: string | null;
}

/** Linha de social_accounts como o worker a usa. */
export interface AccountRow {
  id: number;
  person_id: string;
  platform: Platform;
  handle: string;
  url: string | null;
  external_id: string | null;
  mode: AccountMode;
  followers: number | null;
  cursor: string | null;
  last_polled_at: Date | null;
  last_error: string | null;
}

export interface Collector {
  platform: Platform;
  /** intervalo mínimo entre coletas desta plataforma (o padrão é SOCIAL_POLL_MS) */
  minIntervalMs?: number;
  poll(account: AccountRow, cursor: string | null): Promise<PollResult>;
}

/** Linha de social_posts como o worker a usa. */
export interface PostRow {
  id: number;
  account_id: number | null;
  person_id: string;
  platform: Platform;
  external_id: string;
  url: string;
  posted_at: Date | null;
  text: string;
  transcript: string | null;
  media: PostMedia[];
  metrics: PostMetrics;
  archive_url: string | null;
  content_hash: string | null;
  edited_at: Date | null;
  deleted_at: Date | null;
  source: "collector" | "editor";
  status: PostStatus;
  error: string | null;
  attempts: number;
  followers: number | null;
}

/** Afirmação extraída de um post. */
export interface ExtractedClaim {
  quote: string;
  claim: string;
  topic: string | null;
  checkworthiness: number;
  harm: Harm;
}
