import Link from "next/link";
import { VERDICT_LABEL, type PublicFactCheck } from "@debate/shared";
import { VERDICT_HELP } from "@/lib/format";
import { hostName, platformLabel, wasUpdated } from "@/lib/factchecks-public";
import { Avatar, IconExternal } from "@/components/public/ui";
import { ShareButton } from "./ShareButton";
import { fmtDate, fmtDateTime, paragraphs, personAsCandidate } from "./util";
import { VerdictGlyph } from "./verdicts";

function ExtLink({ href, children }: { href: string; children: React.ReactNode }) {
  return (
    <a href={href} target="_blank" rel="noopener noreferrer nofollow" className="fc-ext">
      <span>{children}</span>
      <IconExternal size={13} />
    </a>
  );
}

/** Links de uma ocorrência: o post original e a cópia arquivada (ou a página do debate). */
function OccurrenceLinks({ o }: { o: PublicFactCheck["occurrences"][number] }) {
  const label = platformLabel(o.platform);
  if (o.platform === "debate") {
    return o.debate_slug ? (
      <span className="fc-occ-links">
        <Link href={`/d/${o.debate_slug}`} className="fc-ext">
          <span>Ver no debate</span>
        </Link>
      </span>
    ) : null;
  }
  const original = !o.deleted && o.url;
  if (!original && !o.archive_url && !o.deleted) return null;
  return (
    <span className="fc-occ-links">
      {original && <ExtLink href={o.url!}>Ver o original em {label}</ExtLink>}
      {o.archive_url ? (
        <ExtLink href={o.archive_url}>{o.deleted ? "Ver a cópia arquivada" : "Cópia arquivada"}</ExtLink>
      ) : (
        o.deleted && <span className="fc-dim">Sem cópia arquivada</span>
      )}
    </span>
  );
}

function Occurrence({ o, first }: { o: PublicFactCheck["occurrences"][number]; first: boolean }) {
  const label = platformLabel(o.platform);
  return (
    <li className="fc-occ">
      <div className="fc-occ-head">
        <span className="fc-plat">{label}</span>
        {o.said_at && (
          <time className="pv-tabular" dateTime={o.said_at}>
            {fmtDate(o.said_at)}
          </time>
        )}
        {first && <span className="fc-tag">Primeira aparição</span>}
        {o.deleted && <span className="fc-tag is-deleted">apagado pelo autor</span>}
      </div>
      <blockquote className="fc-occ-quote">{o.quote}</blockquote>
      <OccurrenceLinks o={o} />
    </li>
  );
}

/** Corpo da página /checagens/[slug]: veredito, afirmação, explicação, fontes, ocorrências e correções. */
export function FactCheckArticle({ fc }: { fc: PublicFactCheck }) {
  const modified = wasUpdated(fc);
  const first = fc.occurrences[0];
  return (
    <article className={`fc-article pv-v-${fc.verdict}`} aria-labelledby="fc-title">
      <nav className="fc-crumbs" aria-label="Caminho">
        <Link href="/checagens">Checagens</Link>
        {fc.person && (
          <>
            <span aria-hidden="true">›</span>
            <Link href={`/candidatos/${fc.person.id}`}>{fc.person.name}</Link>
          </>
        )}
      </nav>

      <section className="fc-verdict" aria-label="Veredito">
        <span className="fc-verdict-ico" aria-hidden="true">
          <VerdictGlyph verdict={fc.verdict} size={34} />
        </span>
        <div className="fc-verdict-body">
          <p className="fc-verdict-name">{VERDICT_LABEL[fc.verdict]}</p>
          <p className="fc-verdict-help">
            {VERDICT_HELP[fc.verdict]}{" "}
            <Link href="/metodologia#vereditos" className="fc-inline">
              Como lemos cada veredito
            </Link>
          </p>
        </div>
      </section>

      <header className="fc-head">
        <h1 id="fc-title" className="fc-title">
          {fc.headline}
        </h1>
        <p className="fc-dates">
          <span>
            Publicada em <time dateTime={fc.published_at}>{fmtDateTime(fc.published_at)}</time>
          </span>
          {modified && (
            <span>
              Atualizada em <time dateTime={fc.updated_at}>{fmtDateTime(fc.updated_at)}</time>
            </span>
          )}
          {fc.topic && <span>Tema: {fc.topic}</span>}
        </p>
      </header>

      <figure className="fc-claim" aria-label="A afirmação checada">
        <blockquote className="fc-claim-text">{fc.claim}</blockquote>
        <figcaption className="fc-claim-who">
          {fc.person && <Avatar candidate={personAsCandidate(fc.person)} size={40} />}
          <span className="fc-claim-cap">
            {fc.person ? (
              <span>
                <Link href={`/candidatos/${fc.person.id}`} className="fc-person">
                  {fc.person.name}
                </Link>
                {fc.person.party && <span className="fc-dim"> · {fc.person.party}</span>}
              </span>
            ) : (
              <span className="fc-person">Autoria não identificada</span>
            )}
            {first && (
              <span className="fc-dim">
                {first.platform === "debate" ? "Em debate" : `Em ${platformLabel(first.platform)}`}
                {first.said_at && (
                  <>
                    {", "}
                    <time className="pv-tabular" dateTime={first.said_at}>
                      {fmtDate(first.said_at)}
                    </time>
                  </>
                )}
              </span>
            )}
            {first && <OccurrenceLinks o={first} />}
          </span>
        </figcaption>
      </figure>

      {fc.explanation && (
        <section className="fc-section" aria-labelledby="fc-expl">
          <h2 id="fc-expl">Explicação</h2>
          <div className="fc-prose">
            {paragraphs(fc.explanation).map((t, i) => (
              <p key={i}>{t}</p>
            ))}
          </div>
        </section>
      )}

      {fc.sources.length > 0 && (
        <section className="fc-section" aria-labelledby="fc-src">
          <h2 id="fc-src">
            Fontes <span className="fc-count pv-tabular">{fc.sources.length}</span>
          </h2>
          <ol className="fc-sources">
            {fc.sources.map((s) => (
              <li key={s.url}>
                <ExtLink href={s.url}>{s.title}</ExtLink>
                <span className="fc-host">{hostName(s.url)}</span>
              </li>
            ))}
          </ol>
        </section>
      )}

      {fc.occurrences.length > 0 && (
        <section className="fc-section" aria-labelledby="fc-occ">
          <h2 id="fc-occ">
            Onde apareceu <span className="fc-count pv-tabular">{fc.occurrences.length}</span>
          </h2>
          {fc.occurrences.length > 1 && <p className="fc-section-lede">A mesma afirmação, repetida. O veredito vale para todas as ocorrências.</p>}
          <ul className="fc-occs">
            {fc.occurrences.map((o, i) => (
              <Occurrence key={i} o={o} first={i === 0 && fc.occurrences.length > 1} />
            ))}
          </ul>
        </section>
      )}

      <section className="fc-section" aria-labelledby="fc-corr">
        <h2 id="fc-corr">Correções</h2>
        {fc.corrections.length > 0 ? (
          <ul className="fc-corrs">
            {fc.corrections.map((c, i) => (
              <li key={i}>
                <time className="pv-tabular" dateTime={c.created_at}>
                  {fmtDateTime(c.created_at)}
                </time>
                <p>{c.note}</p>
              </li>
            ))}
          </ul>
        ) : (
          <p className="fc-dim">Nenhuma correção desde a publicação. Se encontrar um erro, a política de correções está na página de metodologia.</p>
        )}
      </section>

      <footer className="fc-actions">
        <ShareButton headline={fc.headline} verdict={fc.verdict} />
        <Link href="/metodologia" className="fc-btn">
          Como checamos
        </Link>
      </footer>
    </article>
  );
}
