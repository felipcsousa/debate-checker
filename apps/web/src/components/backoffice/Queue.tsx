"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { FACT_STATUSES, FACT_STATUS_LABELS, PLATFORMS, PLATFORM_LABELS, type FactStatus, type Person } from "@debate/shared";
import { engagementOf, splitHighlight } from "@/lib/factcheck-flow";
import type { QueueCard } from "@/lib/factchecks-editor";
import type { Stats } from "@/lib/factchecks-editor";
import { Backoffice, type BackofficeCtx } from "./Backoffice";
import { PromptDialog, VerdictPill, beep, fmtAge, fmtCompact, fmtDuration, useToast } from "./ui";

const URGENT = 70;
const POLL_MS = 5000;
const FULL_EVERY = 6; // a cada 6 batidas (30 s) relê a lista inteira: pega o que o rev não mostra (ex.: contagem de ocorrências)

interface QueueResponse {
  items: QueueCard[];
  counts: Record<FactStatus, number>;
  max_rev: number;
  topics?: string[];
}

interface Filters {
  person: string;
  platform: string;
  topic: string;
  q: string;
  mine: boolean;
}
const NO_FILTERS: Filters = { person: "", platform: "", topic: "", q: "", mine: false };

export function Queue() {
  return (
    <Backoffice title="Redação">
      {(ctx) => <QueueInner {...ctx} />}
    </Backoffice>
  );
}

function sortFor(tab: FactStatus, items: QueueCard[]): QueueCard[] {
  const t = (s: string | null) => (s ? new Date(s).getTime() : 0);
  return [...items].sort((a, b) =>
    tab === "published"
      ? t(b.published_at) - t(a.published_at)
      : tab === "discarded"
        ? t(b.updated_at) - t(a.updated_at)
        : b.priority - a.priority || t(a.created_at) - t(b.created_at),
  );
}

function QueueInner({ api, me }: BackofficeCtx) {
  const [tab, setTab] = useState<FactStatus>("triage");
  const [filters, setFilters] = useState<Filters>(NO_FILTERS);
  const [qInput, setQInput] = useState("");
  const [items, setItems] = useState<QueueCard[] | null>(null);
  const [counts, setCounts] = useState<Record<FactStatus, number> | null>(null);
  const [topics, setTopics] = useState<string[]>([]);
  const [people, setPeople] = useState<Pick<Person, "id" | "name">[]>([]);
  const [stats, setStats] = useState<Stats | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [highlight, setHighlight] = useState<Set<number>>(new Set());
  const [discarding, setDiscarding] = useState<QueueCard | null>(null);
  const [merging, setMerging] = useState<QueueCard | null>(null);
  const [toastNode, toast] = useToast();

  const rev = useRef(0);
  const seen = useRef<Set<number>>(new Set());
  const beat = useRef(0);
  const gen = useRef(0);
  const live = useRef({ tab, filters });
  live.current = { tab, filters };

  const qs = useCallback((t: FactStatus, f: Filters, extra: Record<string, string> = {}) => {
    const p = new URLSearchParams({ status: t, ...extra });
    if (f.person) p.set("person", f.person);
    if (f.platform) p.set("platform", f.platform);
    if (f.topic) p.set("topic", f.topic);
    if (f.q) p.set("q", f.q);
    if (f.mine) p.set("mine", "1");
    return p.toString();
  }, []);

  /** Avisa (som, destaque, toast) do que é novo na triagem com prioridade alta. Devolve se houve alerta. */
  const alertNew = useCallback(
    (list: QueueCard[], silent: boolean) => {
      const fresh = new Set<number>();
      for (const c of list) {
        if (!seen.current.has(c.id) && c.status === "triage" && c.priority >= URGENT) fresh.add(c.id);
        seen.current.add(c.id);
      }
      if (silent || fresh.size === 0) return;
      beep();
      setHighlight((h) => new Set([...h, ...fresh]));
      toast("Nova checagem de prioridade alta na triagem.");
    },
    [toast],
  );

  /** `silent`: carga que o próprio usuário pediu (primeira ou troca de aba/filtro): só marca como vistas, sem alerta. */
  const loadFull = useCallback(
    async (silent = false) => {
      const { tab: t, filters: f } = live.current;
      const g = ++gen.current;
      const r = await api<QueueResponse>(`/api/redacao/fact-checks?${qs(t, f)}`);
      if (g !== gen.current || live.current.tab !== t || live.current.filters !== f) return; // chegou depois de outra carga ou de trocar de aba/filtro
      if (!r.ok) return setError(r.data.error ?? "Erro ao carregar a fila.");
      setError(null);
      rev.current = r.data.max_rev;
      alertNew(r.data.items, silent);
      setItems(r.data.items);
      setCounts(r.data.counts);
      if (r.data.topics) setTopics(r.data.topics);
    },
    [api, qs, alertNew],
  );

  const loadDelta = useCallback(async () => {
    const { tab: t, filters: f } = live.current;
    const g = gen.current;
    const r = await api<QueueResponse>(`/api/redacao/fact-checks?${qs(t, f, { since_rev: String(rev.current) })}`);
    if (g !== gen.current || live.current.tab !== t || live.current.filters !== f) return; // uma carga completa ou troca de aba passou na frente
    if (!r.ok) return setError(r.data.error ?? "Sem conexão com o servidor.");
    setError(null);
    rev.current = Math.max(rev.current, r.data.max_rev);
    setCounts(r.data.counts);
    if (r.data.items.length === 0) return;
    alertNew(r.data.items, false);
    setItems((cur) => {
      const map = new Map((cur ?? []).map((c) => [c.id, c]));
      for (const c of r.data.items) {
        const keep = c.status === t && (!f.mine || c.assignee === me.name || c.reviewer === me.name);
        if (keep) map.set(c.id, c);
        else map.delete(c.id);
      }
      return sortFor(t, [...map.values()]);
    });
  }, [api, qs, me.name, alertNew]);

  // Troca de aba/filtro: relê tudo.
  useEffect(() => {
    setItems(null);
    void loadFull(true);
  }, [tab, filters, loadFull]);

  // Pessoas e painel.
  useEffect(() => {
    void api<{ people: Person[] }>("/api/redacao/people").then((r) => r.ok && setPeople(r.data.people));
  }, [api]);
  const loadStats = useCallback(() => void api<Stats>("/api/redacao/stats").then((r) => r.ok && setStats(r.data)), [api]);
  useEffect(() => {
    loadStats();
    const t = setInterval(loadStats, 30_000);
    return () => clearInterval(t);
  }, [loadStats]);

  // Atualização sozinha a cada 5 s, pausada com a aba oculta.
  useEffect(() => {
    const t = setInterval(() => {
      if (document.hidden) return;
      beat.current += 1;
      void (beat.current % FULL_EVERY === 0 ? loadFull(false) : loadDelta());
    }, POLL_MS);
    return () => clearInterval(t);
  }, [loadFull, loadDelta]);

  useEffect(() => {
    const t = setTimeout(() => qInput !== filters.q && setFilters((f) => ({ ...f, q: qInput })), 350);
    return () => clearTimeout(t);
  }, [qInput, filters.q]);

  async function act(card: QueueCard, action: string, body: Record<string, unknown> = {}) {
    const r = await api(`/api/redacao/fact-checks/${card.id}`, { method: "PATCH", body: { action, ...body } });
    if (!r.ok) {
      toast(r.data.error ?? "Não foi possível concluir.", "err");
      void loadFull();
      return false;
    }
    await loadDelta();
    loadStats();
    return true;
  }

  async function assume(card: QueueCard) {
    if (await act(card, "assign")) toast(`Você assumiu a checagem #${card.id}. Abra a mesa para checar.`);
  }

  const shown = items ?? [];
  const totalFilters = Object.values(filters).filter(Boolean).length;

  return (
    <>
      {toastNode}
      <StatsPanel stats={stats} />
      <div className="tabbar bo-tabbar" role="tablist" aria-label="Status das checagens">
        {FACT_STATUSES.map((s) => (
          <button key={s} role="tab" aria-selected={tab === s} className="tab" onClick={() => setTab(s)}>
            {FACT_STATUS_LABELS[s]}
            <span className="tab-count">{counts?.[s] ?? "–"}</span>
          </button>
        ))}
      </div>

      <div className="bo-filters" role="search">
        <input className="input" type="search" placeholder="Buscar afirmação, título ou #id" aria-label="Buscar" value={qInput} onChange={(e) => setQInput(e.target.value)} />
        <select className="select" aria-label="Pessoa" value={filters.person} onChange={(e) => setFilters((f) => ({ ...f, person: e.target.value }))}>
          <option value="">Todas as pessoas</option>
          {people.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
        <select className="select" aria-label="Plataforma" value={filters.platform} onChange={(e) => setFilters((f) => ({ ...f, platform: e.target.value }))}>
          <option value="">Todas as plataformas</option>
          {PLATFORMS.map((p) => (
            <option key={p} value={p}>
              {PLATFORM_LABELS[p]}
            </option>
          ))}
          <option value="debate">Debate</option>
        </select>
        <select className="select" aria-label="Tema" value={filters.topic} onChange={(e) => setFilters((f) => ({ ...f, topic: e.target.value }))}>
          <option value="">Todos os temas</option>
          {topics.map((t) => (
            <option key={t} value={t}>
              {t}
            </option>
          ))}
        </select>
        <label className="check bo-mine">
          <input type="checkbox" checked={filters.mine} onChange={(e) => setFilters((f) => ({ ...f, mine: e.target.checked }))} />
          Só minhas
        </label>
        {totalFilters > 0 && (
          <button
            className="btn small"
            onClick={() => {
              setQInput("");
              setFilters(NO_FILTERS);
            }}
          >
            Limpar filtros
          </button>
        )}
      </div>

      {error && <p className="conn-error">{error}</p>}
      {items && shown.length === 0 && (
        <p className="empty">{totalFilters ? "Nada com esses filtros nesta aba." : `Nenhuma checagem em "${FACT_STATUS_LABELS[tab]}".`}</p>
      )}
      <ul className="cards bo-cards">
        {shown.map((c) => (
          <CardView
            key={c.id}
            card={c}
            me={me}
            flagged={highlight.has(c.id)}
            onSeen={() => setHighlight((h) => (h.has(c.id) ? new Set([...h].filter((x) => x !== c.id)) : h))}
            onAssume={() => assume(c)}
            onDiscard={() => setDiscarding(c)}
            onMerge={() => setMerging(c)}
            onReopen={async () => (await act(c, "reopen")) && toast("Checagem reaberta na triagem.")}
          />
        ))}
      </ul>

      {discarding && (
        <PromptDialog
          title={`Descartar #${discarding.id}`}
          label="Motivo do descarte (fica na trilha de auditoria)"
          confirmLabel="Descartar"
          danger
          onCancel={() => setDiscarding(null)}
          onConfirm={async (text) => {
            if (await act(discarding, "discard", { note: text })) {
              setDiscarding(null);
              toast("Checagem descartada.");
            }
          }}
        />
      )}
      {merging && (
        <MergeDialog
          api={api}
          card={merging}
          onCancel={() => setMerging(null)}
          onDone={(msg) => {
            setMerging(null);
            toast(msg);
            void loadFull();
            loadStats();
          }}
          onError={(msg, conflict) => {
            toast(msg, "err");
            // 409: a checagem mudou (ou o destino saiu do ar). Fecha e recarrega, para a próxima tentativa partir do hash novo.
            if (conflict) {
              setMerging(null);
              void loadFull();
            }
          }}
        />
      )}
    </>
  );
}

function StatsPanel({ stats }: { stats: Stats | null }) {
  const rate = stats?.agreement.rate;
  const Tile = ({ label, value, sub }: { label: string; value: ReactNode; sub?: string }) => (
    <div className="bo-tile">
      <span className="bo-tile-label">{label}</span>
      <strong className="bo-tile-value">{value}</strong>
      {sub && <span className="bo-tile-sub">{sub}</span>}
    </div>
  );
  return (
    <section className="bo-stats" aria-label="Painel da redação">
      <Tile label="Publicadas hoje" value={stats ? stats.published_today : "–"} />
      <Tile label="Captura → publicação" value={stats ? fmtDuration(stats.median_capture_to_publish_s) : "–"} sub="mediana, 30 dias" />
      <Tile
        label="Fila"
        value={stats ? stats.by_status.triage + stats.by_status.checking + stats.by_status.review : "–"}
        sub={stats ? `${stats.by_status.triage} triagem · ${stats.by_status.checking} checando · ${stats.by_status.review} revisão` : undefined}
      />
      <Tile
        label="IA × redação"
        value={rate == null ? "–" : `${Math.round(rate * 100)}%`}
        sub={stats && stats.agreement.total ? `${stats.agreement.agree} de ${stats.agreement.total} vereditos iguais` : "sem amostra"}
      />
    </section>
  );
}

function CardView({
  card: c,
  me,
  flagged,
  onSeen,
  onAssume,
  onDiscard,
  onMerge,
  onReopen,
}: {
  card: QueueCard;
  me: BackofficeCtx["me"];
  flagged: boolean;
  onSeen: () => void;
  onAssume: () => void;
  onDiscard: () => void;
  onMerge: () => void;
  onReopen: () => void;
}) {
  const lead = c.lead;
  const engagement = engagementOf(lead?.metrics);
  const platform = lead?.platform ? (lead.platform === "debate" ? "Debate" : PLATFORM_LABELS[lead.platform as keyof typeof PLATFORM_LABELS] ?? lead.platform) : null;
  const urgent = c.priority >= URGENT && c.status === "triage";
  const mine = c.assignee === me.name;
  const excerpt = useMemo(() => excerptAround(lead?.post_text ?? "", lead?.quote ?? ""), [lead?.post_text, lead?.quote]);

  return (
    <li
      className={`card bo-card${urgent ? " is-urgent" : ""}${flagged ? " is-flagged" : ""}`}
      style={{ ["--cand" as string]: c.person_color ?? undefined }}
      onMouseEnter={flagged ? onSeen : undefined}
    >
      <div className="card-head">
        <span className="row-gap">
          <span className="person">
            <span className="swatch" aria-hidden="true" />
            {c.person_name ?? "Sem pessoa"}
          </span>
          {platform && <span className="tag">{platform}</span>}
          {c.topic && <span className="tag">{c.topic}</span>}
        </span>
        <span className="row-gap bo-meta">
          <span className="bo-prio" title="Prioridade (0 a 100)">
            {Math.round(c.priority)}
          </span>
          <span className="small muted" title={new Date(c.created_at).toLocaleString("pt-BR")}>
            #{c.id} · há {fmtAge(c.created_at)}
          </span>
        </span>
      </div>

      <h3 className="bo-qclaim">
        <span className="label">Afirmação</span>
        <Link href={`/editor/redacao/${c.id}`}>{c.claim}</Link>
      </h3>
      {excerpt && (
        <blockquote className="bo-ctx" title={excerpt}>
          <span className="bo-ctx-label">Post</span>
          {splitHighlight(excerpt, lead?.quote ?? "").map((p, i) => (p.hit ? <mark key={i}>{p.text}</mark> : <span key={i}>{p.text}</span>))}
        </blockquote>
      )}

      <dl className="bo-scores">
        <div>
          <dt>Checabilidade</dt>
          <dd>{c.checkworthiness == null ? "–" : `${c.checkworthiness.toFixed(1).replace(".", ",")}/10`}</dd>
        </div>
        <div>
          <dt>Dano</dt>
          <dd className={c.harm ? `harm-${c.harm}` : ""}>{c.harm ?? "–"}</dd>
        </div>
        <div>
          <dt>Engajamento</dt>
          <dd>{engagement ? fmtCompact(engagement) : "–"}</dd>
        </div>
        <div>
          <dt>Ocorrências</dt>
          <dd>{c.occurrence_count}</dd>
        </div>
        <div className="bo-ai">
          <dt>IA sugere</dt>
          <dd>
            {c.ai_status === "done" && c.ai_verdict ? (
              <VerdictPill verdict={c.ai_verdict} extra={c.ai_confidence != null ? `${Math.round(c.ai_confidence * 100)}%` : undefined} />
            ) : (
              <span className="muted">{c.ai_status === "error" ? "erro na IA" : "checando…"}</span>
            )}
          </dd>
        </div>
      </dl>

      {(c.assignee || c.reviewer || c.discard_reason) && (
        <p className="small muted bo-people-line">
          {c.assignee && <>Checando: <strong>{mine ? "você" : c.assignee}</strong>. </>}
          {c.reviewer && <>Revisão: <strong>{c.reviewer === me.name ? "você" : c.reviewer}</strong>. </>}
          {c.discard_reason && <>Motivo: {c.discard_reason}</>}
        </p>
      )}

      <div className="btn-row wrap">
        <Link className="btn small primary" href={`/editor/redacao/${c.id}`}>
          {c.status === "triage" ? "Abrir" : c.status === "review" ? "Revisar" : "Abrir mesa"}
        </Link>
        {c.status === "triage" && (
          <>
            <button className="btn small" onClick={onAssume}>
              Assumir
            </button>
            <button className="btn small" onClick={onMerge}>
              Juntar com…
            </button>
            <button className="btn small danger" onClick={onDiscard}>
              Descartar
            </button>
          </>
        )}
        {c.status === "checking" && (mine || me.role === "chefe") && (
          <button className="btn small" onClick={onMerge}>
            Juntar com…
          </button>
        )}
        {c.status === "discarded" && (
          <button className="btn small" onClick={onReopen}>
            Reabrir
          </button>
        )}
        {c.status === "published" && c.slug && (
          <Link className="btn small" href={`/checagens/${c.slug}`}>
            Página pública
          </Link>
        )}
        {c.verdict && c.status !== "triage" && <VerdictPill verdict={c.verdict} />}
      </div>
    </li>
  );
}

/** Trecho do post ao redor da citação (até ~240 caracteres), com reticências nas pontas cortadas. */
function excerptAround(text: string, quote: string): string {
  const t = text.replace(/\s+/g, " ").trim();
  if (t.length <= 260) return t || quote;
  const i = t.toLowerCase().indexOf(quote.trim().toLowerCase());
  const at = i < 0 ? 0 : Math.max(0, i - 80);
  const end = Math.min(t.length, at + 260);
  return `${at > 0 ? "… " : ""}${t.slice(at, end)}${end < t.length ? " …" : ""}`;
}

function MergeDialog({
  api,
  card,
  onCancel,
  onDone,
  onError,
}: {
  api: BackofficeCtx["api"];
  card: QueueCard;
  onCancel: () => void;
  onDone: (msg: string) => void;
  onError: (msg: string, conflict: boolean) => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const [q, setQ] = useState("");
  const [results, setResults] = useState<QueueCard[]>([]);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const d = ref.current;
    if (d && !d.open) d.showModal();
  }, []);
  useEffect(() => {
    const t = setTimeout(async () => {
      const p = new URLSearchParams({ limit: "12" });
      if (q.trim()) p.set("q", q.trim());
      const r = await api<{ items: QueueCard[] }>(`/api/redacao/fact-checks?${p}`);
      if (r.ok) setResults(r.data.items.filter((x) => x.id !== card.id && x.status !== "discarded"));
    }, 250);
    return () => clearTimeout(t);
  }, [q, api, card.id]);

  async function merge(target: QueueCard) {
    setBusy(true);
    const r = await api(`/api/redacao/fact-checks/${card.id}/merge`, { method: "POST", body: { into: target.id, base: card.editorial_hash } });
    setBusy(false);
    if (!r.ok) return onError(r.data.error ?? "Não foi possível juntar.", r.status === 409);
    onDone(`Checagem #${card.id} juntada com #${target.id}.`);
  }

  return (
    <dialog ref={ref} className="bo-dialog" onClose={onCancel} onCancel={onCancel}>
      <div className="form">
        <h2 className="h3">Juntar #{card.id} com…</h2>
        <p className="small muted">As ocorrências desta checagem passam para a escolhida, e esta é descartada.</p>
        <label className="field">
          <span>Buscar a checagem de destino</span>
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Trecho da afirmação ou #id" autoFocus />
        </label>
        <ul className="bo-merge-list">
          {results.map((r) => (
            <li key={r.id}>
              <span>
                <strong>#{r.id}</strong> · {r.person_name ?? "sem pessoa"} · <span className="muted">{FACT_STATUS_LABELS[r.status]}</span>
                <br />
                {r.claim}
              </span>
              <button className="btn small" disabled={busy} onClick={() => merge(r)}>
                Juntar aqui
              </button>
            </li>
          ))}
          {results.length === 0 && <li className="muted">Nenhuma checagem encontrada.</li>}
        </ul>
        <div className="btn-row">
          <button className="btn" onClick={onCancel}>
            Cancelar
          </button>
        </div>
      </div>
    </dialog>
  );
}
