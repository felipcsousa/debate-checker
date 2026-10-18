import { VERDICT_LABEL } from "@debate/shared";
import { VERDICT_ORDER, VERDICT_GLYPH, fmtScore } from "@/lib/format";
import type { CandidateScore } from "@/lib/score";

export function Scoreboard({ scores }: { scores: CandidateScore[] }) {
  if (scores.length === 0) return null;
  return (
    <section className="scoreboard" aria-label="Placar por candidato">
      {scores.map((s) => (
        <article key={s.candidate.id} className="score-card" style={{ ["--cand" as string]: s.candidate.color }}>
          <h3 className="score-name">
            <span className="swatch" aria-hidden="true" />
            {s.candidate.name}
          </h3>
          <div className="score-main">
            <span className="score-num" aria-label={s.avg == null ? "Sem nota ainda" : `Nota média ${fmtScore(s.avg)} de 10`}>
              {s.avg == null ? "–" : fmtScore(s.avg)}
            </span>
            <span className="score-sub">
              nota média
              <br />
              {s.evaluated} {s.evaluated === 1 ? "fala avaliada" : "falas avaliadas"}
            </span>
          </div>
          <div
            className="stack"
            role="img"
            aria-label={
              s.checked === 0
                ? "Nenhuma checagem concluída"
                : VERDICT_ORDER.filter((v) => s.verdicts[v] > 0)
                    .map((v) => `${s.verdicts[v]} ${VERDICT_LABEL[v].toLowerCase()}`)
                    .join(", ")
            }
          >
            {s.checked === 0 ? (
              <span className="stack-empty" />
            ) : (
              VERDICT_ORDER.filter((v) => s.verdicts[v] > 0).map((v) => (
                <span key={v} className={`seg bar-${v}`} style={{ flexGrow: s.verdicts[v] }} />
              ))
            )}
          </div>
          <ul className="score-legend">
            {VERDICT_ORDER.map((v) => (
              <li key={v} className={s.verdicts[v] === 0 ? "zero" : ""} title={VERDICT_LABEL[v]}>
                <span className={`chip-glyph bar-${v}`} aria-hidden="true">
                  {VERDICT_GLYPH[v]}
                </span>
                <span className="sr-only">{VERDICT_LABEL[v]}: </span>
                {s.verdicts[v]}
              </li>
            ))}
          </ul>
        </article>
      ))}
    </section>
  );
}
