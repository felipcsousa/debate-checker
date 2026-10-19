import type { Metadata } from "next";
import Link from "next/link";
import { FactCheckCard } from "@/components/factcheck/FactCheckCard";
import { FactCheckShell } from "@/components/factcheck/FactCheckShell";
import { Filters } from "@/components/factcheck/Filters";
import { filtersQuery, getFacets, hasActiveFilters, listFactChecks, parseListFilters, type Facets, type ListResult } from "@/lib/factchecks-public";
import { getBaseUrl } from "@/lib/share-server";

// Os filtros vêm da URL (searchParams), então a página é dinâmica; as leituras do banco têm cache em memória de 60 s.
type Props = { searchParams: Promise<Record<string, string | string[] | undefined>> };

export async function generateMetadata({ searchParams }: Props): Promise<Metadata> {
  const f = parseListFilters(await searchParams);
  const base = await getBaseUrl();
  const title = "Checagens";
  const description = "O que os candidatos dizem nas redes e nos debates, checado com fontes públicas e decidido por pessoas da redação.";
  const url = `${base}/checagens`;
  return {
    title,
    description,
    alternates: { canonical: url },
    // Páginas filtradas e de cursor não entram no índice: só a lista principal.
    robots: hasActiveFilters(f) || f.depois ? { index: false, follow: true } : undefined,
    openGraph: { type: "website", url, title, description, siteName: "Checagem ao vivo", locale: "pt_BR" },
    twitter: { card: "summary_large_image", title, description },
  };
}

export default async function ChecagensPage({ searchParams }: Props) {
  const filters = parseListFilters(await searchParams);
  let list: ListResult | null = null;
  let facets: Facets | null = null;
  try {
    [list, facets] = await Promise.all([listFactChecks(filters), getFacets()]);
  } catch (e) {
    console.error("[checagens] falha ao listar:", (e as Error).message);
  }
  const filtered = hasActiveFilters(filters);

  return (
    <FactCheckShell>
      <div className="hm-wrap fc-wrap">
        <header className="fc-pagehead">
          <p className="hm-kicker">Checagens</p>
          <h1 className="fc-h1">O que foi dito, e o que dizem os fatos</h1>
          <p className="fc-lede">
            Afirmações dos candidatos nas redes e nos debates, checadas com fontes públicas. Cada veredito passa por duas pessoas da
            redação antes de ser publicado. <Link href="/metodologia">Como checamos</Link>.
          </p>
        </header>

        {!list || !facets ? (
          <p className="hm-empty">Não foi possível carregar as checagens agora. Tente novamente em instantes.</p>
        ) : (
          <>
            <Filters facets={facets} filters={filters} />
            {list.items.length === 0 ? (
              <p className="hm-empty">
                {filtered || filters.depois ? (
                  <>
                    Nenhuma checagem encontrada com esses filtros. <Link href="/checagens">Ver todas</Link>.
                  </>
                ) : (
                  "Ainda não há checagens publicadas."
                )}
              </p>
            ) : (
              <ul className="fc-grid" aria-label="Checagens publicadas">
                {list.items.map((it) => (
                  <li key={it.id}>
                    <FactCheckCard item={it} />
                  </li>
                ))}
              </ul>
            )}
            <nav className="fc-pager" aria-label="Paginação">
              {filters.depois && (
                <Link href={`/checagens${filtersQuery(filters)}`} className="fc-btn">
                  Voltar ao início
                </Link>
              )}
              {list.next && (
                <Link href={`/checagens${filtersQuery(filters, list.next)}`} className="fc-btn is-primary" rel="next">
                  Ver mais antigas
                </Link>
              )}
            </nav>
          </>
        )}
      </div>
    </FactCheckShell>
  );
}
