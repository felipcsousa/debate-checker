"use client";

import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { videoSeconds, type Candidate, type Claim, type Segment } from "@debate/shared";
import { fmtTime } from "@/lib/format";
import { Avatar, IconArrowUp, IconChevron, IconExternal, IconRepeat, IconWarn, TimeChip, VerdictSeal, candVars } from "./ui";

export type Filter = "all" | "claims" | "notes";

export type Item =
  | { key: string; kind: "claim"; ms: number; claim: Claim }
  | { key: string; kind: "note"; ms: number; seg: Segment };


function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
}

/** Só abre links http(s): fontes vêm de um modelo e não devem virar javascript:. */
function safeUrl(url: string): string | null {
  try {
    const u = new URL(url);
    return u.protocol === "https:" || u.protocol === "http:" ? u.toString() : null;
  } catch {
    return null;
  }
}

/* --------------------------------- Cartões --------------------------------- */

const ClaimCard = memo(function ClaimCard({
  claim: c,
  cand,
  offset,
  originId,
  fresh,
  onSeekMs,
  onJump,
}: {
  claim: Claim;
  cand: Candidate;
  offset: number;
  originId: number | null;
  fresh: boolean;
  onSeekMs: (ms: number) => void;
  onJump: (id: number, candId: string) => void;
}) {
  const time = fmtTime(videoSeconds(c.start_ms, { offset_s: offset }));
  const working = c.status === "pending" || c.status === "checking";
  const dup = c.duplicate_of != null;
  const sources = c.sources.filter((s) => safeUrl(s.url));

  if (dup && c.status === "done" && c.verdict) {
    return (
      <li id={`pv-claim-${c.id}`} className={`pv-card pv-claim is-dup ${fresh ? "is-fresh" : ""}`}>
        <div className="pv-card-top">
          <TimeChip label={time} onClick={() => onSeekMs(c.start_ms)} />
          <span className="pv-kind">
            <IconRepeat size={12} />
            Repetição
          </span>
          <span className="pv-grow" />
          <VerdictSeal verdict={c.verdict} size="sm" />
        </div>
        <blockquote className="pv-quote is-small">“{c.quote}”</blockquote>
        <p className="pv-dup-note">
          Afirmação já checada antes.{" "}
          {originId != null && (
            <button type="button" className="pv-link" onClick={() => onJump(originId, cand.id)}>
              Ver a checagem original
              <IconChevron size={12} />
            </button>
          )}
        </p>
      </li>
    );
  }

  return (
    <li id={`pv-claim-${c.id}`} className={`pv-card pv-claim ${fresh ? "is-fresh" : ""}`}>
      <div className="pv-card-top">
        <TimeChip label={time} onClick={() => onSeekMs(c.start_ms)} />
        <span className="pv-kind">Checagem</span>
        <span className="pv-grow" />
        {c.status === "done" && c.verdict && <VerdictSeal verdict={c.verdict} />}
        {working && (
          <span className="pv-seal pv-checking" role="status">
            <span className="pv-pulse" aria-hidden="true" />
            Verificando
          </span>
        )}
      </div>
      <blockquote className="pv-quote">“{c.quote}”</blockquote>
      {working && (
        <div className="pv-skel" aria-hidden="true">
          <span />
          <span />
        </div>
      )}
      {c.status === "error" && <p className="pv-muted">Não foi possível verificar esta afirmação automaticamente.</p>}
      {c.status === "done" && c.verdict && (
        <>
          {c.explanation && <p className="pv-expl">{c.explanation}</p>}
          <div className="pv-card-foot">
            {sources.length > 0 && (
              <details className="pv-sources">
                <summary>
                  <IconChevron size={13} className="pv-chev" />
                  Fontes ({sources.length})
                </summary>
                <ul>
                  {sources.map((s, i) => (
                    <li key={`${s.url}-${i}`}>
                      <a href={safeUrl(s.url)!} target="_blank" rel="noopener noreferrer">
                        <span>{s.title || hostOf(s.url)}</span>
                        <IconExternal size={12} />
                      </a>
                      <small>{hostOf(s.url)}</small>
                    </li>
                  ))}
                </ul>
              </details>
            )}
            {c.edited_by_editor && <span className="pv-edited">Revisado pela redação</span>}
          </div>
        </>
      )}
    </li>
  );
});

/** Um dado da avaliação: rótulo em cima, valor embaixo; "flag" marca o que pesa contra. */
function Fact({ label, flag, children }: { label: string; flag?: boolean; children: React.ReactNode }) {
  return (
    <div className={`pv-fact ${flag ? "is-flag" : ""}`}>
      <dt>{label}</dt>
      <dd>{children}</dd>
    </div>
  );
}

const NoteCard = memo(function NoteCard({
  seg,
  cand,
  offset,
  fresh,
  onSeekMs,
}: {
  seg: Segment;
  cand: Candidate;
  offset: number;
  fresh: boolean;
  onSeekMs: (ms: number) => void;
}) {
  const q = seg.quality!;
  const time = fmtTime(videoSeconds(seg.start_ms, { offset_s: offset }));
  return (
    <li id={`pv-seg-${seg.id}`} className={`pv-card pv-note ${fresh ? "is-fresh" : ""}`}>
      <div className="pv-card-top">
        <TimeChip label={time} onClick={() => onSeekMs(seg.start_ms)} />
        <span className="pv-kind">Fala avaliada</span>
      </div>
      {q.question && (
        <p className="pv-question">
          <span>Pergunta</span> {q.question}
        </p>
      )}
      <p className="pv-summary">{q.summary}</p>
      <dl className="pv-facts">
        <Fact label="Respondeu" flag={!q.answered_question}>
          {q.answered_question ? "Sim" : "Não"}
        </Fact>
        <Fact label="Evasão" flag={q.evasion >= 6}>
          {q.evasion}
          <small>/10</small>
        </Fact>
        {typeof q.substance === "number" && (
          <Fact label="Substância" flag={q.substance <= 3}>
            {q.substance}
            <small>/10</small>
          </Fact>
        )}
        <Fact label="Clareza" flag={q.clarity <= 3}>
          {q.clarity}
          <small>/10</small>
        </Fact>
      </dl>
      {q.personal_attack && (
        <p className="pv-attack">
          <IconWarn size={13} />
          Ataque pessoal
        </p>
      )}
    </li>
  );
});

/* --------------------------------- Coluna ---------------------------------- */

const FILTERS: { id: Filter; label: string }[] = [
  { id: "all", label: "Tudo" },
  { id: "claims", label: "Checagens" },
  { id: "notes", label: "Falas" },
];

const READING_PX = 120;
// Chrome/Firefox mantêm a posição de leitura sozinhos (scroll anchoring); o Safari não.
const hasNativeAnchoring = () => typeof CSS !== "undefined" && typeof CSS.supports === "function" && CSS.supports("overflow-anchor", "auto");

export const Column = memo(function Column({
  paneId,
  candidate,
  items,
  filter,
  onFilter,
  offset,
  loaded,
  onSeekMs,
  onJump,
}: {
  paneId: string;
  candidate: Candidate;
  items: Item[];
  filter: Filter;
  onFilter: (candId: string, f: Filter) => void;
  offset: number;
  loaded: boolean;
  onSeekMs: (ms: number) => void;
  onJump: (id: number, candId: string) => void;
}) {
  const colRef = useRef<HTMLElement>(null);
  const listRef = useRef<HTMLOListElement>(null);
  const baseline = useRef<Set<string> | null>(null);
  const known = useRef<Set<string> | null>(null);
  const [unseen, setUnseen] = useState(0);

  // Quem já estava na lista quando o histórico chegou não anima; o resto entra com animação curta.
  if (loaded && baseline.current == null) baseline.current = new Set(items.map((i) => i.key));

  const counts = useMemo(() => {
    let claims = 0;
    for (const i of items) if (i.kind === "claim") claims++;
    return { all: items.length, claims, notes: items.length - claims };
  }, [items]);

  const visible = useMemo(
    () => items.filter((i) => (filter === "all" ? true : filter === "claims" ? i.kind === "claim" : i.kind === "note")),
    [items, filter],
  );
  const claimIds = useMemo(() => new Set(items.flatMap((i) => (i.kind === "claim" ? [i.claim.id] : []))), [items]);

  /** Em coluna com rolagem própria (desktop) mede a coluna; senão mede a página. */
  const isReading = useCallback((): boolean => {
    const col = colRef.current;
    const list = listRef.current;
    if (!col || !list) return false;
    if (getComputedStyle(col).overflowY === "auto") return col.scrollTop > READING_PX;
    return list.getBoundingClientRect().top < -80;
  }, []);

  // Nova linha enquanto o usuário lê mais embaixo: conta e mostra "n novos ↑" (sem mexer na rolagem).
  const filterRef = useRef(filter);
  filterRef.current = filter;
  useEffect(() => {
    if (!loaded) return;
    if (known.current == null) {
      known.current = new Set(items.map((i) => i.key));
      return;
    }
    const added = items.filter((i) => !known.current!.has(i.key));
    if (added.length === 0) return;
    for (const a of added) known.current.add(a.key);
    const f = filterRef.current;
    const n = added.filter((i) => (f === "all" ? true : f === "claims" ? i.kind === "claim" : i.kind === "note")).length;
    if (n > 0 && isReading()) setUnseen((u) => u + n);
  }, [items, loaded, isReading]);

  // Volta ao topo manualmente: zera o contador.
  useEffect(() => {
    const check = () => {
      if (!isReading()) setUnseen((u) => (u === 0 ? u : 0));
    };
    const col = colRef.current;
    col?.addEventListener("scroll", check, { passive: true });
    window.addEventListener("scroll", check, { passive: true });
    return () => {
      col?.removeEventListener("scroll", check);
      window.removeEventListener("scroll", check);
    };
  }, [isReading]);

  // Safari: compensa a altura de itens inseridos no topo para não "pular" quem está lendo.
  const topKey = visible[0]?.key;
  const prevH = useRef(0);
  useLayoutEffect(() => {
    const col = colRef.current;
    const list = listRef.current;
    if (!col || !list) return;
    const scrolls = getComputedStyle(col).overflowY === "auto";
    const h = scrolls ? col.scrollHeight : list.offsetHeight;
    const delta = h - prevH.current;
    const had = prevH.current > 0;
    prevH.current = h;
    if (!had || delta <= 0 || hasNativeAnchoring() || !isReading()) return;
    if (scrolls) col.scrollTop += delta;
    else window.scrollBy(0, delta);
  }, [topKey, isReading]);

  const toTop = () => {
    setUnseen(0);
    const col = colRef.current;
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const behavior: ScrollBehavior = reduce ? "auto" : "smooth";
    if (col && getComputedStyle(col).overflowY === "auto") col.scrollTo({ top: 0, behavior });
    else col?.querySelector(".pv-col-head")?.scrollIntoView({ block: "start", behavior });
  };

  return (
    <section
      ref={colRef}
      id={paneId}
      className="pv-col pv-cv"
      data-pane={paneId}
      style={candVars(candidate)}
      aria-label={`Coluna de ${candidate.name}`}
    >
      <header className="pv-col-head">
        <div className="pv-col-id">
          <Avatar candidate={candidate} size={32} />
          <div className="pv-col-name">
            <h2>{candidate.name}</h2>
            {candidate.party && <span>{candidate.party}</span>}
          </div>
        </div>
        <div className="pv-seg" role="group" aria-label={`Filtrar ${candidate.name}`}>
          {FILTERS.map((f) => (
            <button key={f.id} type="button" aria-pressed={filter === f.id} className={filter === f.id ? "is-on" : ""} onClick={() => onFilter(candidate.id, f.id)}>
              {f.label}
              {loaded && <span>{counts[f.id === "all" ? "all" : f.id === "claims" ? "claims" : "notes"]}</span>}
            </button>
          ))}
        </div>
        {unseen > 0 && (
          <button type="button" className="pv-new" onClick={toTop}>
            <IconArrowUp size={13} />
            {unseen} {unseen === 1 ? "novo" : "novos"}
          </button>
        )}
      </header>

      {!loaded ? (
        <div className="pv-loading" aria-hidden="true">
          <span />
          <span />
          <span />
        </div>
      ) : visible.length === 0 ? (
        <p className="pv-empty">
          {items.length === 0
            ? `Ainda sem falas de ${candidate.name}. As checagens e avaliações aparecem aqui assim que ele falar.`
            : filter === "claims"
              ? "Nenhuma checagem para este candidato por enquanto."
              : "Nenhuma fala avaliada por enquanto."}
        </p>
      ) : (
        <ol ref={listRef} className="pv-list">
          {visible.map((it) =>
            it.kind === "claim" ? (
              <ClaimCard
                key={it.key}
                claim={it.claim}
                cand={candidate}
                offset={offset}
                originId={it.claim.duplicate_of != null && claimIds.has(it.claim.duplicate_of) ? it.claim.duplicate_of : null}
                fresh={!!baseline.current && !baseline.current.has(it.key)}
                onSeekMs={onSeekMs}
                onJump={onJump}
              />
            ) : (
              <NoteCard
                key={it.key}
                seg={it.seg}
                cand={candidate}
                offset={offset}
                fresh={!!baseline.current && !baseline.current.has(it.key)}
                onSeekMs={onSeekMs}
              />
            ),
          )}
        </ol>
      )}
    </section>
  );
});
