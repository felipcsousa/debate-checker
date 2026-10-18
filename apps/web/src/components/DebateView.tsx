"use client";

import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { resolveSpeaker, videoSeconds, type Candidate, type Claim, type Debate, type Segment } from "@debate/shared";
import { useFeed } from "@/lib/useFeed";
import { fmtScore, fmtTime, personColor, personName } from "@/lib/format";
import { computeScoreboard } from "@/lib/score";
import { YouTubePlayer, type PlayerHandle } from "./YouTubePlayer";
import { AI_NOTICE, PersonTag, StatusBadge, TimeButton, VerdictBadge } from "./Shared";
import { Scoreboard } from "./Scoreboard";
import { Legend } from "./Legend";

type Tab = "checagens" | "transcricao" | "notas";

export function DebateView({ slug, initialDebate }: { slug: string; initialDebate: Debate }) {
  const { debate, speakerMap, segments, claims, loaded, error } = useFeed(slug, initialDebate);
  const player = useRef<PlayerHandle>(null);
  const [tab, setTab] = useState<Tab>("checagens");
  const [filter, setFilter] = useState<string>("all");

  // Identidade estável: os itens memoizados não re-renderizam por causa do callback.
  const offsetS = debate.offset_s;
  const seekAudioMs = useCallback((ms: number) => player.current?.seekTo(videoSeconds(ms, { offset_s: offsetS })), [offsetS]);
  const segById = useMemo(() => new Map(segments.map((s) => [s.id, s])), [segments]);
  const scores = useMemo(
    () => computeScoreboard(debate.candidates, segments, claims, speakerMap),
    [debate.candidates, segments, claims, speakerMap],
  );

  const speakerOf = (seg: Segment | undefined) => (seg ? resolveSpeaker(seg, speakerMap) : null);
  const visibleClaims = useMemo(
    () =>
      claims
        .filter((c) => c.status !== "hidden")
        .filter((c) => filter === "all" || speakerOf(segById.get(c.segment_id)) === filter)
        .sort((a, b) => b.start_ms - a.start_ms || b.id - a.id),
    [claims, filter, segById, speakerMap],
  );
  const notes = useMemo(
    () =>
      segments
        .filter((s) => s.quality && s.analysis_status === "done")
        .filter((s) => filter === "all" || resolveSpeaker(s, speakerMap) === filter)
        .sort((a, b) => b.start_ms - a.start_ms),
    [segments, filter, speakerMap],
  );

  const tabs = useMemo<{ id: Tab; label: string; count?: number }[]>(
    () => [
      { id: "checagens", label: "Checagens", count: claims.filter((c) => c.status !== "hidden").length },
      { id: "transcricao", label: "Transcrição", count: segments.length },
      { id: "notas", label: "Notas", count: segments.filter((s) => s.quality && s.analysis_status === "done").length },
    ],
    [claims, segments],
  );

  return (
    <div className="page">
      <header className="masthead">
        <div className="masthead-top">
          <a className="kicker" href="/">
            Checagem ao vivo de debates
          </a>
          <StatusBadge status={debate.status} />
        </div>
        <h1 className="title">{debate.title}</h1>
        <p className="ai-notice" role="note">
          <span className="ai-mark" aria-hidden="true">
            IA
          </span>
          <span>{AI_NOTICE}</span>
        </p>
      </header>

      <div className="layout">
        <div className="left">
          <YouTubePlayer videoId={debate.youtube_id} ref={player} />
          <Legend className="legend-side" />
        </div>

        <main className="panel">
          {loaded && <Scoreboard scores={scores} />}

          <div className="tabbar" role="tablist" aria-label="Seções">
            {tabs.map((t) => (
              <button
                key={t.id}
                role="tab"
                id={`tab-${t.id}`}
                aria-selected={tab === t.id}
                aria-controls={`panel-${t.id}`}
                className="tab"
                onClick={() => setTab(t.id)}
              >
                {t.label}
                {loaded && <span className="tab-count">{t.count}</span>}
              </button>
            ))}
          </div>

          {debate.candidates.length > 0 && tab !== "transcricao" && (
            <div className="filters" role="group" aria-label="Filtrar por candidato">
              <button className={`chip ${filter === "all" ? "on" : ""}`} aria-pressed={filter === "all"} onClick={() => setFilter("all")}>
                Todos
              </button>
              {debate.candidates.map((c) => (
                <button
                  key={c.id}
                  className={`chip ${filter === c.id ? "on" : ""}`}
                  aria-pressed={filter === c.id}
                  onClick={() => setFilter(c.id)}
                >
                  <span className="swatch" style={{ background: c.color }} aria-hidden="true" />
                  {c.name}
                </button>
              ))}
            </div>
          )}

          {error && loaded && (
            <p className="conn-error" role="status">
              {error}
            </p>
          )}

          <div className="tabpanel" role="tabpanel" id={`panel-${tab}`} aria-labelledby={`tab-${tab}`} tabIndex={0}>
            {!loaded && <FeedSkeleton failed={!!error} />}
            {loaded && tab === "checagens" && (
              <ClaimsList
                claims={visibleClaims}
                segById={segById}
                candidates={debate.candidates}
                speakerMap={speakerMap}
                debateOffset={debate.offset_s}
                onSeek={seekAudioMs}
                filtered={filter !== "all"}
              />
            )}
            {loaded && tab === "transcricao" && (
              <Transcript
                segments={segments}
                candidates={debate.candidates}
                speakerMap={speakerMap}
                liveText={debate.status === "live" ? debate.live_text : ""}
                liveSpeaker={debate.live_speaker}
                onSeek={seekAudioMs}
                offset={debate.offset_s}
              />
            )}
            {loaded && tab === "notas" && (
              <Notes
                notes={notes}
                candidates={debate.candidates}
                speakerMap={speakerMap}
                offset={debate.offset_s}
                onSeek={seekAudioMs}
              />
            )}
            <Legend className="legend-bottom" />
          </div>
        </main>
      </div>

      <footer className="footer">
        <p>{AI_NOTICE}</p>
        <a href="/">Ver todos os debates</a>
      </footer>
    </div>
  );
}

/* ------------------------------ Checagens ------------------------------ */

function ClaimsList({
  claims,
  segById,
  candidates,
  speakerMap,
  debateOffset,
  onSeek,
  filtered,
}: {
  claims: Claim[];
  segById: Map<number, Segment>;
  candidates: Candidate[];
  speakerMap: Map<string, string>;
  debateOffset: number;
  onSeek: (ms: number) => void;
  filtered: boolean;
}) {
  if (claims.length === 0) {
    return (
      <p className="empty">
        {filtered
          ? "Nenhuma checagem para este candidato por enquanto."
          : "Nenhuma checagem ainda. As afirmações verificáveis aparecem aqui conforme os candidatos falam."}
      </p>
    );
  }
  return (
    <ol className="cards">
      {claims.map((c) => {
        const seg = segById.get(c.segment_id);
        const who = seg ? resolveSpeaker(seg, speakerMap) : null;
        return <ClaimCard key={c.id} claim={c} who={who} candidates={candidates} offset={debateOffset} onSeek={onSeek} />;
      })}
    </ol>
  );
}

const ClaimCard = memo(function ClaimCard({
  claim: c,
  who,
  candidates,
  offset,
  onSeek,
}: {
  claim: Claim;
  who: string | null;
  candidates: Candidate[];
  offset: number;
  onSeek: (ms: number) => void;
}) {
  const timeLabel = fmtTime(videoSeconds(c.start_ms, { offset_s: offset }));
  const working = c.status === "pending" || c.status === "checking";
  return (
          <li className="card" style={{ ["--cand" as string]: personColor(who, candidates) ?? "var(--line-strong)" }}>
            <div className="card-head">
              <PersonTag name={personName(who, candidates)} color={personColor(who, candidates)} />
              <TimeButton label={timeLabel} onClick={() => onSeek(c.start_ms)} />
            </div>
            <blockquote className="quote">“{c.quote}”</blockquote>
            <p className="claim">
              <span className="label">Afirmação</span> {c.claim}
            </p>
            {working && (
              <p className="checking" role="status">
                <span className="spinner" aria-hidden="true" />
                Verificando…
              </p>
            )}
            {c.status === "error" && <p className="muted">Não foi possível verificar esta afirmação automaticamente.</p>}
            {c.status === "done" && c.verdict && (
              <div className="result">
                <div className="result-head">
                  <VerdictBadge verdict={c.verdict} />
                  {c.duplicate_of != null && <span className="tag">Repete afirmação já checada</span>}
                  {c.edited_by_editor && <span className="tag">Revisado pelo editor</span>}
                </div>
                {c.explanation && <p className="explanation">{c.explanation}</p>}
                {c.sources.length > 0 && (
                  <div className="sources">
                    <span className="label">Fontes</span>
                    <ul>
                      {c.sources.map((s, i) => (
                        <li key={`${s.url}-${i}`}>
                          <a href={s.url} target="_blank" rel="noopener noreferrer">
                            {s.title || hostOf(s.url)}
                          </a>
                          <span className="host"> · {hostOf(s.url)}</span>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
              </div>
            )}
          </li>
  );
});

function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
}

/* ------------------------------ Transcrição ------------------------------ */

function Transcript({
  segments,
  candidates,
  speakerMap,
  liveText,
  liveSpeaker,
  onSeek,
  offset,
}: {
  segments: Segment[];
  candidates: Candidate[];
  speakerMap: Map<string, string>;
  liveText: string;
  liveSpeaker: string | null;
  onSeek: (ms: number) => void;
  offset: number;
}) {
  const endRef = useRef<HTMLDivElement>(null);
  const stuck = useRef(true);
  const first = useRef(true);
  const [away, setAway] = useState(false);

  const scroller = () => {
    const el = endRef.current?.closest(".tabpanel") as HTMLElement | null;
    return el && getComputedStyle(el).overflowY === "auto" ? el : null;
  };

  useEffect(() => {
    const measure = () => {
      const el = scroller();
      const near = el
        ? el.scrollHeight - el.scrollTop - el.clientHeight < 80
        : document.documentElement.scrollHeight - window.scrollY - window.innerHeight < 160;
      stuck.current = near;
      setAway(!near);
    };
    const el = scroller();
    el?.addEventListener("scroll", measure, { passive: true });
    window.addEventListener("scroll", measure, { passive: true });
    return () => {
      el?.removeEventListener("scroll", measure);
      window.removeEventListener("scroll", measure);
    };
  }, []);

  useLayoutEffect(() => {
    const el = scroller();
    if (first.current) {
      first.current = false;
      if (!el) return; // no celular não sequestra a rolagem da página ao abrir a aba
    }
    if (!stuck.current) return;
    if (el) el.scrollTop = el.scrollHeight;
    else endRef.current?.scrollIntoView({ block: "end" });
  }, [segments.length, liveText]);

  const jump = () => {
    stuck.current = true;
    setAway(false);
    const el = scroller();
    if (el) el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
    else endRef.current?.scrollIntoView({ block: "end", behavior: "smooth" });
  };

  if (segments.length === 0 && !liveText) {
    return <p className="empty">A transcrição aparece aqui assim que o debate começar.</p>;
  }
  const liveWho = liveSpeaker ? speakerMap.get(liveSpeaker) ?? null : null;

  return (
    <div className="transcript">
      {segments.map((seg) => (
        <Utterance
          key={seg.id}
          seg={seg}
          who={resolveSpeaker(seg, speakerMap)}
          candidates={candidates}
          offset={offset}
          onSeek={onSeek}
        />
      ))}
      {liveText && (
        <article className="utter live" style={{ ["--cand" as string]: personColor(liveWho, candidates) ?? "var(--line-strong)" }}>
          <header className="utter-head">
            <PersonTag name={personName(liveWho, candidates) ?? (liveSpeaker ? `Falante ${liveSpeaker}` : null)} color={personColor(liveWho, candidates)} />
            <span className="tag">transcrevendo agora</span>
          </header>
          <p className="utter-text partial">{liveText} …</p>
        </article>
      )}
      <div ref={endRef} />
      {away && (
        <button type="button" className="jump" onClick={jump}>
          Ir para o fim ↓
        </button>
      )}
    </div>
  );
}

const Utterance = memo(function Utterance({
  seg,
  who,
  candidates,
  offset,
  onSeek,
}: {
  seg: Segment;
  who: string | null;
  candidates: Candidate[];
  offset: number;
  onSeek: (ms: number) => void;
}) {
  return (
    <article className="utter" style={{ ["--cand" as string]: personColor(who, candidates) ?? "var(--line-strong)" }}>
      <header className="utter-head">
        <PersonTag name={personName(who, candidates) ?? (seg.speaker_label ? `Falante ${seg.speaker_label}` : null)} color={personColor(who, candidates)} />
        <TimeButton label={fmtTime(videoSeconds(seg.start_ms, { offset_s: offset }))} onClick={() => onSeek(seg.start_ms)} />
      </header>
      <p className="utter-text">
        {seg.sentences.length > 0
          ? seg.sentences.map((s) => (
              <span key={s.i}>
                <button type="button" className="sent" onClick={() => onSeek(s.start_ms)} title={`Ir para ${fmtTime(videoSeconds(s.start_ms, { offset_s: offset }))}`}>
                  {s.text}
                </button>{" "}
              </span>
            ))
          : seg.text}
      </p>
    </article>
  );
});

/* ------------------------------ Carregamento ------------------------------ */

function FeedSkeleton({ failed }: { failed: boolean }) {
  return (
    <div className="feed-skeleton" role="status" aria-live="polite">
      <p className="muted">{failed ? "Sem conexão com o servidor. Tentando novamente…" : "Carregando checagens e transcrição…"}</p>
      {!failed && (
        <div aria-hidden="true">
          <div className="sk-card" />
          <div className="sk-card" />
          <div className="sk-card" />
        </div>
      )}
    </div>
  );
}

/* ------------------------------ Notas ------------------------------ */

function Notes({
  notes,
  candidates,
  speakerMap,
  offset,
  onSeek,
}: {
  notes: Segment[];
  candidates: Candidate[];
  speakerMap: Map<string, string>;
  offset: number;
  onSeek: (ms: number) => void;
}) {
  if (notes.length === 0) {
    return <p className="empty">As notas de cada fala aparecem aqui depois que ela é avaliada.</p>;
  }
  return (
    <ol className="cards">
      {notes.map((seg) => (
        <NoteCard key={seg.id} seg={seg} who={resolveSpeaker(seg, speakerMap)} candidates={candidates} offset={offset} onSeek={onSeek} />
      ))}
    </ol>
  );
}

const NoteCard = memo(function NoteCard({
  seg,
  who,
  candidates,
  offset,
  onSeek,
}: {
  seg: Segment;
  who: string | null;
  candidates: Candidate[];
  offset: number;
  onSeek: (ms: number) => void;
}) {
  const q = seg.quality!;
  return (
          <li className="card note" style={{ ["--cand" as string]: personColor(who, candidates) ?? "var(--line-strong)" }}>
            <div className="card-head">
              <PersonTag name={personName(who, candidates) ?? (seg.speaker_label ? `Falante ${seg.speaker_label}` : null)} color={personColor(who, candidates)} />
              <TimeButton label={fmtTime(videoSeconds(seg.start_ms, { offset_s: offset }))} onClick={() => onSeek(seg.start_ms)} />
            </div>
            <div className="note-body">
              <div className="note-score" aria-label={`Nota ${fmtScore(q.score)} de 10`}>
                <span className="note-num">{fmtScore(q.score)}</span>
                <span className="note-of">/10</span>
              </div>
              <div className="note-text">
                {q.question && (
                  <p className="note-question">
                    <span className="label">Pergunta</span> {q.question}
                  </p>
                )}
                <p>{q.summary}</p>
              </div>
            </div>
            <ul className="pills">
              <li className={`pill ${q.answered_question ? "ok" : "warn"}`}>
                {q.answered_question ? "Respondeu à pergunta" : "Não respondeu à pergunta"}
              </li>
              <li className="pill">Clareza {q.clarity}/10</li>
              <li className={`pill ${q.evasion >= 6 ? "warn" : ""}`}>Evasão {q.evasion}/10</li>
              {q.personal_attack && <li className="pill warn">Ataque pessoal</li>}
            </ul>
          </li>
  );
});
