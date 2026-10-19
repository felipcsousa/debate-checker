import Link from "next/link";
import type { FactCheckSummary } from "@/lib/factchecks-public";
import { Avatar, VerdictSeal } from "@/components/public/ui";
import { fmtShortDate, personAsCandidate } from "./util";

/** Cartão de uma checagem na lista: selo, manchete, afirmação, quem disse e quando. */
export function FactCheckCard({ item }: { item: FactCheckSummary }) {
  const href = `/checagens/${item.slug}`;
  return (
    <article className={`fc-card pv-v-${item.verdict}`}>
      <div className="fc-card-top">
        <VerdictSeal verdict={item.verdict} />
        {item.topic && <span className="fc-topic">{item.topic}</span>}
      </div>
      <h3 className="fc-card-title">
        <Link href={href} className="fc-card-link">
          {item.headline}
        </Link>
      </h3>
      {item.headline !== item.claim && <p className="fc-card-claim">“{item.claim}”</p>}
      <p className="fc-card-meta">
        {item.person && (
          <span className="fc-who">
            <Avatar candidate={personAsCandidate(item.person)} size={22} />
            <span>{item.person.name}</span>
          </span>
        )}
        <time dateTime={item.published_at}>{fmtShortDate(item.published_at)}</time>
        {item.occurrences > 1 && <span>{item.occurrences} ocorrências</span>}
      </p>
    </article>
  );
}
