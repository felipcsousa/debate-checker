"use client";

import { memo } from "react";
import { videoSeconds, type Verdict } from "@debate/shared";
import { fmtTime } from "@/lib/format";
import type { ClaimItem } from "@/lib/live";
import type { CandidateScore, Headline } from "@/lib/score";
import { resultPayload } from "@/lib/share";
import { ShareClaimButton } from "./Cards";
import { Tally } from "./Scorebar";
import { ShareMenu, WhatsAppButton } from "./ShareMenu";
import { Avatar, CandTag, IconChevron, IconShare, TimeChip, VerdictSeal, candVars, fmtPct } from "./ui";

/** Peso de destaque: o que mais interessa rever depois do debate. */
const NOTABLE: Partial<Record<Verdict, number>> = { falso: 0, enganoso: 1, impreciso: 2 };
const MAX_HIGHLIGHTS = 5;

function finalHeadline(h: Headline): string {
  if (h.kind === "waiting" || h.kind === "pre" || h.kind === "insufficient") return "Sem avaliações suficientes para um placar final";
  if (h.kind === "tie") return "Empate técnico no placar final";
  return `${h.leader.candidate.name} termina à frente por ${h.diff} ${h.diff === 1 ? "ponto" : "pontos"}`;
}

/** Texto do placar final para compartilhar: manchete + uma linha por candidato. */
function resultLines(scores: CandidateScore[]): string[] {
  return scores.map((s) => {
    const nota = s.overall == null ? "sem nota" : `nota final ${fmtPct(s.overall)}`;
    return `${s.candidate.name}: ${nota} · ${s.checked} ${s.checked === 1 ? "checagem" : "checagens"}`;
  });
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
  byTurn = false,
}: {
  scores: CandidateScore[];
  headline: Headline;
  claimItems: ClaimItem[];
  durationS: number;
  offset: number;
  onSeekMs: (ms: number) => void;
  onOpen: (claimId: number) => void;
  /** v2: a nota vem de turnos, não de falas */
  byTurn?: boolean;
}) {
  const totalSpeak = scores.reduce((a, s) => a + s.speakMs, 0);
  const checked = scores.reduce((a, s) => a + s.checked, 0);
  const headlineText = finalHeadline(headline);
  const getResult = () => resultPayload(headlineText, headlineText, resultLines(scores));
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
        {headlineText}
      </h2>
      <div className="pv-sum-share">
        <ShareMenu getPayload={getResult} className="pv-claim-share pv-sum-sharebtn" ariaLabel="Compartilhar o resultado do debate">
          <IconShare size={14} />
          <span>Compartilhar resultado</span>
        </ShareMenu>
        <WhatsAppButton getPayload={getResult} className="pv-claim-share pv-sum-sharebtn pv-share-wa" />
      </div>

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
                <dt>{byTurn ? "Turnos avaliados" : "Falas avaliadas"}</dt>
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
                      <CandTag candidate={c} />
                      <span className="pv-grow" />
                      <TimeChip label={fmtTime(videoSeconds(i.claim.start_ms, { offset_s: offset }))} onClick={() => onSeekMs(i.claim.start_ms)} quiet />
                    </p>
                    <p className="pv-sum-hl-quote">“{i.claim.quote}”</p>
                    <div className="pv-sum-hl-actions">
                      <button type="button" className="pv-link" onClick={() => onOpen(i.claim.id)}>
                        Ver checagem
                        <IconChevron size={12} />
                      </button>
                      {c && <ShareClaimButton claim={i.claim} cand={c} />}
                    </div>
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
