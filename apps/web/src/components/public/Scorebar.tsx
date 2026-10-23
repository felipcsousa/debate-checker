"use client";

import { memo, useEffect, useState } from "react";
import { fmtTime, orderVerdicts } from "@/lib/format";
import { preDebateText } from "@/lib/live";
import type { CandidateScore, Headline } from "@/lib/score";
import { Avatar, IconInfo, VERDICT_ICON, VERDICT_SHORT, candVars, fmtPct } from "./ui";

/** Ordem do placar de vereditos: o que pesa contra primeiro. */
const TALLY = orderVerdicts({ falso: 0, enganoso: 1, impreciso: 2, verdadeiro: 3, sem_dados: 4 });

export function Tally({ score, compact = false }: { score: CandidateScore; compact?: boolean }) {
  const items = TALLY.filter((v) => score.verdicts[v] > 0);
  if (items.length === 0) return <span className="pv-tally is-empty">{compact ? "sem checagens" : "Nenhuma checagem ainda"}</span>;
  const label = items.map((v) => `${score.verdicts[v]} ${VERDICT_SHORT[v].toLowerCase()}`).join(", ");
  return (
    <span className="pv-tally" role="img" aria-label={`Checagens: ${label}`}>
      {items.map((v) => {
        const Icon = VERDICT_ICON[v];
        return (
          <span key={v} className={`pv-tally-i pv-v-${v}`} title={`${score.verdicts[v]} ${VERDICT_SHORT[v].toLowerCase()}`}>
            <Icon size={11} />
            <b>{score.verdicts[v]}</b>
          </span>
        );
      })}
    </span>
  );
}

/** Bloco lateral do placar: identidade, quem fala agora, nota e vereditos. */
function CandBlock({ score, side, loaded, speaking }: { score: CandidateScore; side: "a" | "b"; loaded: boolean; speaking: boolean }) {
  const c = score.candidate;
  return (
    <div className={`pv-cb is-${side} pv-cv ${speaking ? "is-speaking" : ""}`} style={candVars(c)}>
      <span className="pv-cb-av">
        <Avatar candidate={c} size={52} />
      </span>
      <div className="pv-cb-id">
        <span className="pv-cb-name" title={c.name}>
          {c.name}
          {c.party && <small>{c.party}</small>}
        </span>
        <span className="pv-cb-sub">
          {speaking ? (
            <span className="pv-cb-speaking">
              <span className="pv-live-dot" aria-hidden="true" />
              com a palavra
            </span>
          ) : (
            <span className="pv-cb-time">{score.speakMs > 0 ? `${fmtTime(score.speakMs / 1000)} de fala` : "ainda não falou"}</span>
          )}
        </span>
        {loaded && <Tally score={score} compact />}
      </div>
      <div className="pv-cb-score">
        <b className="pv-cb-num">{loaded ? fmtPct(score.overall) : "—"}</b>
        <small>nota</small>
      </div>
    </div>
  );
}

/**
 * "Hoje"/"amanhã" depende do relógio: null até montar (o HTML vem da CDN e não pode congelar um
 * "agora"), depois confere a cada minuto. Corrigido pelo relógio do servidor (`skewMs`).
 */
function useNowMinute(skewMs: number): number | null {
  const [now, setNow] = useState<number | null>(null);
  useEffect(() => {
    const tick = () => setNow(Date.now() + skewMs);
    tick();
    const t = setInterval(tick, 60_000);
    return () => clearInterval(t);
  }, [skewMs]);
  return now;
}

function PreHeadline({ startsAt, skewMs }: { startsAt: string | null; skewMs: number }) {
  const now = useNowMinute(skewMs);
  return <>{preDebateText(startsAt, now)}</>;
}

function HeadlineText({ headline, skewMs }: { headline: Headline; skewMs: number }) {
  if (headline.kind === "pre") return <PreHeadline startsAt={headline.startsAt} skewMs={skewMs} />;
  if (headline.kind === "waiting") return <>Avaliando as primeiras falas</>;
  if (headline.kind === "insufficient") return <>Sem avaliações suficientes</>;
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

const TICKS = [0, 25, 50, 75, 100];

/**
 * Barra de duelo 0–100: uma barra por candidato, na cor dele, até a sua nota (as notas são independentes,
 * não fatias de um todo). Com 3 ou mais candidatos as barras empilham do mesmo jeito.
 */
function Scale({ scores, loaded }: { scores: CandidateScore[]; loaded: boolean }) {
  const label = scores
    .map((s) => `${s.candidate.name}: ${s.overall == null || !loaded ? "sem nota ainda" : `nota ${Math.round(s.overall)} de 100`}`)
    .join("; ");
  return (
    <div className="pv-scale" role="img" aria-label={`Notas do debate numa escala de 0 a 100. ${label}`}>
      <div className="pv-scale-track" data-n={scores.length}>
        {TICKS.map((t) => (
          <span key={t} className="pv-scale-tick" style={{ left: `${t}%` }} />
        ))}
        {scores.map((s) => {
          const v = loaded && s.overall != null ? Math.max(0, Math.min(100, s.overall)) : 0;
          return (
            <span key={s.candidate.id} className="pv-scale-row pv-cv" style={candVars(s.candidate)}>
              <span className="pv-scale-bar" style={{ transform: `scaleX(${v / 100})` }} />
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
  loaded,
  speakingId,
  skewMs,
  onHow,
  eyebrow,
  revised = false,
}: {
  scores: CandidateScore[];
  headline: Headline;
  loaded: boolean;
  /** candidato com a palavra agora (ao vivo) */
  speakingId: string | null;
  /** diferença servidor − cliente (ms), para o horário previsto do debate */
  skewMs: number;
  onHow: () => void;
  /** Legenda sob a manchete, só onde há as duas versões ("Placar revisado (v2)" / "Placar ao vivo (v1)"). */
  eyebrow?: string;
  /** placar da v2: o título continua visível no modo TV */
  revised?: boolean;
}) {
  const first = scores[0];
  const last = scores.length > 1 ? scores[scores.length - 1] : null;
  const middle = scores.slice(1, -1);

  return (
    <section className="pv-score" aria-label="Placar do debate">
      <div className="pv-score-grid">
        {first && <CandBlock score={first} side="a" loaded={loaded} speaking={speakingId === first.candidate.id} />}
        <div className="pv-score-mid">
          <p className="pv-headline" role="status" aria-live="polite">
            {loaded ? <HeadlineText headline={headline} skewMs={skewMs} /> : <span className="pv-dim">Carregando placar…</span>}
          </p>
          {eyebrow && (
            <p className="pv-score-eyebrow" data-v2={revised ? "" : undefined}>
              {eyebrow}
            </p>
          )}
          <Scale scores={scores} loaded={loaded} />
          {middle.length > 0 && (
            <p className="pv-score-more">
              {middle.map((s) => (
                <span key={s.candidate.id} className="pv-cv" style={candVars(s.candidate)}>
                  <i className="pv-dot" aria-hidden="true" />
                  <em>{s.candidate.name}</em> <b>{loaded ? fmtPct(s.overall) : "—"}</b>
                </span>
              ))}
            </p>
          )}
          <button type="button" className="pv-link pv-how" onClick={onHow}>
            <IconInfo size={14} />
            Como calculamos a nota
          </button>
        </div>
        {last && <CandBlock score={last} side="b" loaded={loaded} speaking={speakingId === last.candidate.id} />}
      </div>
    </section>
  );
});
