import { buildSpeakerMaps, type Candidate, type DebateStatus, type FeedResponse, type V2Response } from "@debate/shared";
import { getSnapshotCached, getV2Cached } from "@/lib/feed";
import { computeHeadline, type Headline } from "@/lib/score";
import { computeScoreboardV2, type CandidateScoreV2 } from "@/lib/score-v2";

/** O que o telão da home mostra além do que já vem da lista de debates. */
export interface StageData {
  /** Placar v2 por candidato, na ordem dos candidatos do debate. null = análise ainda não publicada. */
  scores: CandidateScoreV2[] | null;
  headline: Headline | null;
  /** Áudio já transcrito (ms): serve de "tempo de debate" quando está ao vivo. */
  audioMs: number | null;
}

/**
 * Placar do debate em destaque, calculado no servidor com os mesmos caches em memória (7–15 s) que a página
 * do debate usa: sem consulta nova. A home nunca depende dele: qualquer falha devolve null e o telão mostra
 * só o confronto e o link.
 */
export async function loadStageData(slug: string, candidates: Candidate[], status: DebateStatus, startsAt: Date | null): Promise<StageData | null> {
  try {
    const [snap, v2raw] = await Promise.all([getSnapshotCached(slug), getV2Cached(slug)]);
    if (!snap) return null;
    const feed = JSON.parse(snap.body) as FeedResponse;
    const audioMs = feed.debate?.live_audio_ms ?? null;
    const v2 = v2raw ? (JSON.parse(v2raw.body) as V2Response) : null;
    if (!v2 || !v2.published || candidates.length === 0) return { scores: null, headline: null, audioMs };
    const maps = buildSpeakerMaps(feed.speaker_map ?? []);
    const scores = computeScoreboardV2(candidates, v2.turns, feed.claims ?? [], v2.claim_reviews, maps, feed.segments ?? []);
    return { scores, headline: computeHeadline(scores, status, startsAt ? startsAt.toISOString() : null), audioMs };
  } catch (e) {
    console.error("[home] falha ao montar o telão:", (e as Error).message);
    return null;
  }
}
