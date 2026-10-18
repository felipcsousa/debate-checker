import { resolveSpeaker, type Candidate, type Debate, type Verdict } from "@debate/shared";
import { cache } from "react";
import { query } from "./db";
import { getDebateRowBySlug } from "./feed";
import { SLUG_RE } from "./validate";

export const FALLBACK_BASE_URL = "https://web-0e6d74-debate.guaracloud.com";

/** Cores dos selos para o cartão claro (OG). */
export const OG_VERDICT_COLOR: Record<Verdict, string> = {
  verdadeiro: "#15803d",
  impreciso: "#b7791f",
  enganoso: "#d9600b",
  falso: "#c62828",
  sem_dados: "#6b7280",
};

export function truncate(text: string, max: number): string {
  const t = text.replace(/\s+/g, " ").trim();
  if (t.length <= max) return t;
  return t.slice(0, max - 1).replace(/[\s.,;:!?-]+$/, "") + "…";
}

/** Base absoluta: PUBLIC_BASE_URL > fallback fixo. Sem headers(), para a página continuar cacheável (ISR). */
export async function getBaseUrl(): Promise<string> {
  const env = process.env.PUBLIC_BASE_URL?.trim();
  return env ? env.replace(/\/+$/, "") : FALLBACK_BASE_URL;
}

/** Host para o rodapé do cartão. */
export function hostOf(baseUrl: string): string {
  try {
    return new URL(baseUrl).host;
  } catch {
    return baseUrl.replace(/^https?:\/\//, "");
  }
}

/** Debate por slug (deduplicado na renderização). */
export const getShareDebate = cache(async (slug: string): Promise<(Debate & { id: number }) | null> => {
  if (!SLUG_RE.test(slug)) return null;
  return getDebateRowBySlug(slug).catch(() => null);
});

export interface ShareClaim {
  id: number;
  quote: string;
  verdict: Verdict;
  explanation: string | null;
  candidate: Candidate | null;
}

interface ClaimRow {
  id: number;
  quote: string;
  verdict: Verdict | null;
  explanation: string | null;
  speaker_label: string | null;
  speaker_override: string | null;
  speaker_ai: string | null;
}

/** Checagem publicável (status 'done', sem duplicata) com o candidato que a disse; null se não existir. */
export const getShareClaim = cache(async (slug: string, rawId: string): Promise<ShareClaim | null> => {
  if (!/^\d{1,12}$/.test(rawId)) return null;
  const debate = await getShareDebate(slug);
  if (!debate) return null;
  try {
    const rows = await query<ClaimRow>(
      `SELECT c.id, c.quote, c.verdict, c.explanation, s.speaker_label, s.speaker_override, s.speaker_ai
         FROM claims c JOIN segments s ON s.id = c.segment_id
        WHERE c.debate_id = $1 AND c.id = $2 AND c.status = 'done' AND c.duplicate_of IS NULL AND c.verdict IS NOT NULL`,
      [debate.id, Number(rawId)],
    );
    const r = rows[0];
    if (!r || !r.verdict) return null;
    const map = await query<{ label: string; person: string; source: string }>(
      `SELECT label, person, source FROM speaker_map WHERE debate_id = $1`,
      [debate.id],
    );
    const person = resolveSpeaker(
      r,
      new Map(map.map((m) => [m.label, m.person])),
      new Set(map.filter((m) => m.source === "editor").map((m) => m.label)),
    );
    const candidate = person ? (debate.candidates.find((c) => c.id === person) ?? null) : null;
    return { id: r.id, quote: r.quote, verdict: r.verdict, explanation: r.explanation, candidate };
  } catch {
    return null;
  }
});
