"use client";

import { memo } from "react";
import { videoSeconds, type Verdict } from "@debate/shared";
import { fmtTime } from "@/lib/format";
import type { ClaimItem } from "@/lib/live";
import type { CandidateScore, Headline } from "@/lib/score";
import { Tally } from "./Scorebar";
import { Avatar, IconChevron, TimeChip, VerdictSeal, candVars, fmtPct } from "./ui";

/** Peso de destaque: o que mais interessa rever depois do debate. */
const NOTABLE: Partial<Record<Verdict, number>> = { falso: 0, enganoso: 1, impreciso: 2 };
const MAX_HIGHLIGHTS = 5;

function finalHeadline(h: Headline): string {
  if (h.kind === "waiting") return "Sem avaliações suficientes para um placar final";
  if (h.kind === "tie") return "Empate técnico no placar final";
  return `${h.leader.candidate.name} termina à frente por ${h.diff} ${h.diff === 1 ? "ponto" : "pontos"}`;
}

/** Debate encerrado: placar final, números de cada candidato e as checagens que mais pesaram. */
export const Summary = memo(function Summary({
  scores,
  headline,
  claimItems,
  durationS,
  offset,
  onSeekMs,
  onOpen,
}: {
  scores: CandidateScore[];
  headline: Headline;
  claimItems: ClaimItem[];
  durationS: number;
  offset: number;
  onSeekMs: (ms: number) => void;
  onOpen: (claimId: number) => void;
}) {
  const totalSpeak = scores.reduce((a, s) => a + s.speakMs, 0);
  const checked = scores.reduce((a, s) => a + s.checked, 0);
  const highlights = claimItems
    .filter((i) => i.claim.status === "done" && i.claim.verdict && i.claim.duplicate_of == null && NOTABLE[i.claim.verdict] != null)
    .sort((x, y) => NOTABLE[x.claim.verdict!]! - NOTABLE[y.claim.verdict!]! || x.claim.start_ms - y.claim.start_ms)
    .slice(0, MAX_HIGHLIGHTS)
    .sort((x, y) => x.claim.start_ms - y.claim.start_ms);

  return (
    <section className="pv-summary" aria-labelledby="pv-sum-title">
      <p className="pv-sum-eyebrow">
        Debate encerrado
        {durationS > 0 && <span> · {fmtTime(durationS)} de transmissão</span>}
        {checked > 0 && <span> · {checked} {checked === 1 ? "checagem" : "checagens"}</span>}
      </p>
      <h2 id="pv-sum-title" className="pv-sum-title">
        {finalHeadline(headline)}
      </h2>

      <div className="pv-sum-cands">
        {scores.map((s) => (
          <div key={s.candidate.id} className="pv-sum-c pv-cv" style={candVars(s.candidate)}>
            <div className="pv-sum-id">
              <Avatar candidate={s.candidate} size={36} />
              <span>
                <b>{s.candidate.name}</b>
                {s.candidate.party && <small>{s.candidate.party}</small>}
              </span>
            </div>
            <p className="pv-sum-num">
              <b>{fmtPct(s.overall)}</b>
              <small>nota final</small>
            </p>
            <dl className="pv-sum-facts">
              <div>
                <dt>Tempo de fala</dt>
                <dd>
                  {fmtTime(s.speakMs / 1000)}
                  {totalSpeak > 0 && <small> · {Math.round((s.speakMs / totalSpeak) * 100)}%</small>}
                </dd>
              </div>
              <div>
                <dt>Falas avaliadas</dt>
                <dd>{s.evaluated}</dd>
              </div>
              <div className="is-tally">
                <dt>Checagens</dt>
                <dd>
                  <Tally score={s} />
                </dd>
              </div>
            </dl>
          </div>
        ))}
      </div>

      {highlights.length > 0 && (
        <div className="pv-sum-hl">
          <h3>Para rever</h3>
          <ol>
            {highlights.map((i) => {
              const c = scores[i.cand]?.candidate;
              return (
                <li key={i.claim.id} className="pv-cv" style={c ? candVars(c) : undefined}>
                  <div>
                    <p className="pv-sum-hl-who">
                      <VerdictSeal verdict={i.claim.verdict!} size="sm" />
                      <i className="pv-dot" aria-hidden="true" />
                      <b>{c?.name}</b>
                      <span className="pv-grow" />
                      <TimeChip label={fmtTime(videoSeconds(i.claim.start_ms, { offset_s: offset }))} onClick={() => onSeekMs(i.claim.start_ms)} quiet />
                    </p>
                    <p className="pv-sum-hl-quote">“{i.claim.quote}”</p>
                    <button type="button" className="pv-link" onClick={() => onOpen(i.claim.id)}>
                      Ver checagem
                      <IconChevron size={12} />
                    </button>
                  </div>
                </li>
              );
            })}
          </ol>
        </div>
      )}
    </section>
  );
});
