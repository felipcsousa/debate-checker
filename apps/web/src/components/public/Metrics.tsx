"use client";

import { memo, type CSSProperties } from "react";
import { fmtTime } from "@/lib/format";
import { METRICS, type CandidateScore, type MetricDef, type MetricValue } from "@/lib/score";
import { IconInfo, candVars, fmtPct } from "./ui";

const baseLabel = (m: MetricDef, v: MetricValue, s: CandidateScore) => {
  const n = v.n;
  const word = m.unit === "checagem" ? (n === 1 ? "checagem" : "checagens") : n === 1 ? "fala" : "falas";
  let label = `${n} ${word}`;
  if (m.key === "veracity") {
    if (s.verdicts.sem_dados > 0) label += ` · ${s.verdicts.sem_dados} sem dados`;
    if (s.failed > 0) label += ` · ${s.failed} com erro`;
  }
  return label;
};

function Half({ value, side }: { value: number | null; side: "l" | "r" }) {
  const w = value == null ? 0 : Math.max(0, Math.min(100, value));
  return (
    <span className={`pv-half is-${side}`}>
      <span className="pv-half-fill" style={{ transform: `scaleX(${w / 100})` }} />
    </span>
  );
}

function DuelRow({ metric, a, b }: { metric: MetricDef; a: CandidateScore; b: CandidateScore }) {
  const va = a.metrics[metric.key];
  const vb = b.metrics[metric.key];
  const lead = va.value != null && vb.value != null && Math.round(va.value) !== Math.round(vb.value) ? (va.value > vb.value ? "a" : "b") : null;
  return (
    <div className="pv-mrow" role="group" aria-label={`${metric.label}: ${a.candidate.name} ${fmtPct(va.value)}, ${b.candidate.name} ${fmtPct(vb.value)}`}>
      <div className={`pv-mval is-l pv-cv ${lead === "a" ? "is-lead" : ""}`} style={candVars(a.candidate)}>
        <b>{fmtPct(va.value)}</b>
        <small>{baseLabel(metric, va, a)}</small>
      </div>
      <div className="pv-mlabel">
        <span title={metric.help}>{metric.label}</span>
        <small>peso {metric.weight}</small>
      </div>
      <div className={`pv-mval is-r pv-cv ${lead === "b" ? "is-lead" : ""}`} style={candVars(b.candidate)}>
        <b>{fmtPct(vb.value)}</b>
        <small>{baseLabel(metric, vb, b)}</small>
      </div>
      <div className="pv-mbars" aria-hidden="true">
        <span className="pv-cv" style={candVars(a.candidate)}>
          <Half value={va.value} side="l" />
        </span>
        <span className="pv-cv" style={candVars(b.candidate)}>
          <Half value={vb.value} side="r" />
        </span>
      </div>
    </div>
  );
}

function MultiRow({ metric, scores }: { metric: MetricDef; scores: CandidateScore[] }) {
  return (
    <div className="pv-mrow-multi">
      <div className="pv-mlabel is-row">
        <span title={metric.help}>{metric.label}</span>
        <small>peso {metric.weight}</small>
      </div>
      {scores.map((s) => {
        const v = s.metrics[metric.key];
        return (
          <div className="pv-mm pv-cv" key={s.candidate.id} style={candVars(s.candidate)}>
            <span className="pv-mm-name">{s.candidate.name}</span>
            <span className="pv-mm-track" aria-hidden="true">
              <span style={{ width: `${v.value ?? 0}%` }} />
            </span>
            <b>{fmtPct(v.value)}</b>
            <small>{baseLabel(metric, v, s)}</small>
          </div>
        );
      })}
    </div>
  );
}

function SpeakRow({ scores }: { scores: CandidateScore[] }) {
  const total = scores.reduce((a, s) => a + s.speakMs, 0);
  const pct = (s: CandidateScore) => (total > 0 ? (s.speakMs / total) * 100 : 100 / scores.length);
  return (
    <div className="pv-mrow pv-speak" role="group" aria-label="Tempo de fala">
      <div className="pv-mval is-l">
        <b>{scores[0] ? fmtTime(scores[0].speakMs / 1000) : "—"}</b>
        <small>{scores[0] && total > 0 ? `${Math.round(pct(scores[0]))}% do tempo` : "sem falas ainda"}</small>
      </div>
      <div className="pv-mlabel">
        <span>Tempo de fala</span>
        <small>todas as falas</small>
      </div>
      <div className="pv-mval is-r">
        <b>{scores.length > 1 ? fmtTime(scores[scores.length - 1].speakMs / 1000) : "—"}</b>
        <small>{scores.length > 1 && total > 0 ? `${Math.round(pct(scores[scores.length - 1]))}% do tempo` : "sem falas ainda"}</small>
      </div>
      <div className="pv-speakbar" aria-hidden="true">
        {scores.map((s) => (
          <span key={s.candidate.id} className="pv-cv" style={{ ...candVars(s.candidate), flexGrow: pct(s) || 1 } as CSSProperties} />
        ))}
      </div>
    </div>
  );
}

export const Metrics = memo(function Metrics({
  scores,
  loaded,
  onHow,
}: {
  scores: CandidateScore[];
  loaded: boolean;
  onHow: () => void;
}) {
  const duel = scores.length === 2;
  return (
    <section className="pv-metrics" aria-label="Métricas em duelo">
      <header className="pv-sec-head">
        <h2>Métricas do duelo</h2>
        <button type="button" className="pv-link" onClick={onHow}>
          <IconInfo size={14} />
          Como calculamos
        </button>
      </header>
      {!loaded ? (
        <p className="pv-empty">Carregando métricas…</p>
      ) : (
        <>
          <div className="pv-mlist">
            {METRICS.map((m) =>
              duel ? <DuelRow key={m.key} metric={m} a={scores[0]} b={scores[1]} /> : <MultiRow key={m.key} metric={m} scores={scores} />,
            )}
          </div>
          <SpeakRow scores={scores} />
        </>
      )}
    </section>
  );
});
