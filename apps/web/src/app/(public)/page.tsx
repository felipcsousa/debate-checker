import Link from "next/link";
import { PHASE_PRODUCTION_BUILD } from "next/constants";
import { isRunning, type Candidate } from "@debate/shared";
import { getHomeRowsCached, type HomeRow } from "@/lib/feed";
import { getRecentFactChecks, type FactCheckSummary } from "@/lib/factchecks-public";
import { AI_NOTICE } from "@/components/Shared";
import { SiteHeader } from "@/components/site/SiteHeader";
import { SiteFooter } from "@/components/site/SiteFooter";
import { Avatar } from "@/components/public/ui";
import { Stage } from "@/components/home/Stage";
import { RecentChecks } from "@/components/home/RecentChecks";
import { ScoreMethod } from "@/components/home/ScoreMethod";
import { loadStageData, type StageData } from "@/components/home/stage-data";
import { dayKey, fromRow, shortDate, statusLabel, weekdayShort, relativeDay, type Entry } from "@/components/home/entries";
import "@/styles/public/home.css";

// ISR: o HTML vira cacheável (s-maxage) na CDN e no próprio Next; no máximo 1 query a cada 30 s
// por réplica, em vez de 1 por visita.
export const revalidate = 30;

type Row = HomeRow;

/** Debates de teste e demonstração não aparecem na home (as páginas continuam no ar pelo link). */
const HIDDEN_SLUG = /^(teste|demo)/;

const LULA: Candidate = { id: "lula", name: "Lula", color: "#e5383b", party: "PT 13", photo_url: "/candidates/lula.jpg" };
const FLAVIO: Candidate = { id: "flavio", name: "Flávio Bolsonaro", color: "#3a6df0", party: "PL 22", photo_url: "/candidates/flavio.jpg" };

/**
 * Debates anunciados que ainda não têm página: aparecem na agenda sem link.
 * Somem sozinhos quando um debate com o mesmo prefixo de slug é cadastrado no editor,
 * ou depois da data.
 */
const ANNOUNCED = [
  {
    slugPrefix: "globo",
    broadcaster: "TV Globo",
    matchup: "Lula × Flávio Bolsonaro",
    round: "2º turno",
    day: "2026-10-23",
    candidates: [LULA, FLAVIO],
    note: "Transmitido fora do YouTube. A página abre mais perto da data.",
  },
];

/** Confronto escrito a partir dos candidatos do debate; sem candidatos cadastrados, o texto do título. */
function matchupOf(e: Entry): string {
  return e.candidates.length >= 2 ? e.candidates.map((c) => c.name).join(" × ") : e.matchup;
}

function Arrow() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
      <path d="M5 12h14M13 6l6 6-6 6" />
    </svg>
  );
}

/** Uma linha da agenda: quando, emissora, confronto, status e link. */
function AgendaRow({ e, today }: { e: Entry; today: string }) {
  const live = isRunning(e.status);
  const rel = e.day ? relativeDay(e.day, today) : null;
  const dayText = e.day ? (rel ?? `${weekdayShort(e.day)} ${shortDate(e.day)}`) : "A confirmar";
  const body = (
    <>
      <span className="hp-ag-when pv-tabular">
        <span className={`hp-ag-day ${rel === "Hoje" ? "is-today" : ""}`}>{dayText}</span>
        <span className="hp-ag-time">{e.time ?? "—"}</span>
      </span>
      <span className="hp-ag-main">
        <span className="hp-ag-faces" aria-hidden="true">
          {e.candidates.map((c) => (
            <Avatar key={c.id} candidate={c} size={28} />
          ))}
        </span>
        <span className="hp-ag-text">
          <span className="hp-ag-match">{matchupOf(e)}</span>
          <span className="hp-ag-bc">
            {e.broadcaster}
            {e.round ? ` · ${e.round}` : ""}
          </span>
          {e.note && <span className="hp-ag-note">{e.note}</span>}
        </span>
      </span>
      <span className={`hp-ag-status ${live ? "is-live" : ""} ${e.status === "announced" ? "is-muted" : ""}`}>
        {live && <span className="pv-live-dot" aria-hidden="true" />}
        {statusLabel(e)}
      </span>
      <span className="hp-ag-go" aria-hidden="true">
        {e.href ? <Arrow /> : null}
      </span>
    </>
  );
  const cls = `hp-ag-row ${live ? "is-live" : ""} ${e.href ? "" : "is-off"}`;
  return e.href ? (
    <Link href={e.href} className={cls}>
      {body}
    </Link>
  ) : (
    <div className={cls} aria-disabled="true">
      {body}
    </div>
  );
}

function AgendaGroup({ title, id, list, today }: { title: string; id: string; list: Entry[]; today: string }) {
  if (list.length === 0) return null;
  return (
    <div className="hp-ag-group" role="group" aria-labelledby={id}>
      <h3 id={id} className="hp-sub-h">
        {title}
      </h3>
      <ul className="hp-ag">
        {list.map((e) => (
          <li key={e.key}>
            <AgendaRow e={e} today={today} />
          </li>
        ))}
      </ul>
    </div>
  );
}

export default async function Home() {
  let rows: Row[] = [];
  let failed = false;
  try {
    rows = await getHomeRowsCached();
  } catch (e) {
    console.error("[home] falha ao listar debates:", (e as Error).message);
    // Em runtime, lançar faz o ISR manter a última versão boa em vez de cachear a tela de erro.
    // No build (sem banco), renderiza o aviso; a 1ª revalidação já troca pela lista real.
    if (process.env.NEXT_PHASE !== PHASE_PRODUCTION_BUILD) throw e;
    failed = true;
  }

  // Checagens recentes: qualquer falha (ou nada publicado) só esconde a seção; a home não depende delas.
  const recent: FactCheckSummary[] = await getRecentFactChecks(6).catch(() => []);

  const today = dayKey(new Date());
  const visible = rows.filter((r) => !HIDDEN_SLUG.test(r.slug));
  const entries: Entry[] = visible.map(fromRow);
  for (const a of ANNOUNCED) {
    if (a.day < today || visible.some((r) => r.slug.startsWith(a.slugPrefix))) continue;
    entries.push({
      key: a.slugPrefix,
      href: null,
      slug: null,
      broadcaster: a.broadcaster,
      matchup: a.matchup,
      round: a.round,
      candidates: a.candidates,
      day: a.day,
      time: null,
      startsAt: null,
      status: "announced",
      note: a.note,
    });
  }

  const rank = (e: Entry) => (isRunning(e.status) ? 0 : 1);
  const byDay = (a: Entry, b: Entry) => (a.day ?? "9999").localeCompare(b.day ?? "9999");
  const upcoming = entries.filter((e) => e.status !== "ended").sort((a, b) => rank(a) - rank(b) || byDay(a, b));
  const past = entries.filter((e) => e.status === "ended").sort((a, b) => byDay(b, a) || (b.startsAt ?? 0) - (a.startsAt ?? 0));
  // O que está no ar entra em "Hoje" mesmo que o dia cadastrado seja outro.
  const isToday = (e: Entry) => e.day === today || isRunning(e.status);
  const todayList = upcoming.filter(isToday);
  const laterList = upcoming.filter((e) => !isToday(e));

  // Telão: ao vivo > próximo agendado > último encerrado.
  const live = upcoming.find((e) => e.href && isRunning(e.status)) ?? null;
  const featured: Entry | null = live ?? upcoming[0] ?? past[0] ?? null;

  // Placar do telão: só quando há o que mostrar (ao vivo ou encerrado, com página); falha vira "sem placar".
  let stageData: StageData | null = null;
  if (featured?.slug && (isRunning(featured.status) || featured.status === "ended")) {
    stageData = await loadStageData(featured.slug, featured.candidates, featured.status as "live" | "stopping" | "ended", featured.startsAt != null ? new Date(featured.startsAt) : null);
  }

  return (
    <div className="pv hm hp">
      <SiteHeader current="debates" live={live?.slug ? { slug: live.slug, title: `${live.broadcaster} · ${matchupOf(live)}` } : null} />

      <main>
        <div className="hp-wrap hp-first">
          <div className="hp-strip">
            <h1 className="hp-h1">
              O debate na tela. <span>Os fatos ao lado.</span>
            </h1>
            <p className="hp-strip-note">Transcrição de cada fala, checagem com fonte e uma nota por resposta, nas eleições de 2026.</p>
          </div>
          {failed ? (
            <p className="hp-empty">Não foi possível carregar os debates agora. Tente novamente em instantes.</p>
          ) : featured ? (
            <Stage entry={featured} today={today} data={stageData} />
          ) : (
            <p className="hp-empty">Nenhum debate marcado no momento.</p>
          )}
        </div>

        <div className="hp-wrap">
          <section id="agenda" className="hp-sec" aria-labelledby="hp-agenda-h">
            <div className="hp-sec-head">
              <h2 id="hp-agenda-h">Agenda</h2>
              <p className="hp-sec-note">Horários de Brasília.</p>
            </div>
            {failed ? (
              <p className="hp-empty">Não foi possível carregar a agenda agora. Tente novamente em instantes.</p>
            ) : entries.length === 0 ? (
              <p className="hp-empty">Nenhum debate marcado no momento.</p>
            ) : (
              <>
                <AgendaGroup title="Hoje" id="hp-ag-today" list={todayList} today={today} />
                <AgendaGroup title="Próximos" id="hp-ag-next" list={laterList} today={today} />
                <AgendaGroup title="Já aconteceram" id="hp-ag-past" list={past} today={today} />
              </>
            )}
          </section>

          <RecentChecks items={recent} />

          <ScoreMethod />

          <p className="hp-credits">
            Fotos dos candidatos via Wikimedia Commons: Lula, por Palácio do Planalto (
            <a href="https://creativecommons.org/licenses/by/2.0/deed.pt-br" target="_blank" rel="noopener noreferrer">
              CC BY 2.0
            </a>
            ); Flávio Bolsonaro, por Agência Senado.
          </p>
        </div>
      </main>

      <SiteFooter aiNote={`${AI_NOTICE} O placar é uma leitura automática e não representa a opinião de ninguém.`} />
    </div>
  );
}
