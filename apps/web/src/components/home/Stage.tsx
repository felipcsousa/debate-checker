import Link from "next/link";
import { isRunning, type Candidate } from "@debate/shared";
import { fmtTime } from "@/lib/format";
import { type Headline } from "@/lib/score";
import { METRICS_V2, type CandidateScoreV2 } from "@/lib/score-v2";
import { Avatar } from "@/components/public/ui";
import { candStyle as candVars } from "./cand-style";
import { Countdown } from "./Countdown";
import { longDate, shortDate, statusLabel, weekdayShort, whenText, type Entry } from "./entries";
import type { StageData } from "./stage-data";

function Arrow() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
      <path d="M5 12h14M13 6l6 6-6 6" />
    </svg>
  );
}

function headlineText(h: Headline): React.ReactNode {
  switch (h.kind) {
    case "lead":
      return (
        <>
          <span className="pv-cv hp-lead-name" style={candVars(h.leader.candidate)}>
            {h.leader.candidate.name}
          </span>{" "}
          lidera por <span className="pv-num">{h.diff}</span> {h.diff === 1 ? "ponto" : "pontos"}
        </>
      );
    case "tie":
      return "Empate técnico";
    case "insufficient":
      return "Sem avaliações suficientes para um placar";
    case "pre":
      return "Antes do debate";
    default:
      return "Avaliando as primeiras falas";
  }
}

const pct = (n: number | null | undefined) => (n == null ? null : Math.max(0, Math.min(100, n)));

/** Uma coluna do confronto: rosto, nome, nota e tempo de fala. */
function Side({ c, score, maxSpeakMs, live }: { c: Candidate; score: CandidateScoreV2 | null; maxSpeakMs: number; live: boolean }) {
  const overall = pct(score?.overall);
  const speak = score && score.speakMs > 0 ? score.speakMs : null;
  return (
    <div className="hp-side pv-cv" style={candVars(c)}>
      <Avatar candidate={c} size={104} />
      <h3 className="hp-name">{c.name}</h3>
      {c.party && <p className="hp-party">{c.party}</p>}
      {score && (
        <>
          <p className="hp-score" aria-label={overall == null ? "Sem nota ainda" : `Nota ${Math.round(overall)} de 100`}>
            <span className="hp-score-n pv-tabular">{overall == null ? "—" : Math.round(overall)}</span>
            <span className="hp-score-of" aria-hidden="true">
              /100
            </span>
          </p>
          <div className="hp-meter" aria-hidden="true">
            <i style={{ width: `${overall ?? 0}%` }} />
          </div>
          <p className="hp-speak">
            <span>{live ? "Falou até agora" : "Tempo de fala"}</span>
            <span className="hp-speak-rail" aria-hidden="true">
              <i style={{ width: speak ? `${Math.max(3, Math.round((speak / maxSpeakMs) * 100))}%` : "0%" }} />
            </span>
            <span className="hp-speak-t pv-tabular">{speak ? fmtTime(speak / 1000) : "—"}</span>
          </p>
        </>
      )}
    </div>
  );
}

/** Comparativo das seis métricas: o valor de cada um nas pontas e as barras saindo do centro. */
function MetricRows({ scores }: { scores: CandidateScoreV2[] }) {
  const [a, b] = scores as [CandidateScoreV2, CandidateScoreV2];
  return (
    <ul className="hp-metrics" aria-label="Nota por métrica">
      {METRICS_V2.map((m) => {
        const va = pct(a.metrics[m.key].value);
        const vb = pct(b.metrics[m.key].value);
        return (
          <li key={m.key} className="hp-metric">
            <span className="hp-metric-v pv-tabular pv-cv" style={candVars(a.candidate)}>
              {va == null ? "—" : Math.round(va)}
            </span>
            <span className="hp-metric-mid">
              <span className="hp-metric-lbl">
                {m.label} <span className="hp-metric-w pv-tabular">{m.weight}%</span>
              </span>
              <span className="hp-metric-bars" aria-hidden="true">
                <span className="hp-half is-a" style={candVars(a.candidate)}>
                  <i style={{ width: `${va ?? 0}%` }} />
                </span>
                <span className="hp-half is-b" style={candVars(b.candidate)}>
                  <i style={{ width: `${vb ?? 0}%` }} />
                </span>
              </span>
            </span>
            <span className="hp-metric-v pv-tabular pv-cv" style={candVars(b.candidate)}>
              {vb == null ? "—" : Math.round(vb)}
            </span>
          </li>
        );
      })}
    </ul>
  );
}

/** Centro do confronto: o relógio do debate (tempo no ar, horário marcado ou data em que aconteceu). */
function Clock({ e, today, data }: { e: Entry; today: string; data: StageData | null }) {
  if (isRunning(e.status)) {
    const min = data?.audioMs != null ? Math.floor(data.audioMs / 60_000) : null;
    return (
      <div className="hp-mid" role="group" aria-label="Tempo de debate">
        <span className="hp-mid-big pv-tabular">{min != null && min > 0 ? min : "No ar"}</span>
        <span className="hp-mid-sub">{min != null && min > 0 ? "min de debate" : "agora"}</span>
      </div>
    );
  }
  if (e.status === "ended") {
    return (
      <div className="hp-mid" role="group" aria-label="Data do debate">
        <span className="hp-mid-big pv-tabular">{e.day ? shortDate(e.day) : "—"}</span>
        <span className="hp-mid-sub">{e.day ? `${weekdayShort(e.day)}${e.time ? ` · ${e.time}` : ""}` : "data a confirmar"}</span>
      </div>
    );
  }
  return (
    <div className="hp-mid" role="group" aria-label="Horário do debate">
      <span className="hp-mid-big pv-tabular">{e.time ?? "—"}</span>
      <span className="hp-mid-sub">{e.day ? `${weekdayShort(e.day)} ${shortDate(e.day)}` : "horário a confirmar"}</span>
      {e.startsAt != null && <Countdown startsAt={e.startsAt} className="hp-mid-count" />}
    </div>
  );
}

/**
 * Telão da apuração: o debate em destaque da home (ao vivo, senão o próximo, senão o último encerrado).
 * Só mostra o que a base já tem: sem nota publicada, fica o confronto, o horário e o link.
 */
export function Stage({ entry: e, today, data }: { entry: Entry; today: string; data: StageData | null }) {
  const live = isRunning(e.status);
  const ended = e.status === "ended";
  const scores = data?.scores ?? null;
  const two = e.candidates.length === 2;
  const maxSpeakMs = Math.max(1, ...(scores ?? []).map((s) => s.speakMs));
  const byId = new Map((scores ?? []).map((s) => [s.candidate.id, s]));
  // Comparativo por métrica só com exatamente dois candidatos pontuados, na ordem do confronto.
  const pair = e.candidates.map((c) => byId.get(c.id));
  const ordered = two && pair.every((s) => !!s) ? (pair as CandidateScoreV2[]) : null;

  const cta = live ? "Acompanhar ao vivo" : ended ? "Ver resultado e checagens" : "Página do debate";
  const kind = live ? "Ao vivo" : ended ? "Último debate" : "Próximo debate";

  return (
    <section className={`hp-stage ${live ? "is-live" : ""}`} aria-labelledby="hp-stage-h">
      <h2 id="hp-stage-h" className="sr-only">
        {kind}: {e.broadcaster}, {e.matchup}
      </h2>

      <div className="hp-bar">
        <p className="hp-bar-state">
          {live ? (
            <span className="hp-onair">
              <span className="pv-live-dot" aria-hidden="true" />
              <span>Ao vivo</span>
            </span>
          ) : (
            <span className="hp-bar-kind">{kind}</span>
          )}
          <span className="hp-bar-who">
            {e.broadcaster}
            {e.round ? <span className="hp-bar-round"> · {e.round}</span> : null}
          </span>
        </p>
        <p className="hp-bar-when pv-tabular">{live ? "Horário de Brasília" : e.day ? whenText(e, today) : statusLabel(e)}</p>
      </div>

      <div className="hp-duel" data-n={e.candidates.length}>
        {e.candidates.length === 0 ? (
          <p className="hp-nocand">{e.matchup}</p>
        ) : (
          e.candidates.map((c) => (
            <div key={c.id} className="hp-slot">
              <Side c={c} score={byId.get(c.id) ?? null} maxSpeakMs={maxSpeakMs} live={live} />
            </div>
          ))
        )}
        {two && <Clock e={e} today={today} data={data} />}
      </div>

      <div className="hp-body">
        {data?.headline && scores ? (
          <>
            <p className="hp-headline">{headlineText(data.headline)}</p>
            {ordered && <MetricRows scores={ordered} />}
          </>
        ) : (
          <p className="hp-headline is-quiet">
            {live
              ? "A nota de cada candidato aparece aqui conforme as respostas forem avaliadas."
              : ended
                ? "A transcrição, as checagens e as notas, fala por fala, estão na página do debate."
                : e.day
                  ? `${longDate(e.day)}: a nota de cada candidato aparece durante o debate, turno a turno.`
                  : "A nota de cada candidato aparece durante o debate, turno a turno."}
          </p>
        )}
      </div>

      <div className="hp-cta">
        <p className="hp-cta-note">
          {live && scores
            ? "Esta tela se atualiza a cada 30 segundos. Na página do debate, o placar corre em tempo real."
            : e.note ?? (scores ? `Nota automática por IA, de 0 a 100. Método na seção abaixo.` : "")}
        </p>
        {e.href ? (
          <Link href={e.href} className="st-btn st-btn-primary hp-btn">
            {live && <span className="pv-live-dot hp-btn-dot" aria-hidden="true" />}
            <span>{cta}</span>
            <Arrow />
          </Link>
        ) : (
          <span className="hp-btn-off" aria-disabled="true">
            Página em preparação
          </span>
        )}
      </div>
    </section>
  );
}
