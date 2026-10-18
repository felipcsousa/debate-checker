import { VERDICT_LABEL } from "@debate/shared";
import { VERDICT_HELP, VERDICT_ORDER } from "@/lib/format";
import { VerdictBadge } from "./Shared";

export function Legend({ className = "" }: { className?: string }) {
  return (
    <details className={`legend ${className}`}>
      <summary>Como lemos os vereditos</summary>
      <dl>
        {VERDICT_ORDER.map((v) => (
          <div key={v}>
            <dt>
              <VerdictBadge verdict={v} />
              <span className="sr-only">{VERDICT_LABEL[v]}</span>
            </dt>
            <dd>{VERDICT_HELP[v]}</dd>
          </div>
        ))}
      </dl>
      <p className="legend-note">
        A nota de cada fala (0 a 10) avalia se o candidato respondeu ao que foi perguntado, a clareza e a
        evasão. É uma leitura automática e não representa a opinião de ninguém.
      </p>
    </details>
  );
}
