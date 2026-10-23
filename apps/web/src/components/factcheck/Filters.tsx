import { VERDICT_LABEL } from "@debate/shared";
import { VERDICT_ORDER } from "@/lib/format";
import type { Facets, ListFilters } from "@/lib/factchecks-public";
import { platformLabel } from "@/lib/factchecks-public";
import { VerdictGlyph } from "./verdicts";

/**
 * Barra de filtros: segmentos de veredito e três seletores num módulo só, divididos por filete.
 * Formulário GET simples: funciona sem JavaScript (o botão "Filtrar" aplica tudo de uma vez).
 */
export function Filters({ facets, filters }: { facets: Facets; filters: ListFilters }) {
  const active = Boolean(filters.pessoa || filters.veredito || filters.plataforma || filters.tema);
  return (
    <form method="get" action="/checagens" className="fc-filters" aria-label="Filtrar checagens">
      <fieldset className="fc-seg">
        <legend className="fc-sr">Veredito</legend>
        <label className="fc-chip">
          <input type="radio" name="veredito" value="" defaultChecked={!filters.veredito} />
          <span>Todos</span>
        </label>
        {VERDICT_ORDER.map((v) => (
          <label key={v} className={`fc-chip pv-v-${v}`}>
            <input type="radio" name="veredito" value={v} defaultChecked={filters.veredito === v} />
            <span>
              <VerdictGlyph verdict={v} size={12} />
              {VERDICT_LABEL[v]}
            </span>
          </label>
        ))}
      </fieldset>

      <div className="fc-selects">
        {facets.people.length > 0 && (
          <label className="fc-select">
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
        {facets.platforms.length > 0 && (
          <label className="fc-select">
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
          <label className="fc-select">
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
      </div>
    </form>
  );
}
