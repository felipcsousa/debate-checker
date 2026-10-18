"use client";

import { memo, type CSSProperties } from "react";
import type { DebateStatus } from "@debate/shared";
import { STATUS_LABEL, fmtTime } from "@/lib/format";
import { initials } from "@/lib/color";
import type { CandidateScore, Headline } from "@/lib/score";
import { Avatar, IconInfo, candVars, fmtPct } from "./ui";

/** Bloco lateral do placar: identidade do candidato e a nota. */
function CandBlock({ score, side, loaded }: { score: CandidateScore; side: "a" | "b"; loaded: boolean }) {
  const c = score.candidate;
  return (
    <div className={`pv-cb is-${side} pv-cv`} style={candVars(c)}>
      <Avatar candidate={c} size={44} />
      <div className="pv-cb-id">
        <span className="pv-cb-name" title={c.name}>
          {c.name}
        </span>
        {c.party && <span className="pv-cb-party">{c.party}</span>}
      </div>
      <div className="pv-cb-score">
        <b className="pv-cb-num">{loaded ? fmtPct(score.overall) : "—"}</b>
        <small>nota</small>
      </div>
    </div>
  );
}

function HeadlineText({ headline }: { headline: Headline }) {
  if (headline.kind === "waiting") return <>Aguardando as primeiras falas</>;
  if (headline.kind === "tie") return <>Empate técnico</>;
  const { leader, diff } = headline;
  return (
    <>
      <span className="pv-cv pv-hl-name" style={candVars(leader.candidate)}>
        {leader.candidate.name}
      </span>{" "}
      lidera por <span className="pv-num">{diff}</span> {diff === 1 ? "ponto" : "pontos"}
    </>
  );
}

const TICKS = [0, 10, 20, 30, 40, 50, 60, 70, 80, 90, 100];

/** Régua 0–100: cada candidato é um marcador na sua nota (as notas são independentes, não fatias). */
function Scale({ scores, loaded }: { scores: CandidateScore[]; loaded: boolean }) {
  const placed = loaded ? scores.filter((s) => s.overall != null) : [];
  const values = placed.map((s) => s.overall!);
  const lo = values.length > 1 ? Math.min(...values) : null;
  const hi = values.length > 1 ? Math.max(...values) : null;
  const label = scores
    .map((s) => `${s.candidate.name}: ${s.overall == null || !loaded ? "sem nota ainda" : `nota ${Math.round(s.overall)} de 100`}`)
    .join("; ");
  return (
    <div className="pv-scale" role="img" aria-label={`Notas do debate numa escala de 0 a 100. ${label}`}>
      <div className="pv-scale-track">
        {TICKS.map((t) => (
          <span key={t} className={`pv-scale-tick ${t % 50 === 0 ? "is-major" : ""}`} style={{ left: `${t}%` }} />
        ))}
        {lo != null && hi != null && hi > lo && <span className="pv-scale-gap" style={{ left: `${lo}%`, width: `${hi - lo}%` }} />}
        {placed.map((s) => {
          const v = Math.max(0, Math.min(100, s.overall!));
          const end = hi != null && lo != null && hi > lo && s.overall === lo;
          return (
            <span
              key={s.candidate.id}
              className={`pv-scale-mk pv-cv ${end ? "is-low" : ""}`}
              style={{ ...candVars(s.candidate), left: `${v}%` } as CSSProperties}
            >
              <em>{initials(s.candidate.name)}</em>
            </span>
          );
        })}
      </div>
      <div className="pv-scale-axis" aria-hidden="true">
        <span>0</span>
        <span>50</span>
        <span>100</span>
      </div>
    </div>
  );
}

export const Scorebar = memo(function Scorebar({
  scores,
  headline,
  status,
  elapsedS,
  loaded,
  evaluated,
  checked,
  onHow,
}: {
  scores: CandidateScore[];
  headline: Headline;
  status: DebateStatus;
  elapsedS: number;
  loaded: boolean;
  evaluated: number;
  checked: number;
  onHow: () => void;
}) {
  const first = scores[0];
  const last = scores.length > 1 ? scores[scores.length - 1] : null;

  return (
    <section className="pv-score" aria-label="Placar do debate">
      <div className="pv-score-grid">
        {first && <CandBlock score={first} side="a" loaded={loaded} />}
        <div className="pv-score-mid">
          <p className="pv-headline" role="status" aria-live="polite">
            {loaded ? <HeadlineText headline={headline} /> : <span className="pv-dim">Carregando placar…</span>}
          </p>
          <Scale scores={scores} loaded={loaded} />
          <p className="pv-score-meta">
            <span className={`pv-live pv-live-${status}`}>
              {status === "live" && <span className="pv-live-dot" aria-hidden="true" />}
              {STATUS_LABEL[status]}
            </span>
            {elapsedS > 0 && <span className="pv-tabular">{fmtTime(elapsedS)} de debate</span>}
            {loaded && (
              <span className="pv-hide-md">
                {checked} {checked === 1 ? "checagem" : "checagens"}, {evaluated} {evaluated === 1 ? "fala avaliada" : "falas avaliadas"}
              </span>
            )}
            <button type="button" className="pv-link pv-how" onClick={onHow}>
              <IconInfo size={14} />
              Como calculamos
            </button>
          </p>
        </div>
        {last && <CandBlock score={last} side="b" loaded={loaded} />}
      </div>
    </section>
  );
});
