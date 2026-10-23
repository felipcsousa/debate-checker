"use client";

import { memo, type CSSProperties } from "react";
import { fmtTime } from "@/lib/format";
import { METRICS, type CandidateScore, type MetricDef, type MetricValue } from "@/lib/score";
import { IconInfo, candVars, fmtPct } from "./ui";

/** Placar de qualquer versão: as métricas são indexadas pelas chaves da lista (`defs`) em uso. */
type ScoreLike = Omit<CandidateScore, "metrics"> & { metrics: Record<string, MetricValue> };
type DefLike = MetricDef<string>;

const UNIT_WORDS: Record<MetricDef["unit"], [string, string]> = {
  checagem: ["checagem", "checagens"],
  fala: ["fala", "falas"],
  turno: ["turno", "turnos"],
  proposta: ["proposta", "propostas"],
};

const baseLabel = (m: DefLike, v: MetricValue, s: ScoreLike) => {
  const n = v.n;
  const word = UNIT_WORDS[m.unit][n === 1 ? 0 : 1];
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

function DuelRow({ metric, a, b, maxW }: { metric: DefLike; a: ScoreLike; b: ScoreLike; maxW: number }) {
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
        <small className="pv-weight" style={{ "--w": `${(metric.weight / maxW) * 100}%` } as CSSProperties}>
          peso <b>{metric.weight}</b>
        </small>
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

function MultiRow({ metric, scores, maxW }: { metric: DefLike; scores: ScoreLike[]; maxW: number }) {
  return (
    <div className="pv-mrow-multi">
      <div className="pv-mlabel is-row">
        <span title={metric.help}>{metric.label}</span>
        <small className="pv-weight" style={{ "--w": `${(metric.weight / maxW) * 100}%` } as CSSProperties}>
          peso <b>{metric.weight}</b>
        </small>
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

/** Tempo de fala por candidato: nome, fatia proporcional do tempo e mm:ss alinhado à direita (tabular). */
function SpeakRow({ scores }: { scores: ScoreLike[] }) {
  const total = scores.reduce((a, s) => a + s.speakMs, 0);
  return (
    <div className="pv-speak" role="group" aria-label="Tempo de fala">
      <div className="pv-speak-head">
        <span>Tempo de fala</span>
        <small>{total > 0 ? "todas as falas" : "sem falas ainda"}</small>
      </div>
      {scores.map((s) => {
        const pct = total > 0 ? (s.speakMs / total) * 100 : 0;
        return (
          <div key={s.candidate.id} className="pv-speak-row pv-cv" style={candVars(s.candidate)}>
            <span className="pv-speak-name" title={s.candidate.name}>
              {s.candidate.name}
            </span>
            <span className="pv-speak-track" aria-hidden="true">
              <span style={{ transform: `scaleX(${pct / 100})` }} />
            </span>
            <small className="pv-speak-pct">{total > 0 ? `${Math.round(pct)}%` : "—"}</small>
            <b className="pv-speak-time">{fmtTime(s.speakMs / 1000)}</b>
          </div>
        );
      })}
    </div>
  );
}

export const Metrics = memo(function Metrics({
  scores,
  loaded,
  onHow,
  defs = METRICS,
}: {
  scores: ScoreLike[];
  loaded: boolean;
  onHow: () => void;
  /** Métricas exibidas (v1 por padrão; a v2 passa METRICS_V2, com "Propostas"). */
  defs?: DefLike[];
}) {
  const duel = scores.length === 2;
  const maxW = Math.max(1, ...defs.map((m) => m.weight));
  return (
    <section className="pv-metrics" aria-label="Métricas">
      <header className="pv-sec-head">
        <h2>{duel ? "Métricas do duelo" : "Métricas"}</h2>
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
            {defs.map((m) =>
              duel ? <DuelRow key={m.key} metric={m} a={scores[0]} b={scores[1]} maxW={maxW} /> : <MultiRow key={m.key} metric={m} scores={scores} maxW={maxW} />,
            )}
          </div>
          <SpeakRow scores={scores} />
        </>
      )}
    </section>
  );
});
