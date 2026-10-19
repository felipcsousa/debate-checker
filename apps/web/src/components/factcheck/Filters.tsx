import { VERDICTS, VERDICT_LABEL } from "@debate/shared";
import type { Facets, ListFilters } from "@/lib/factchecks-public";
import { platformLabel } from "@/lib/factchecks-public";

/** Filtros por candidato, veredito, plataforma e tema. Formulário GET simples: funciona sem JavaScript. */
export function Filters({ facets, filters }: { facets: Facets; filters: ListFilters }) {
  const active = Boolean(filters.pessoa || filters.veredito || filters.plataforma || filters.tema);
  return (
    <form method="get" action="/checagens" className="fc-filters" aria-label="Filtrar checagens">
      {facets.people.length > 0 && (
        <label>
          <span>Candidato</span>
          <select name="pessoa" defaultValue={filters.pessoa ?? ""}>
            <option value="">Todos</option>
            {facets.people.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </label>
      )}
      <label>
        <span>Veredito</span>
        <select name="veredito" defaultValue={filters.veredito ?? ""}>
          <option value="">Todos</option>
          {VERDICTS.map((v) => (
            <option key={v} value={v}>
              {VERDICT_LABEL[v]}
            </option>
          ))}
        </select>
      </label>
      {facets.platforms.length > 0 && (
        <label>
          <span>Plataforma</span>
          <select name="plataforma" defaultValue={filters.plataforma ?? ""}>
            <option value="">Todas</option>
            {facets.platforms.map((p) => (
              <option key={p} value={p}>
                {platformLabel(p)}
              </option>
            ))}
          </select>
        </label>
      )}
      {facets.topics.length > 0 && (
        <label>
          <span>Tema</span>
          <select name="tema" defaultValue={filters.tema ?? ""}>
            <option value="">Todos</option>
            {facets.topics.map((t) => (
              <option key={t.topic} value={t.topic}>
                {t.topic}
              </option>
            ))}
          </select>
        </label>
      )}
      <div className="fc-filter-actions">
        <button type="submit" className="fc-btn is-primary">
          Filtrar
        </button>
        {active && (
          <a href="/checagens" className="fc-btn">
            Limpar
          </a>
        )}
      </div>
    </form>
  );
}
