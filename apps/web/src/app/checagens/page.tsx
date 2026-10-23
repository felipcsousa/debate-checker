import type { Metadata } from "next";
import Link from "next/link";
import { FactCheckList } from "@/components/factcheck/FactCheckCard";
import { FactCheckShell } from "@/components/factcheck/FactCheckShell";
import { Filters } from "@/components/factcheck/Filters";
import { IconXMark } from "@/components/public/ui";
import { VerdictBar } from "@/components/factcheck/verdicts";
import {
  filtersQuery,
  getFacets,
  getVerdictCounts,
  hasActiveFilters,
  listFactChecks,
  parseListFilters,
  platformLabel,
  type Facets,
  type ListFilters,
  type ListResult,
  type VerdictCounts,
} from "@/lib/factchecks-public";
import { VERDICT_LABEL } from "@debate/shared";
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

/** Filtros ativos, cada um com o link que o remove (para o estado vazio e para a faixa acima da lista). */
function activeChips(f: ListFilters, facets: Facets): { key: string; label: string; href: string }[] {
  const without = (k: keyof ListFilters): ListFilters => {
    const n: ListFilters = { ...f };
    delete n[k];
    delete n.depois;
    return n;
  };
  const out: { key: string; label: string; href: string }[] = [];
  if (f.pessoa) out.push({ key: "pessoa", label: facets.people.find((p) => p.id === f.pessoa)?.name ?? f.pessoa, href: `/checagens${filtersQuery(without("pessoa"))}` });
  if (f.veredito) out.push({ key: "veredito", label: VERDICT_LABEL[f.veredito], href: `/checagens${filtersQuery(without("veredito"))}` });
  if (f.plataforma) out.push({ key: "plataforma", label: platformLabel(f.plataforma), href: `/checagens${filtersQuery(without("plataforma"))}` });
  if (f.tema) out.push({ key: "tema", label: f.tema, href: `/checagens${filtersQuery(without("tema"))}` });
  return out;
}

export default async function ChecagensPage({ searchParams }: Props) {
  const filters = parseListFilters(await searchParams);
  let list: ListResult | null = null;
  let facets: Facets | null = null;
  let counts: VerdictCounts | null = null;
  try {
    [list, facets, counts] = await Promise.all([listFactChecks(filters), getFacets(), getVerdictCounts(filters)]);
  } catch (e) {
    console.error("[checagens] falha ao listar:", (e as Error).message);
  }
  const filtered = hasActiveFilters(filters);
  const chips = facets ? activeChips(filters, facets) : [];
  // Total do que a lista cobre (com o filtro de veredito, se houver), para o "N de M" do rodapé.
  const scope = counts ? (filters.veredito ? counts.counts[filters.veredito] : counts.total) : 0;
  // A barra é atalho: clicar num veredito filtra; clicar no que já está ativo tira o filtro.
  const verdictHref = (v: NonNullable<ListFilters["veredito"]>) => `/checagens${filtersQuery({ ...filters, veredito: filters.veredito === v ? undefined : v, depois: undefined })}`;

  return (
    <FactCheckShell current="checagens">
      <div className="hm-wrap fc-wrap">
        <div className="fc-top">
          <header className="fc-pagehead">
            <h1 className="fc-h1">O que foi dito, e o que dizem os fatos</h1>
            <p className="fc-lede">
              Afirmações dos candidatos nas redes e nos debates, checadas com fontes públicas. Cada veredito passa por duas pessoas da redação
              antes de ser publicado. <Link href="/metodologia">Como checamos</Link>.
            </p>
          </header>
          {counts && (
            <section className="fc-summary" aria-labelledby="fc-summary-h">
              <h2 id="fc-summary-h" className="fc-summary-head">
                <b className="pv-tabular">{counts.total}</b>
                <span>{filtered ? (counts.total === 1 ? "checagem neste recorte" : "checagens neste recorte") : counts.total === 1 ? "checagem publicada" : "checagens publicadas"}</span>
              </h2>
              <VerdictBar counts={counts.counts} total={counts.total} hrefFor={verdictHref} {...(filters.veredito ? { active: filters.veredito } : {})} />
            </section>
          )}
        </div>

        {!list || !facets ? (
          <p className="fc-empty">Não foi possível carregar as checagens agora. Tente novamente em instantes.</p>
        ) : (
          <>
            <Filters facets={facets} filters={filters} />
            {chips.length > 0 && list.items.length > 0 && (
              <div className="fc-active" role="group" aria-label="Filtros ativos">
                {chips.map((c) => (
                  <Link key={c.key} href={c.href} className="fc-active-chip" aria-label={`Tirar o filtro ${c.label}`}>
                    <span>{c.label}</span>
                    <IconXMark size={11} />
                  </Link>
                ))}
              </div>
            )}
            {list.items.length === 0 ? (
              <div className="fc-empty" role="status">
                {filtered || filters.depois ? (
                  <>
                    <p className="fc-empty-title">Nenhuma checagem com esses filtros.</p>
                    <p>Tire um filtro para ampliar a busca, ou veja tudo o que foi publicado.</p>
                    <p className="fc-empty-actions">
                      {chips.map((c) => (
                        <Link key={c.key} href={c.href} className="fc-btn">
                          Tirar: {c.label}
                        </Link>
                      ))}
                      <Link href="/checagens" className="fc-btn is-primary">
                        Ver todas
                      </Link>
                    </p>
                  </>
                ) : (
                  <>
                    <p className="fc-empty-title">Ainda não há checagens publicadas.</p>
                    <p>
                      Cada checagem entra aqui depois de aprovada por duas pessoas da redação. Enquanto isso, acompanhe os <Link href="/">debates</Link> ou veja <Link href="/metodologia">como checamos</Link>.
                    </p>
                  </>
                )}
              </div>
            ) : (
              <FactCheckList items={list.items} label="Checagens publicadas" />
            )}
            <nav className="fc-pager" aria-label="Paginação">
              {filters.depois ? (
                <Link href={`/checagens${filtersQuery(filters)}`} className="fc-btn">
                  Voltar ao início
                </Link>
              ) : (
                <span />
              )}
              {list.items.length > 0 && (
                <p className="fc-pager-info pv-tabular">
                  {list.items.length} nesta página{scope > 0 ? ` · ${scope} no total` : ""}
                </p>
              )}
              {list.next ? (
                <Link href={`/checagens${filtersQuery(filters, list.next)}`} className="fc-btn is-primary" rel="next">
                  Ver mais antigas
                </Link>
              ) : (
                <span />
              )}
            </nav>
          </>
        )}
      </div>
    </FactCheckShell>
  );
}
