import Link from "next/link";
import { VERDICT_HELP, VERDICT_ORDER } from "@/lib/format";
import { METRICS_V2 } from "@/lib/score-v2";
import { VerdictSeal } from "@/components/public/ui";

/**
 * Como a nota é feita (método v2): barra empilhada proporcional aos pesos das seis métricas, tirados de
 * METRICS_V2, e a legenda dos vereditos. Os pesos nunca são copiados à mão.
 */
export function ScoreMethod() {
  const total = METRICS_V2.reduce((s, m) => s + m.weight, 0);
  return (
    <section id="como-a-nota-e-feita" className="hp-sec" aria-labelledby="hp-method-h">
      <div className="hp-sec-head">
        <h2 id="hp-method-h">Como a nota é feita</h2>
        <Link href="/metodologia" className="hp-more">
          Metodologia completa <span aria-hidden="true">→</span>
        </Link>
      </div>
      <div className="hp-method">
        <div className="hp-method-score">
          <p className="hp-method-lede">
            A nota de 0 a 100 é a média ponderada de seis métricas. Ela é calculada por turno, a resposta inteira de cada candidato, e usa as checagens depois da revisão. Os mesmos critérios valem para todos.
          </p>
          <ol className="hp-weights" aria-label="Peso de cada métrica na nota">
            {METRICS_V2.map((m) => (
              <li key={m.key} style={{ flexGrow: m.weight }} title={`${m.label}: ${m.weight} de ${total}`}>
                <span className="pv-tabular">{m.weight}</span>
              </li>
            ))}
          </ol>
          <ul className="hp-wlist">
            {METRICS_V2.map((m) => (
              <li key={m.key}>
                <span className="hp-sw" aria-hidden="true" />
                <span className="hp-wname">{m.label}</span>
                <span className="hp-wunit">por {m.unit}</span>
                <span className="hp-wval pv-tabular">{m.weight}%</span>
              </li>
            ))}
          </ul>
        </div>
        <div className="hp-method-verdicts">
          <h3 className="hp-sub-h">Os vereditos</h3>
          <ul className="hp-vlist">
            {VERDICT_ORDER.map((v) => (
              <li key={v}>
                <VerdictSeal verdict={v} size="sm" />
                <span>{VERDICT_HELP[v]}</span>
              </li>
            ))}
          </ul>
        </div>
      </div>
    </section>
  );
}
