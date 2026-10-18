"use client";

import { useCallback, useMemo, useRef, useState } from "react";
import { VERDICT_LABEL, resolveSpeaker, videoSeconds, type Debate } from "@debate/shared";
import { useFeed } from "@/lib/useFeed";
import { fmtTime, personName } from "@/lib/format";
import { computeHeadline, computeScoreboard, isEvaluated } from "@/lib/score";
import { YouTubePlayer, type PlayerHandle } from "./YouTubePlayer";
import { AI_NOTICE } from "./Shared";
import { Scorebar } from "./public/Scorebar";
import { Metrics } from "./public/Metrics";
import { Timeline, type TimelineMarker, type TimelineSpan } from "./public/Timeline";
import { Column, type Filter, type Item } from "./public/Column";
import { HowModal } from "./public/HowModal";
import { IconInfo, candVars } from "./public/ui";

type Pane = "c0" | "c1" | "score";

export function DebateView({ slug, initialDebate }: { slug: string; initialDebate: Debate }) {
  const { debate, speakerMap, editorLabels, segments, claims, loaded, error } = useFeed(slug, initialDebate);
  const player = useRef<PlayerHandle>(null);
  const [pane, setPane] = useState<Pane>("c0");
  const [filters, setFilters] = useState<Record<string, Filter>>({});
  const [howOpen, setHowOpen] = useState(false);

  const candidates = debate.candidates;
  const offsetS = debate.offset_s;

  // Identidade estável: os cartões memoizados não re-renderizam por causa dos callbacks.
  const seekMs = useCallback((ms: number) => player.current?.seekTo(videoSeconds(ms, { offset_s: offsetS })), [offsetS]);
  const seekS = useCallback((s: number) => player.current?.seekTo(s), []);
  const getTime = useCallback(() => player.current?.getCurrentTime() ?? null, []);
  const openHow = useCallback(() => setHowOpen(true), []);
  const closeHow = useCallback(() => setHowOpen(false), []);

  const segById = useMemo(() => new Map(segments.map((s) => [s.id, s])), [segments]);

  const scores = useMemo(
    () => computeScoreboard(candidates, segments, claims, speakerMap, editorLabels),
    [candidates, segments, claims, speakerMap, editorLabels],
  );
  const headline = useMemo(() => computeHeadline(scores), [scores]);
  const evaluatedTotal = useMemo(() => scores.reduce((a, s) => a + s.evaluated, 0), [scores]);
  const checkedTotal = useMemo(() => scores.reduce((a, s) => a + s.checked, 0), [scores]);

  // Cartões por candidato (checagens + falas avaliadas), mais recente primeiro.
  const itemsByCand = useMemo(() => {
    const m = new Map<string, Item[]>(candidates.map((c) => [c.id, []]));
    for (const c of claims) {
      if (c.status === "hidden") continue;
      const seg = segById.get(c.segment_id);
      const who = seg ? resolveSpeaker(seg, speakerMap, editorLabels) : null;
      m.get(who ?? "")?.push({ key: `c${c.id}`, kind: "claim", ms: c.start_ms, claim: c });
    }
    for (const s of segments) {
      if (!isEvaluated(s)) continue;
      const who = resolveSpeaker(s, speakerMap, editorLabels);
      m.get(who ?? "")?.push({ key: `s${s.id}`, kind: "note", ms: s.start_ms, seg: s });
    }
    const idOf = (i: Item) => (i.kind === "claim" ? i.claim.id : i.seg.id);
    for (const list of m.values()) list.sort((a, b) => b.ms - a.ms || idOf(b) - idOf(a));
    return m;
  }, [candidates, claims, segments, segById, speakerMap, editorLabels]);

  // Linha do tempo: faixas de fala + marcadores de checagem por candidato.
  const { markers, spans, totalS, elapsedS } = useMemo(() => {
    const idx = new Map(candidates.map((c, i) => [c.id, i]));
    const spans: TimelineSpan[] = [];
    let lastEndMs = 0;
    for (const s of segments) {
      lastEndMs = Math.max(lastEndMs, s.end_ms);
      const who = resolveSpeaker(s, speakerMap, editorLabels);
      const i = who != null ? idx.get(who) : undefined;
      if (i == null) continue;
      spans.push({ cand: i, s: videoSeconds(s.start_ms, { offset_s: offsetS }), e: videoSeconds(s.end_ms, { offset_s: offsetS }) });
    }
    const markers: TimelineMarker[] = [];
    let maxS = 0;
    for (const [candId, items] of itemsByCand) {
      const i = idx.get(candId)!;
      for (const it of items) {
        if (it.kind !== "claim" || it.claim.status === "error") continue;
        const c = it.claim;
        const s = videoSeconds(c.start_ms, { offset_s: offsetS });
        maxS = Math.max(maxS, s);
        const verdict = c.status === "done" ? c.verdict : null;
        markers.push({
          id: c.id,
          s,
          verdict,
          cand: i,
          dup: c.duplicate_of != null,
          label: `${personName(candId, candidates)}, ${fmtTime(s)}: ${verdict ? VERDICT_LABEL[verdict] : "verificando"}. ${c.quote.length > 90 ? `${c.quote.slice(0, 90)}…` : c.quote}`,
        });
      }
    }
    const liveS = debate.status === "live" ? videoSeconds(debate.live_audio_ms, { offset_s: offsetS }) : 0;
    const lastS = lastEndMs > 0 ? videoSeconds(lastEndMs, { offset_s: offsetS }) : 0;
    const elapsed = Math.max(liveS, lastS);
    return { markers, spans, totalS: Math.max(60, elapsed, maxS) * 1.02, elapsedS: elapsed };
  }, [candidates, segments, speakerMap, editorLabels, itemsByCand, offsetS, debate.status, debate.live_audio_ms]);

  const setFilter = useCallback((candId: string, f: Filter) => setFilters((p) => (p[candId] === f ? p : { ...p, [candId]: f })), []);

  /** Leva até o cartão da checagem (abre a aba/filtro certos e destaca). */
  const reveal = useCallback(
    (claimId: number, candId: string) => {
      const i = candidates.findIndex((c) => c.id === candId);
      if (i === 0 || i === 1) setPane(`c${i}` as Pane);
      setFilters((p) => (p[candId] === "notes" ? { ...p, [candId]: "all" } : p));
      requestAnimationFrame(() =>
        requestAnimationFrame(() => {
          const el = document.getElementById(`pv-claim-${claimId}`);
          if (!el) return;
          const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
          el.scrollIntoView({ block: "center", behavior: reduce ? "auto" : "smooth" });
          el.classList.remove("is-flash");
          void el.offsetWidth;
          el.classList.add("is-flash");
          setTimeout(() => el.classList.remove("is-flash"), 1800);
        }),
      );
    },
    [candidates],
  );

  const cols = useMemo(() => candidates.slice(0, 2), [candidates]);
  const liveWho = debate.live_speaker ? speakerMap.get(debate.live_speaker) ?? null : null;
  const liveCand = candidates.find((c) => c.id === liveWho) ?? null;
  const liveName = personName(liveWho, candidates) ?? (debate.live_speaker ? `Falante ${debate.live_speaker}` : null);
  const liveText = debate.status === "live" ? debate.live_text.trim() : "";

  return (
    <div className="pv" data-pane={pane} data-cols={cols.length}>
      <header className="pv-top">
        <a className="pv-brand" href="/" aria-label="Checagem ao vivo de debates, ver todos os debates">
          Checagem ao vivo
        </a>
        <h1 className="pv-title">{debate.title}</h1>
      </header>

      {error && loaded && (
        <p className="pv-conn" role="status">
          {error}
        </p>
      )}

      <Scorebar
        scores={scores}
        headline={headline}
        status={debate.status}
        elapsedS={elapsedS}
        loaded={loaded}
        evaluated={evaluatedTotal}
        checked={checkedTotal}
        onHow={openHow}
      />

      <div className="pv-tabs" role="group" aria-label="Seções">
        {cols.map((c, i) => (
          <button
            key={c.id}
            type="button"
            aria-pressed={pane === `c${i}`}
            aria-controls={`c${i}`}
            className="pv-tab pv-cv"
            style={candVars(c)}
            onClick={() => setPane(`c${i}` as Pane)}
          >
            <i aria-hidden="true" />
            <span>{c.name}</span>
          </button>
        ))}
        <button type="button" aria-pressed={pane === "score"} aria-controls="score" className="pv-tab" onClick={() => setPane("score")}>
          <span>Placar</span>
        </button>
      </div>

      <div className="pv-main">
        {cols[0] && (
          <Column
            paneId="c0"
            candidate={cols[0]}
            items={itemsByCand.get(cols[0].id) ?? []}
            filter={filters[cols[0].id] ?? "all"}
            onFilter={setFilter}
            offset={offsetS}
            loaded={loaded}
            onSeekMs={seekMs}
            onJump={reveal}
          />
        )}

        <div className="pv-center">
          <div className="pv-center-scroll">
          <div className="pv-stage">
            <div className="pv-player">
              <YouTubePlayer videoId={debate.youtube_id} ref={player} />
            </div>
            <div className={`pv-ticker ${liveCand ? "pv-cv" : ""}`} style={liveCand ? candVars(liveCand) : undefined}>
              {liveText ? (
                <>
                  <span className="pv-ticker-who">
                    <span className="pv-eq" aria-hidden="true">
                      <i />
                      <i />
                      <i />
                    </span>
                    <span className="pv-ticker-name">{liveName ?? "Falando agora"}</span>
                    {liveName && <span className="pv-ticker-state">com a palavra</span>}
                  </span>
                  <p className="pv-ticker-text">{liveText.length > 240 ? `…${liveText.slice(-240)}` : liveText}</p>
                </>
              ) : (
                <span className="pv-ticker-idle">
                  {debate.status === "live"
                    ? "Ao vivo. A transcrição do trecho atual aparece aqui."
                    : debate.status === "ended"
                      ? "Debate encerrado. Clique nos marcadores e nos horários para rever os trechos."
                      : debate.status === "stopping"
                        ? "Encerrando a transmissão…"
                        : "Aguardando o início do debate."}
                </span>
              )}
            </div>
          </div>

          <Timeline
            candidates={cols}
            markers={markers}
            spans={spans}
            totalS={totalS}
            getTime={getTime}
            onSeek={seekS}
            onPick={reveal}
          />

          <div id="score" className="pv-pane-score" data-pane="score">
            <Metrics scores={scores} loaded={loaded} onHow={openHow} />
          </div>

          </div>

          <p className="pv-notice" role="note">
            <IconInfo size={14} />
            <span>{AI_NOTICE}</span>
          </p>
        </div>

        {cols[1] && (
          <Column
            paneId="c1"
            candidate={cols[1]}
            items={itemsByCand.get(cols[1].id) ?? []}
            filter={filters[cols[1].id] ?? "all"}
            onFilter={setFilter}
            offset={offsetS}
            loaded={loaded}
            onSeekMs={seekMs}
            onJump={reveal}
          />
        )}
      </div>

      <HowModal open={howOpen} onClose={closeHow} />
    </div>
  );
}
