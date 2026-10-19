import Link from "next/link";
import { VERDICT_LABEL, type PublicFactCheck } from "@debate/shared";
import { VERDICT_HELP } from "@/lib/format";
import { hostName, platformLabel, wasUpdated } from "@/lib/factchecks-public";
import { Avatar, IconExternal, VerdictSeal } from "@/components/public/ui";
import { ShareButton } from "./ShareButton";
import { fmtDate, fmtDateTime, paragraphs, personAsCandidate } from "./util";

function ExtLink({ href, children }: { href: string; children: React.ReactNode }) {
  return (
    <a href={href} target="_blank" rel="noopener noreferrer nofollow" className="fc-ext">
      <span>{children}</span>
      <IconExternal size={13} />
    </a>
  );
}

function Occurrence({ o, first }: { o: PublicFactCheck["occurrences"][number]; first: boolean }) {
  const label = platformLabel(o.platform);
  return (
    <li className="fc-occ">
      <div className="fc-occ-head">
        <span className="fc-plat">{label}</span>
        {o.said_at && <time dateTime={o.said_at}>{fmtDate(o.said_at)}</time>}
        {first && <span className="fc-tag">Primeira aparição</span>}
        {o.deleted && <span className="fc-tag is-deleted">apagado pelo autor</span>}
      </div>
      <blockquote className="fc-occ-quote">{o.quote}</blockquote>
      <p className="fc-occ-links">
        {o.platform === "debate" ? (
          o.debate_slug ? (
            <Link href={`/d/${o.debate_slug}`} className="fc-ext">
              <span>Ver no debate</span>
            </Link>
          ) : null
        ) : (
          <>
            {!o.deleted && o.url && <ExtLink href={o.url}>Ver o original em {label}</ExtLink>}
            {o.archive_url ? (
              <ExtLink href={o.archive_url}>{o.deleted ? "Ver a cópia arquivada" : "Cópia arquivada"}</ExtLink>
            ) : (
              o.deleted && <span className="fc-dim">Sem cópia arquivada</span>
            )}
          </>
        )}
      </p>
    </li>
  );
}

/** Corpo da página /checagens/[slug]: veredito, afirmação, explicação, fontes, ocorrências e correções. */
export function FactCheckArticle({ fc }: { fc: PublicFactCheck }) {
  const modified = wasUpdated(fc);
  return (
    <article className={`fc-article pv-v-${fc.verdict}`} aria-labelledby="fc-title">
      <nav className="fc-crumbs" aria-label="Caminho">
        <Link href="/checagens">Checagens</Link>
        {fc.person && (
          <>
            <span aria-hidden="true">/</span>
            <Link href={`/candidatos/${fc.person.id}`}>{fc.person.name}</Link>
          </>
        )}
      </nav>

      <header className="fc-head">
        <div className="fc-head-top">
          <VerdictSeal verdict={fc.verdict} />
          {fc.topic && <span className="fc-topic">{fc.topic}</span>}
        </div>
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
        </p>
      </header>

      <section className="fc-claim" aria-label="A afirmação checada">
        <p className="fc-label">A afirmação</p>
        <blockquote className="fc-claim-text">{fc.claim}</blockquote>
        {fc.person && (
          <p className="fc-claim-who">
            <Avatar candidate={personAsCandidate(fc.person)} size={36} />
            <span>
              <Link href={`/candidatos/${fc.person.id}`} className="fc-person">
                {fc.person.name}
              </Link>
              {fc.person.party && <span className="fc-dim"> · {fc.person.party}</span>}
            </span>
          </p>
        )}
      </section>

      <section className="fc-verdict" aria-label="Veredito">
        <VerdictSeal verdict={fc.verdict} />
        <p>
          <b>{VERDICT_LABEL[fc.verdict]}.</b> {VERDICT_HELP[fc.verdict]}{" "}
          <Link href="/metodologia#vereditos" className="fc-inline">
            Como lemos cada veredito
          </Link>
        </p>
      </section>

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
          <h2 id="fc-src">Fontes</h2>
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
            Onde apareceu <span className="fc-count">{fc.occurrences.length}</span>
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
                <time dateTime={c.created_at}>{fmtDateTime(c.created_at)}</time>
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
