import Link from "next/link";
import { PHASE_PRODUCTION_BUILD } from "next/constants";
import { isRunning, type Candidate, type DebateStatus } from "@debate/shared";
import { getHomeRowsCached, type HomeRow } from "@/lib/feed";
import { getRecentFactChecks, type FactCheckSummary } from "@/lib/factchecks-public";
import { METRICS } from "@/lib/score";
import { VERDICT_HELP, VERDICT_ORDER } from "@/lib/format";
import { AI_NOTICE } from "@/components/Shared";
import { ThemeToggle } from "@/components/ThemeToggle";
import { RecentFactChecks } from "@/components/factcheck/RecentFactChecks";
import { Avatar, VerdictSeal } from "@/components/public/ui";
import "@/styles/public/home.css";

// ISR: o HTML vira cacheável (s-maxage) na CDN e no próprio Next; no máximo 1 query a cada 30 s
// por réplica, em vez de 1 por visita.
export const revalidate = 30;

type Row = HomeRow;

/** Debates de teste e demonstração não aparecem na home (as páginas continuam no ar pelo link). */
const HIDDEN_SLUG = /^(teste|demo)/;

const TZ = "America/Sao_Paulo";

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

interface Entry {
  key: string;
  href: string | null;
  broadcaster: string;
  matchup: string;
  round: string | null;
  candidates: Candidate[];
  /** dia no fuso de Brasília, AAAA-MM-DD */
  day: string | null;
  /** "20h", ou null quando o horário não foi anunciado */
  time: string | null;
  startsAt: number | null;
  status: DebateStatus | "announced";
  note: string | null;
}

function dayKey(d: Date): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
}

function hourLabel(d: Date): string {
  const p = new Intl.DateTimeFormat("pt-BR", { timeZone: TZ, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(d);
  const h = Number(p.find((x) => x.type === "hour")?.value ?? 0);
  const m = p.find((x) => x.type === "minute")?.value ?? "00";
  return m === "00" ? `${h}h` : `${h}h${m}`;
}

/** "Debate Band — Lula × Flávio Bolsonaro (2º turno)" → emissora, confronto e turno. */
function parseTitle(title: string): { broadcaster: string; matchup: string; round: string | null } {
  const m = title.match(/^(?:Debate\s+)?(.+?)\s+[—–-]\s+(.+?)(?:\s*\(([^)]+)\))?$/);
  if (!m) return { broadcaster: "Debate", matchup: title, round: null };
  return { broadcaster: m[1]!, matchup: m[2]!, round: m[3] ?? null };
}

function fromRow(r: Row): Entry {
  const t = parseTitle(r.title);
  return {
    key: r.slug,
    href: `/d/${r.slug}`,
    ...t,
    candidates: Array.isArray(r.candidates) ? r.candidates : [],
    day: r.starts_at ? dayKey(r.starts_at) : null,
    time: r.starts_at ? hourLabel(r.starts_at) : null,
    startsAt: r.starts_at ? r.starts_at.getTime() : null,
    status: r.status,
    note: null,
  };
}

function relativeDay(day: string, today: string): string | null {
  const diff = Math.round((Date.parse(day) - Date.parse(today)) / 86_400_000);
  if (diff === 0) return "Hoje";
  if (diff === 1) return "Amanhã";
  return null;
}

function shortDate(day: string): string {
  const [, m, d] = day.split("-");
  return `${Number(d)}/${m}`;
}

function DateBlock({ day, today }: { day: string | null; today: string }) {
  if (!day) return <div className="hm-date is-empty" aria-hidden="true" />;
  const d = new Date(`${day}T12:00:00Z`);
  const wd = new Intl.DateTimeFormat("pt-BR", { timeZone: "UTC", weekday: "short" }).format(d).replace(".", "");
  const mo = new Intl.DateTimeFormat("pt-BR", { timeZone: "UTC", month: "short" }).format(d).replace(".", "");
  const rel = relativeDay(day, today);
  return (
    <div className={`hm-date ${rel === "Hoje" ? "is-today" : ""}`} aria-hidden="true">
      <span className="hm-date-wd">{rel ?? wd}</span>
      <span className="hm-date-d">{d.getUTCDate()}</span>
      <span className="hm-date-m">{mo}</span>
    </div>
  );
}

function whenText(e: Entry, today: string): string {
  if (!e.day) return "Data a confirmar";
  const d = new Date(`${e.day}T12:00:00Z`);
  const full = new Intl.DateTimeFormat("pt-BR", { timeZone: "UTC", weekday: "long", day: "numeric", month: "long" }).format(d);
  const rel = relativeDay(e.day, today);
  const date = rel ? `${rel}, ${full.split(",")[0]}` : full.charAt(0).toUpperCase() + full.slice(1);
  return e.time ? `${date}, às ${e.time} (Brasília)` : `${date} · horário a confirmar`;
}

function StatusPill({ e }: { e: Entry }) {
  if (isRunning(e.status)) {
    return (
      <span className="pv-status is-live">
        <span className="pv-live-dot" aria-hidden="true" />
        <span>Ao vivo</span>
      </span>
    );
  }
  switch (e.status) {
    case "ended":
      return <span className="pv-status">Encerrado</span>;
    case "announced":
      return <span className="pv-status is-muted">Página em preparação</span>;
    default:
      return (
        <span className="pv-status">{e.startsAt != null && e.startsAt <= Date.now() ? "Começa em instantes" : "Em breve"}</span>
      );
  }
}

function Arrow() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
      <path d="M5 12h14M13 6l6 6-6 6" />
    </svg>
  );
}

function DebateCard({ e, today }: { e: Entry; today: string }) {
  const live = isRunning(e.status);
  const cta = live ? "Acompanhar ao vivo" : e.status === "ended" ? "Ver checagens" : "Abrir a página";
  const body = (
    <>
      <DateBlock day={e.day} today={today} />
      <div className="hm-card-main">
        <p className="hm-card-kicker">
          <span>{e.broadcaster}</span>
          {e.round && <span className="hm-card-round">{e.round}</span>}
        </p>
        <h3 className="hm-card-title">
          {e.candidates.length > 0 && (
            <span className="hm-faces" aria-hidden="true">
              {e.candidates.map((c) => (
                <Avatar key={c.id} candidate={c} size={34} />
              ))}
            </span>
          )}
          <span>{e.matchup}</span>
        </h3>
        <p className="hm-card-when">{whenText(e, today)}</p>
        {e.note && <p className="hm-card-note">{e.note}</p>}
      </div>
      <div className="hm-card-side">
        <StatusPill e={e} />
        {e.href && (
          <span className="hm-card-cta">
            <span>{cta}</span>
            <Arrow />
          </span>
        )}
      </div>
    </>
  );
  const cls = `hm-card ${live ? "is-live" : ""} ${e.href ? "" : "is-disabled"}`;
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

/** Ilustração do produto: uma fala com a afirmação checada. Fictícia e marcada como tal. */
function Specimen() {
  return (
    <figure className="hm-spec" aria-label="Exemplo ilustrativo de uma fala checada">
      <div className="hm-spec-bar" aria-hidden="true">
        <span className="hm-spec-dot" />
        <span>Exemplo ilustrativo</span>
      </div>
      <div className="hm-spec-turn">
        <span className="hm-spec-av" aria-hidden="true">
          A
        </span>
        <div>
          <p className="hm-spec-who">
            Candidato A <span className="pv-tabular">21:14</span>
          </p>
          <blockquote className="hm-spec-quote">
            “Nós geramos empregos como nunca.{" "}
            <mark className="pv-v-impreciso">O desemprego caiu pela metade em quatro anos</mark>, e a renda voltou a crescer.”
          </blockquote>
        </div>
      </div>
      <div className="hm-spec-check pv-v-impreciso">
        <div className="hm-spec-check-head">
          <VerdictSeal verdict="impreciso" />
          <span className="hm-spec-check-label">Checagem</span>
        </div>
        <p>A taxa caiu, mas não pela metade no período citado. Os números da série oficial mostram uma queda menor.</p>
        <p className="hm-spec-src">
          <span aria-hidden="true">↗</span> Fonte: série oficial de desemprego
        </p>
      </div>
      <div className="hm-spec-score" aria-hidden="true">
        <span>Respostas diretas</span>
        <span className="hm-spec-meter">
          <i style={{ width: "62%" }} />
        </span>
        <span className="pv-tabular">62</span>
      </div>
    </figure>
  );
}

const STEPS = [
  {
    t: "Ouve a transmissão",
    d: "O áudio do debate é transcrito em tempo real, e cada fala é atribuída a quem está falando.",
  },
  {
    t: "Separa o que dá para checar",
    d: "A IA destaca as afirmações verificáveis: números, datas, comparações e fatos. Opinião e promessa ficam de fora.",
  },
  {
    t: "Checa com fontes",
    d: "Cada afirmação é pesquisada em fontes públicas e recebe um veredito, com os links para você conferir.",
  },
  {
    t: "Avalia as respostas",
    d: "As falas recebem notas de clareza, substância, respeito e de quanto respondem à pergunta. Tudo vira um placar de 0 a 100.",
  },
];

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
  const past = entries.filter((e) => e.status === "ended").sort((a, b) => byDay(b, a));
  const next = upcoming.find((e) => e.href);
  const nextLive = next && isRunning(next.status);

  return (
    <div className="pv hm">
      <header className="pv-top hm-top">
        <a className="pv-brand" href="/" aria-label="Checagem ao vivo: início">
          <span className="pv-brand-mark" aria-hidden="true">
            <i />
          </span>
          <span className="pv-brand-text">Checagem ao vivo</span>
        </a>
        <span className="pv-grow" />
        <nav className="hm-nav" aria-label="Seções">
          <a href="#agenda">Agenda</a>
          <a href="#como-funciona">Como funciona</a>
        </nav>
        <ThemeToggle className="pv-iconbtn pv-theme" />
      </header>

      <main>
        <section className="hm-hero hm-wrap" aria-labelledby="hm-h1">
          <div className="hm-hero-text">
            <p className="hm-kicker">Eleições 2026 · 2º turno</p>
            <h1 id="hm-h1" className="hm-h1">
              O debate na tela. <em>Os fatos ao lado.</em>
            </h1>
            <p className="hm-lede">
              Assista aos debates presidenciais com a transcrição de cada fala, a checagem das afirmações com fontes e um
              placar da qualidade das respostas, tudo atualizado enquanto os candidatos falam.
            </p>
            <div className="hm-actions">
              {next ? (
                <Link href={next.href!} className="hm-btn is-primary">
                  {nextLive && <span className="pv-live-dot" aria-hidden="true" />}
                  <span>
                    {nextLive
                      ? `Acompanhar ao vivo: ${next.broadcaster}`
                      : `Debate da ${next.broadcaster}${next.day ? `, ${(relativeDay(next.day, today) ?? shortDate(next.day)).toLowerCase()}` : ""}${next.time ? ` às ${next.time}` : ""}`}
                  </span>
                  <Arrow />
                </Link>
              ) : null}
              <a href="#como-funciona" className="hm-btn">
                Como funciona
              </a>
            </div>
          </div>
          <Specimen />
        </section>

        <section id="agenda" className="hm-section hm-wrap" aria-labelledby="hm-agenda">
          <div className="hm-section-head">
            <h2 id="hm-agenda">Agenda</h2>
            <p>Horários de Brasília.</p>
          </div>
          {failed ? (
            <p className="hm-empty">Não foi possível carregar a agenda agora. Tente novamente em instantes.</p>
          ) : upcoming.length === 0 ? (
            <p className="hm-empty">Nenhum debate marcado no momento.</p>
          ) : (
            <ul className="hm-cards">
              {upcoming.map((e) => (
                <li key={e.key}>
                  <DebateCard e={e} today={today} />
                </li>
              ))}
            </ul>
          )}
          {past.length > 0 && (
            <>
              <h3 className="hm-sub">Já aconteceram</h3>
              <ul className="hm-cards">
                {past.map((e) => (
                  <li key={e.key}>
                    <DebateCard e={e} today={today} />
                  </li>
                ))}
              </ul>
            </>
          )}
        </section>

        <RecentFactChecks items={recent} />

        <section id="como-funciona" className="hm-section hm-wrap" aria-labelledby="hm-how">
          <div className="hm-section-head">
            <h2 id="hm-how">Como funciona</h2>
            <p>Do áudio da transmissão à checagem na sua tela, em segundos.</p>
          </div>
          <ol className="hm-steps">
            {STEPS.map((s, i) => (
              <li key={s.t}>
                <span className="hm-step-n pv-tabular" aria-hidden="true">
                  {String(i + 1).padStart(2, "0")}
                </span>
                <h3>{s.t}</h3>
                <p>{s.d}</p>
              </li>
            ))}
          </ol>

          <div className="hm-explain">
            <div className="hm-panel">
              <h3>Os vereditos</h3>
              <ul className="hm-verdicts">
                {VERDICT_ORDER.map((v) => (
                  <li key={v}>
                    <VerdictSeal verdict={v} size="sm" />
                    <span>{VERDICT_HELP[v]}</span>
                  </li>
                ))}
              </ul>
            </div>
            <div className="hm-panel">
              <h3>O placar</h3>
              <p className="hm-panel-lede">Uma média ponderada de cinco métricas, calculada para cada candidato.</p>
              <div className="hm-weights" aria-hidden="true">
                {METRICS.map((m) => (
                  <i key={m.key} style={{ flexGrow: m.weight }} />
                ))}
              </div>
              <ul className="hm-metrics">
                {METRICS.map((m) => (
                  <li key={m.key}>
                    <span className="hm-metric-sw" aria-hidden="true" />
                    <span className="hm-metric-name">{m.label}</span>
                    <span className="hm-metric-w pv-tabular">{m.weight}%</span>
                  </li>
                ))}
              </ul>
              <p className="hm-panel-foot">
                Só contam falas já avaliadas e checagens concluídas. Repetir uma afirmação falsa ou enganosa conta de novo; repetir uma verdadeira, não.
              </p>
            </div>
          </div>
        </section>

        <section className="hm-section hm-wrap" aria-labelledby="hm-why">
          <div className="hm-section-head">
            <h2 id="hm-why">Por que</h2>
          </div>
          <div className="hm-why">
            <p className="hm-why-quote">
              Num debate, uma frase errada leva segundos para ser dita e dias para ser corrigida. A ideia é mostrar o contexto
              enquanto ela ainda está no ar.
            </p>
            <ul className="hm-principles">
              <li>
                <h3>Mesmos critérios para todos</h3>
                <p>Os candidatos são avaliados pelas mesmas regras, aplicadas automaticamente a cada fala.</p>
              </li>
              <li>
                <h3>Fontes à vista</h3>
                <p>Todo veredito vem com os links consultados. Não precisa acreditar: dá para conferir.</p>
              </li>
              <li>
                <h3>Gente acompanhando</h3>
                <p>Durante o debate, uma pessoa da equipe corrige quem está falando e retira checagens erradas.</p>
              </li>
            </ul>
          </div>
        </section>
      </main>

      <footer className="hm-foot">
        <div className="hm-wrap">
          <p className="hm-foot-ai" role="note">
            <span className="hm-ai-mark" aria-hidden="true">
              IA
            </span>
            <span>{AI_NOTICE} O placar é uma leitura automática e não representa a opinião de ninguém.</span>
          </p>
          <p className="hm-foot-credits">
            Fotos dos candidatos via Wikimedia Commons: Lula, por Palácio do Planalto (
            <a href="https://creativecommons.org/licenses/by/2.0/deed.pt-br" target="_blank" rel="noopener noreferrer">
              CC BY 2.0
            </a>
            ); Flávio Bolsonaro, por Agência Senado.
          </p>
        </div>
      </footer>
    </div>
  );
}
