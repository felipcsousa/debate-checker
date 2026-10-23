"use client";

import { memo, useEffect, useMemo, useState, type MouseEvent } from "react";
import type { Candidate, Verdict } from "@debate/shared";
import { VERDICT_ORDER, fmtTime } from "@/lib/format";
import { VERDICT_SHORT, candVars, shortName } from "./ui";

export interface TimelineMarker {
  id: number;
  /** Posição no vídeo, em segundos. */
  s: number;
  verdict: Verdict | null; // null = ainda verificando
  cand: number; // índice do candidato (faixa)
  dup: boolean;
  label: string;
}

export interface TimelineSpan {
  cand: number;
  s: number;
  e: number;
}

/** Bloco do trilho: um turno de fala, em segundos de vídeo. `cand` -1 = mediação/outros (bloco neutro). */
export interface RailBlock {
  cand: number;
  s: number;
  e: number;
}

const STEPS = [30, 60, 120, 300, 600, 900, 1800, 3600, 7200];

function Playhead({ getTime, total }: { getTime: () => number | null; total: number }) {
  const [t, setT] = useState<number | null>(null);
  useEffect(() => {
    const tick = () => {
      if (document.hidden) return;
      const v = getTime();
      setT((p) => (v == null ? null : p != null && Math.abs(p - v) < 0.4 ? p : v));
    };
    tick();
    const id = setInterval(tick, 1000);
    return () => clearInterval(id);
  }, [getTime]);
  if (t == null || t < 1 || total <= 0) return null;
  const left = Math.max(0, Math.min(100, (t / total) * 100));
  return (
    <span className="pv-tl-head" style={{ left: `${left}%` }} aria-hidden="true">
      <span className="pv-tl-head-time">{fmtTime(t)}</span>
    </span>
  );
}

export const Timeline = memo(function Timeline({
  candidates,
  markers,
  spans,
  totalS,
  getTime,
  onSeek,
  onPick,
}: {
  candidates: Candidate[];
  markers: TimelineMarker[];
  spans: TimelineSpan[];
  totalS: number;
  getTime: () => number | null;
  onSeek: (s: number) => void;
  onPick: (claimId: number) => void;
}) {
  const ticks = useMemo(() => {
    const step = STEPS.find((s) => totalS / s <= 7) ?? STEPS[STEPS.length - 1];
    const out: number[] = [];
    for (let t = 0; t <= totalS; t += step) out.push(t);
    return out;
  }, [totalS]);

  const lanes = candidates.map((c, i) => ({ c, i }));
  const top = lanes.slice(0, 1);
  const rest = lanes.slice(1);

  const pct = (s: number) => `${Math.max(0, Math.min(100, (s / totalS) * 100))}%`;

  const seekFromLane = (e: MouseEvent<HTMLDivElement>) => {
    if ((e.target as HTMLElement).closest("button")) return;
    const r = e.currentTarget.getBoundingClientRect();
    if (r.width <= 0) return;
    onSeek(Math.max(0, Math.min(totalS, ((e.clientX - r.left) / r.width) * totalS)));
  };

  const lane = ({ c, i }: { c: Candidate; i: number }, edge: "up" | "down") => (
    <div key={c.id} className={`pv-tl-lane is-${edge} pv-cv`} onClick={seekFromLane} style={candVars(c)}>
      <span className="pv-tl-tag">{c.name}</span>
      {spans
        .filter((s) => s.cand === i)
        .map((s, k) => (
          <span key={k} className="pv-tl-span" style={{ left: pct(s.s), width: `max(2px, calc(${pct(s.e)} - ${pct(s.s)}))` }} aria-hidden="true" />
        ))}
      {markers
        .filter((m) => m.cand === i)
        .map((m) => (
            <button
              key={m.id}
              type="button"
              className={`pv-pin ${m.verdict ? `pv-v-${m.verdict}` : "is-pending"} ${m.dup ? "is-dup" : ""}`}
              style={{ left: pct(m.s) }}
              onClick={() => {
                onSeek(m.s);
                onPick(m.id);
              }}
              title={m.label}
              aria-label={m.label}
            >
              <i aria-hidden="true" />
            </button>
        ))}
    </div>
  );

  return (
    <section className="pv-tl" aria-label="Linha do tempo do debate">
      <header className="pv-sec-head">
        <h2>Linha do tempo</h2>
        <ul className="pv-tl-legend" aria-hidden="true">
          {VERDICT_ORDER.map((v) => (
            <li key={v} className={`pv-v-${v}`}>
              <i className="pv-tl-key" />
              {VERDICT_SHORT[v]}
            </li>
          ))}
        </ul>
      </header>
      <div className="pv-tl-body">
        <div className="pv-tl-inner">
        {top.map((l) => lane(l, "up"))}
        <div className="pv-tl-axis" aria-hidden="true">
          {ticks.map((t) => (
            <span key={t} style={{ left: pct(t) }} className={t === 0 ? "is-first" : ""}>
              {fmtTime(t)}
            </span>
          ))}
        </div>
        {rest.map((l) => lane(l, "down"))}
        <Playhead getTime={getTime} total={totalS} />
        </div>
      </div>
      <p className="pv-hint">Clique em um marcador para abrir a checagem e ir ao trecho. As faixas claras mostram quem estava com a palavra.</p>
    </section>
  );
});

/**
 * Trilho do debate (sob o vídeo): cada turno é um bloco com largura proporcional à duração, na cor de quem falou;
 * as checagens são marcas de veredito sobre o trilho. Clicar no trilho leva o vídeo àquele instante; uma marca também
 * abre a checagem. Os blocos não entram na ordem de tabulação (a transcrição tem os horários); as marcas sim.
 */
export const Rail = memo(function Rail({
  candidates,
  blocks,
  markers,
  totalS,
  getTime,
  onSeek,
  onPick,
}: {
  candidates: Candidate[];
  blocks: RailBlock[];
  markers: TimelineMarker[];
  totalS: number;
  getTime: () => number | null;
  onSeek: (s: number) => void;
  onPick: (claimId: number) => void;
}) {
  const ticks = useMemo(() => {
    const step = STEPS.find((s) => totalS / s <= 8) ?? STEPS[STEPS.length - 1];
    const out: number[] = [];
    for (let t = 0; t <= totalS; t += step) out.push(t);
    return out;
  }, [totalS]);
  const pct = (s: number) => `${Math.max(0, Math.min(100, (s / totalS) * 100))}%`;

  const seekFromTrack = (e: MouseEvent<HTMLDivElement>) => {
    if ((e.target as HTMLElement).closest("button")) return;
    const r = e.currentTarget.getBoundingClientRect();
    if (r.width <= 0) return;
    onSeek(Math.max(0, Math.min(totalS, ((e.clientX - r.left) / r.width) * totalS)));
  };

  return (
    <section className="pv-rail" aria-label="Trilho do debate">
      <header className="pv-rail-head">
        <h2>Trilho do debate</h2>
        <ul className="pv-rail-key" aria-hidden="true">
          {candidates.map((c) => (
            <li key={c.id} className="pv-cv" style={candVars(c)}>
              <i className="pv-dot" />
              {shortName(c.name)}
            </li>
          ))}
        </ul>
      </header>
      <div className="pv-rail-body" onClick={seekFromTrack}>
        <div className="pv-rail-marks">
          {markers.map((m) => (
            <button
              key={m.id}
              type="button"
              className={`pv-rail-mk ${m.verdict ? `pv-v-${m.verdict}` : "is-pending"} ${m.dup ? "is-dup" : ""}`}
              style={{ left: pct(m.s) }}
              onClick={() => {
                onSeek(m.s);
                onPick(m.id);
              }}
              title={m.label}
              aria-label={m.label}
            >
              <i aria-hidden="true" />
            </button>
          ))}
        </div>
        <div className="pv-rail-track" aria-hidden="true">
          {blocks.map((b, k) => {
            const c = b.cand >= 0 ? candidates[b.cand] : null;
            return (
              <span
                key={k}
                className={`pv-rail-blk ${c ? "pv-cv" : "is-host"}`}
                style={{ ...(c ? candVars(c) : null), left: pct(b.s), width: `max(2px, calc(${pct(b.e)} - ${pct(b.s)}))` }}
              />
            );
          })}
        </div>
        <div className="pv-tl-axis" aria-hidden="true">
          {ticks.map((t) => (
            <span key={t} style={{ left: pct(t) }} className={t === 0 ? "is-first" : ""}>
              {fmtTime(t)}
            </span>
          ))}
        </div>
        <Playhead getTime={getTime} total={totalS} />
      </div>
    </section>
  );
});
