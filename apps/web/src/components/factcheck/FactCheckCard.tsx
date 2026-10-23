import Link from "next/link";
import type { FactCheckSummary } from "@/lib/factchecks-public";
import { platformLabel } from "@/lib/factchecks-public";
import { Avatar, VerdictSeal } from "@/components/public/ui";
import { fmtShortDate, personAsCandidate } from "./util";

/** Linha de uma checagem na lista: selo à esquerda, afirmação ao centro, data e ocorrências à direita. */
export function FactCheckCard({ item }: { item: FactCheckSummary }) {
  const href = `/checagens/${item.slug}`;
  // Defensivo: entradas antigas do cache em memória (de antes do campo existir) vêm sem `platforms`.
  const where = (item.platforms ?? []).map(platformLabel).join(", ");
  return (
    <article className={`fc-row pv-v-${item.verdict}`}>
      <div className="fc-row-seal">
        <VerdictSeal verdict={item.verdict} />
      </div>
      <div className="fc-row-body">
        <h3 className="fc-row-title">
          <Link href={href} className="fc-row-link">
            {item.headline}
          </Link>
        </h3>
        {item.headline !== item.claim && <p className="fc-row-claim">“{item.claim}”</p>}
        <p className="fc-row-meta">
          {item.person && (
            <span className="fc-who">
              <Avatar candidate={personAsCandidate(item.person)} size={20} />
              <span>{item.person.name}</span>
            </span>
          )}
          {where && <span>{where}</span>}
          {item.topic && <span>{item.topic}</span>}
        </p>
      </div>
      <p className="fc-row-side">
        <time className="pv-tabular" dateTime={item.published_at}>
          {fmtShortDate(item.published_at)}
        </time>
        {item.occurrences > 1 && <span className="pv-tabular">{item.occurrences} ocorrências</span>}
      </p>
    </article>
  );
}

/** Módulo da lista: as linhas encostadas, divididas por filete. */
export function FactCheckList({ items, label }: { items: FactCheckSummary[]; label: string }) {
  return (
    <ul className="fc-rows" aria-label={label}>
      {items.map((it) => (
        <li key={it.id}>
          <FactCheckCard item={it} />
        </li>
      ))}
    </ul>
  );
}
