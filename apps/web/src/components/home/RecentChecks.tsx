import Link from "next/link";
import type { FactCheckSummary } from "@/lib/factchecks-public";
import { Avatar, VerdictSeal } from "@/components/public/ui";
import { fmtShortDate, personAsCandidate } from "@/components/factcheck/util";

/**
 * Checagens recentes na home: linhas densas separadas por filete, com o selo do veredito, a afirmação
 * (o que foi dito, em serifa), quem disse e a data. Sem nada publicado, não renderiza nada.
 */
export function RecentChecks({ items }: { items: FactCheckSummary[] }) {
  if (items.length === 0) return null;
  return (
    <section id="checagens" className="hp-sec" aria-labelledby="hp-checks-h">
      <div className="hp-sec-head">
        <h2 id="hp-checks-h">Checagens recentes</h2>
        <Link href="/checagens" className="hp-more">
          Todas as checagens <span aria-hidden="true">→</span>
        </Link>
      </div>
      <ul className="hp-checks">
        {items.map((it) => (
          <li key={it.id} className={`hp-check pv-v-${it.verdict}`}>
            <span className="hp-check-seal">
              <VerdictSeal verdict={it.verdict} />
            </span>
            <div className="hp-check-main">
              <p className="hp-check-claim">
                <Link href={`/checagens/${it.slug}`} className="hp-check-link">
                  “{it.claim}”
                </Link>
              </p>
              <p className="hp-check-meta">
                {it.person && (
                  <span className="hp-check-who">
                    <Avatar candidate={personAsCandidate(it.person)} size={20} />
                    <span>{it.person.name}</span>
                  </span>
                )}
                {it.topic && <span className="hp-check-topic">{it.topic}</span>}
                <time className="hp-check-date pv-tabular" dateTime={it.published_at}>
                  {fmtShortDate(it.published_at)}
                </time>
              </p>
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}
