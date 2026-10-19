import Link from "next/link";
import type { FactCheckSummary } from "@/lib/factchecks-public";
import { FactCheckCard } from "./FactCheckCard";
import "@/styles/public/factcheck.css";

/** Seção "Checagens recentes" da home. Sem nada publicado, não renderiza nada. */
export function RecentFactChecks({ items }: { items: FactCheckSummary[] }) {
  if (items.length === 0) return null;
  return (
    <section id="checagens" className="hm-section hm-wrap" aria-labelledby="hm-checagens">
      <div className="hm-section-head">
        <h2 id="hm-checagens">Checagens recentes</h2>
        <p>
          Do que os candidatos dizem nas redes e nos debates. <Link href="/checagens">Ver todas</Link>
        </p>
      </div>
      <ul className="fc-grid">
        {items.map((it) => (
          <li key={it.id}>
            <FactCheckCard item={it} />
          </li>
        ))}
      </ul>
    </section>
  );
}
