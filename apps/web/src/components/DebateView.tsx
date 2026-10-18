"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { BREAK, VERDICT_LABEL, isRunning, videoSeconds, type Debate } from "@debate/shared";
import { useFeed } from "@/lib/useFeed";
import { useAudience } from "@/lib/useAudience";
import { useGaHeartbeat } from "@/lib/useGaHeartbeat";
import { useTvMode } from "@/lib/useTvMode";
import { fmtTime, personName } from "@/lib/format";
import { deriveLive } from "@/lib/live";
import { checkPace } from "@/lib/pace";
import { computeHeadline, computeScoreboard } from "@/lib/score";
import { YouTubePlayer, type PlayerHandle } from "./YouTubePlayer";
import { AI_NOTICE } from "./Shared";
import { TopBar } from "./public/TopBar";
import { Scorebar } from "./public/Scorebar";
import { Metrics } from "./public/Metrics";
import { Timeline, type TimelineMarker, type TimelineSpan } from "./public/Timeline";
import { Feed, type RevealRequest } from "./public/Feed";
import { Spotlight } from "./public/Spotlight";
import { NowBar } from "./public/NowBar";
import { PlayerCountdown } from "./public/PlayerCountdown";
import { Summary } from "./public/Summary";
import { HowModal } from "./public/HowModal";
import { Toast } from "./public/Toast";
import { TvTicker } from "./public/TvTicker";
import { TvPix } from "./public/TvPix";
import { Tour } from "./public/Tour";
import { IconInfo } from "./public/ui";
import { isWorking } from "./public/Cards";
import { CrowdPane, CrowdTab, useCrowdPref } from "./public/Crowd";
import { ShareNudge } from "./public/ShareNudge";

type Pane = "feed" | "score" | "crowd";
type Phase = "pre" | "live" | "ended";

const PIN_KEY = "dc-pin";
/** Última checagem aberta por clique nesta aba (ver jumpTo): o ?c= igual a ela não é um link de fora. */
const SELF_CLAIM_KEY = "pv-c-self";

export function DebateView({ slug, initialDebate }: { slug: string; initialDebate: Debate }) {
  const { debate, speakerMaps, segments, claims, loaded, error, serverNow } = useFeed(slug, initialDebate);
  const player = useRef<PlayerHandle>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const playerBoxRef = useRef<HTMLDivElement>(null);
  // Debate já encerrado ao abrir: começa pelo resumo/placar (o vídeo fica à vista nos dois painéis).
  const [pane, setPane] = useState<Pane>(() => (initialDebate.status === "ended" ? "score" : "feed"));
  const [howOpen, setHowOpen] = useState(false);
  const [reveal, setReveal] = useState<RevealRequest | null>(null);
  const [pinned, setPinned] = useState(true);

  const candidates = debate.candidates;
  const offsetS = debate.offset_s;
  const status = debate.status;
  const audience = useAudience(slug, status, debate.starts_at);
  const { tv, toggle: toggleTv } = useTvMode();
  // Torcida + chat: terceira aba da lateral, desligável (fica só um ícone na fileira de abas).
  const crowd = useCrowdPref();
  const { enable: enableCrowd, disable: disableCrowd } = crowd;
  const openCrowd = useCallback(() => {
    enableCrowd();
    setPane("crowd");
  }, [enableCrowd]);
  const hideCrowd = useCallback(() => {
    disableCrowd();
    setPane((p) => (p === "crowd" ? "feed" : p));
  }, [disableCrowd]);
  useGaHeartbeat(slug, status);

  // Fase da página. O "agora" da contagem regressiva fica no cliente (PlayerCountdown):
  // o HTML vem de CDN e a fase aqui só depende de dados, então não diverge na hidratação.
  const phase: Phase = status === "ended" ? "ended" : isRunning(status) || segments.length > 0 ? "live" : "pre";
  const skewMs = serverNow ? serverNow.server - serverNow.local : 0;

  /* ---------------------------------- player ---------------------------------- */

  /** No celular, se o vídeo saiu da tela (não fixado), traz de volta ao tocar num horário. */
  const showPlayer = useCallback(() => {
    const box = playerBoxRef.current;
    // Modo TV: o vídeo sempre está à vista (lido do DOM para não mudar a identidade do callback).
    if (!box || rootRef.current?.dataset.mode === "tv" || window.innerWidth >= 1024) return;
    const r = box.getBoundingClientRect();
    if (r.bottom < 40 || r.top > window.innerHeight - 40) {
      const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      box.scrollIntoView({ block: "start", behavior: reduce ? "auto" : "smooth" });
    }
  }, []);
  // Identidade estável: os cartões memoizados não re-renderizam por causa dos callbacks.
  const seekMs = useCallback(
    (ms: number) => {
      player.current?.seekTo(videoSeconds(ms, { offset_s: offsetS }));
      showPlayer();
    },
    [offsetS, showPlayer],
  );
  const seekS = useCallback(
    (s: number) => {
      player.current?.seekTo(s);
      showPlayer();
    },
    [showPlayer],
  );
  const getTime = useCallback(() => player.current?.getCurrentTime() ?? null, []);
  const getLag = useCallback(() => {
    const p = player.current;
    if (!p || !p.isLive()) return null;
    const d = p.getDuration();
    const t = p.getCurrentTime();
    return d != null && t != null && d > 0 ? d - t : null;
  }, []);
  const goLive = useCallback(() => {
    const d = player.current?.getDuration();
    if (d != null && d > 0) player.current?.seekTo(d);
  }, []);
  const openHow = useCallback(() => setHowOpen(true), []);
  const closeHow = useCallback(() => setHowOpen(false), []);

  /* ----------------------------------- dados ----------------------------------- */

  const live = useMemo(() => deriveLive(candidates, segments, claims, speakerMaps), [candidates, segments, claims, speakerMaps]);
  const scores = useMemo(() => computeScoreboard(candidates, segments, claims, speakerMaps), [candidates, segments, claims, speakerMaps]);
  const paceMs = useMemo(() => checkPace(claims), [claims]);
  const headline = useMemo(() => computeHeadline(scores, status, debate.starts_at), [scores, status, debate.starts_at]);

  const { latest, working } = useMemo(() => {
    let latest = null as (typeof live.claimItems)[number] | null;
    let working = 0;
    for (const it of live.claimItems) {
      if (isWorking(it.claim)) working++;
      else if (it.claim.status === "done" && it.claim.verdict && it.claim.duplicate_of == null) {
        if (!latest || it.claim.start_ms >= latest.claim.start_ms) latest = it;
      }
    }
    return { latest, working };
  }, [live]);

  // Linha do tempo: faixas de fala e marcadores de checagem, só de candidatos (nunca intervalo).
  const { markers, spans, totalS, elapsedS } = useMemo(() => {
    const spans: TimelineSpan[] = [];
    let lastEndMs = 0;
    for (const t of live.turns) {
      if (t.cand < 0) continue;
      for (const s of t.segs) spans.push({ cand: t.cand, s: videoSeconds(s.start_ms, { offset_s: offsetS }), e: videoSeconds(s.end_ms, { offset_s: offsetS }) });
    }
    for (const s of segments) lastEndMs = Math.max(lastEndMs, s.end_ms);
    const markers: TimelineMarker[] = [];
    let maxS = 0;
    for (const { claim: c, cand, candId } of live.claimItems) {
      if (c.status === "error") continue;
      const s = videoSeconds(c.start_ms, { offset_s: offsetS });
      maxS = Math.max(maxS, s);
      const verdict = c.status === "done" ? c.verdict : null;
      markers.push({
        id: c.id,
        s,
        verdict,
        cand,
        dup: c.duplicate_of != null,
        label: `${personName(candId, candidates)}, ${fmtTime(s)}: ${verdict ? VERDICT_LABEL[verdict] : "verificando"}. ${c.quote.length > 90 ? `${c.quote.slice(0, 90)}…` : c.quote}`,
      });
    }
    const liveS = status === "live" ? videoSeconds(debate.live_audio_ms, { offset_s: offsetS }) : 0;
    const lastS = lastEndMs > 0 ? videoSeconds(lastEndMs, { offset_s: offsetS }) : 0;
    const elapsed = Math.max(liveS, lastS);
    return { markers, spans, totalS: Math.max(60, elapsed, maxS) * 1.02, elapsedS: elapsed };
  }, [candidates, segments, live, offsetS, status, debate.live_audio_ms]);

  // Quem fala agora: mapa do rótulo ao vivo; se o rótulo ainda não tem mapa e é o mesmo do
  // último trecho, vale quem falou esse trecho.
  const lastSeg = segments.length ? segments[segments.length - 1] : null;
  const liveLabel = debate.live_speaker;
  // Intervalo detectado no último trecho do mesmo rótulo vence o mapa (anúncios reaproveitam rótulos).
  const lastSegWho = lastSeg && lastSeg.speaker_label === liveLabel ? live.whoBySeg.get(lastSeg.id) ?? null : null;
  const liveWho = liveLabel ? (lastSegWho === BREAK ? BREAK : speakerMaps.map.get(liveLabel) ?? lastSegWho) : null;
  const liveIsBreak = liveWho === BREAK;
  const liveCand = candidates.find((c) => c.id === liveWho) ?? null;
  const liveText = status === "live" && !liveIsBreak ? debate.live_text.trim() : "";
  const liveName = liveIsBreak ? null : personName(liveWho, candidates) ?? (liveText ? "Identificando quem fala" : null);
  const speakingId = status === "live" && liveText && liveCand ? liveCand.id : null;
  const lastTurn = live.turns.length ? live.turns[live.turns.length - 1] : null;
  const lastTurnCand = lastTurn && lastTurn.cand >= 0 ? candidates[lastTurn.cand] : null;
  const lastText = lastTurn && !live.inBreak ? lastTurn.segs[lastTurn.segs.length - 1].text.trim() : "";

  /* ------------------------------ navegação/estado ------------------------------ */

  const revealN = useRef(0);
  const openClaim = useCallback((id: number, instant = false) => {
    setPane("feed");
    setReveal({ id, n: ++revealN.current, instant });
  }, []);
  // Ação do visitante (abrir/ir à checagem): a barra de endereços passa a apontar para ela (?c=<id>),
  // assim quem copia o link leva a checagem. replaceState: não polui o histórico nem recarrega nada.
  // O id também fica em sessionStorage (desta aba): num F5 / puxar para atualizar, o ?c= escolhido
  // pelo próprio visitante não deve reabrir a checagem nem levar o vídeo de volta ao trecho antigo.
  const jumpTo = useCallback(
    (id: number) => {
      openClaim(id);
      try {
        sessionStorage.setItem(SELF_CLAIM_KEY, String(id));
      } catch {
        /* sem armazenamento */
      }
      try {
        const u = new URL(window.location.href);
        u.searchParams.set("c", String(id));
        // estado null: o replaceState do Next só sincroniza a URL canônica quando o estado não tem __NA
        window.history.replaceState(null, "", `${u.pathname}${u.search}${u.hash}`);
      } catch {
        /* sem history: o link continua sendo o do debate */
      }
    },
    [openClaim],
  );
  // Link direto para uma checagem (?c=<id>, destino de /d/<slug>/c/<id>): abre a transcrição
  // nela, destaca e leva o vídeo ao trecho (o player guarda o pedido até ficar pronto).
  // Lido uma vez, depois da primeira carga; se a checagem não estiver no feed, ignora.
  const deepLink = useRef<number | null | undefined>(undefined);
  useEffect(() => {
    if (!loaded || deepLink.current === null) return;
    if (deepLink.current === undefined) {
      let v = NaN;
      try {
        v = Number(new URLSearchParams(window.location.search).get("c"));
      } catch {
        /* sem query */
      }
      deepLink.current = Number.isInteger(v) && v > 0 ? v : null;
      try {
        if (deepLink.current != null && sessionStorage.getItem(SELF_CLAIM_KEY) === String(deepLink.current)) deepLink.current = null;
      } catch {
        /* sem armazenamento */
      }
    }
    const id = deepLink.current;
    deepLink.current = null;
    if (id == null) return;
    const item = live.claimItems.find((i) => i.claim.id === id);
    if (!item) return;
    openClaim(id, true);
    player.current?.seekTo(videoSeconds(item.claim.start_ms, { offset_s: offsetS }));
  }, [loaded, live.claimItems, openClaim, offsetS]);

  // Abas do celular: quantos itens novos chegaram na transcrição enquanto o visitante via o placar.
  const itemCount = useMemo(() => live.turns.reduce((a, t) => a + t.segs.length, 0) + live.claimItems.length, [live]);
  const seenCount = useRef<number | null>(null);
  if (pane === "feed" || !loaded) seenCount.current = itemCount;
  const unreadFeed = pane !== "feed" && seenCount.current != null ? Math.max(0, itemCount - seenCount.current) : 0;

  // Vídeo fixo no topo (celular): escolha do visitante, guardada neste navegador.
  useEffect(() => {
    try {
      if (localStorage.getItem(PIN_KEY) === "0") setPinned(false);
    } catch {
      /* sem armazenamento */
    }
  }, []);
  const togglePin = useCallback(() => {
    setPinned((p) => {
      try {
        localStorage.setItem(PIN_KEY, p ? "0" : "1");
      } catch {
        /* sem armazenamento */
      }
      return !p;
    });
  }, []);

  // Altura do que gruda no topo (vídeo + faixa "falando agora"): as abas grudam logo abaixo.
  useEffect(() => {
    const root = rootRef.current;
    const stage = stageRef.current;
    if (!root || !stage) return;
    // Modo TV: nada gruda (palco estático, faixa "falando agora" oculta).
    if (tv) {
      root.style.setProperty("--pv-stick", "0px");
      return;
    }
    const now = stage.querySelector<HTMLElement>(".pv-now");
    const measure = () => {
      let h = 0;
      if (getComputedStyle(stage).position === "sticky") h = stage.offsetHeight;
      else if (now && getComputedStyle(now).position === "sticky") h = now.offsetHeight;
      root.style.setProperty("--pv-stick", `${h}px`);
    };
    measure();
    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(measure) : null;
    ro?.observe(stage);
    if (now) ro?.observe(now);
    window.addEventListener("resize", measure);
    return () => {
      ro?.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, [phase, pinned, pane, tv]);

  const playerEl = <YouTubePlayer videoId={debate.youtube_id} ref={player} />;
  const cols = candidates.length;

  return (
    <div ref={rootRef} className="pv pv-room" data-phase={phase} data-pane={pane} data-pin={pinned ? "on" : "off"} data-cols={cols} data-mode={tv ? "tv" : undefined}>
      <TopBar
        title={debate.title}
        candidates={candidates}
        status={status}
        elapsedS={elapsedS}
        showClock={phase === "live"}
        viewers={audience}
        tv={tv}
        onToggleTv={toggleTv}
      />

      {error && loaded && (
        <p className="pv-conn" role="status">
          {error}
        </p>
      )}

      <Scorebar scores={scores} headline={headline} loaded={loaded} speakingId={speakingId} skewMs={skewMs} onHow={openHow} />

      <div className="pv-main">
        <div className="pv-stagecol">
          <div ref={stageRef} className="pv-stage">
            <div ref={playerBoxRef} className="pv-player">
              {playerEl}
              {phase === "pre" && <PlayerCountdown startsAt={debate.starts_at} skewMs={skewMs} />}
            </div>
            <NowBar
              status={status}
              liveText={liveText}
              liveCand={liveCand}
              liveName={liveName}
              inBreak={live.inBreak || liveIsBreak}
              lastCand={lastTurnCand}
              lastName={lastTurn ? (lastTurnCand?.name ?? personName(lastTurn.who, candidates)) : null}
              lastText={lastText}
              getLag={getLag}
              onGoLive={goLive}
              pinned={pinned}
              onTogglePin={togglePin}
            />
          </div>

          <p className="pv-notice" role="note">
            <IconInfo size={14} />
            <span>{AI_NOTICE}</span>
          </p>
        </div>

        <div className="pv-side">
          <div className="pv-tabs" role="group" aria-label="Seções">
            <button type="button" aria-pressed={pane === "feed"} aria-controls="feed" data-tour="feed" className="pv-tab" onClick={() => setPane("feed")}>
              {phase === "live" && <span className="pv-live-dot" aria-hidden="true" />}
              <span>{phase === "ended" ? "Transcrição" : "Ao vivo"}</span>
              {unreadFeed > 0 && (
                <span className="pv-badge" aria-label={`${unreadFeed} novos`}>
                  {unreadFeed > 99 ? "99+" : unreadFeed}
                </span>
              )}
            </button>
            <button type="button" aria-pressed={pane === "score"} aria-controls="score" data-tour="score" className="pv-tab" onClick={() => setPane("score")}>
              <span>{phase === "ended" ? "Resumo" : "Placar"}</span>
            </button>
            <CrowdTab on={crowd.on} active={pane === "crowd"} onOpen={openCrowd} focusRef={crowd.focusRef} />
          </div>

          <Feed
            candidates={candidates}
            turns={live.turns}
            claimItems={live.claimItems}
            offset={offsetS}
            loaded={loaded}
            liveWho={speakingId}
            reveal={reveal}
            onSeekMs={seekMs}
            onJump={jumpTo}
          >
            <Spotlight item={latest} loaded={loaded} working={working} paceMs={paceMs} candidates={candidates} offset={offsetS} onSeekMs={seekMs} onOpen={jumpTo} />
          </Feed>

          <div id="score" className="pv-pane-score">
            {phase === "ended" && (
              <Summary
                scores={scores}
                headline={headline}
                claimItems={live.claimItems}
                durationS={elapsedS}
                offset={offsetS}
                onSeekMs={seekMs}
                onOpen={jumpTo}
              />
            )}
            <Timeline candidates={candidates} markers={markers} spans={spans} totalS={totalS} getTime={getTime} onSeek={seekS} onPick={jumpTo} />
            <Metrics scores={scores} loaded={loaded} onHow={openHow} />
          </div>

          {crowd.on && <CrowdPane slug={slug} candidates={candidates} status={status} active={pane === "crowd" && !tv} onHide={hideCrowd} />}
        </div>
      </div>

      {tv && <TvTicker item={latest} candidates={candidates} />}
      {tv && <TvPix slug={slug} />}

      <HowModal open={howOpen} onClose={closeHow} />
      <Toast />
      <Tour tv={tv} />
      <ShareNudge slug={slug} title={debate.title} candidates={candidates} tv={tv} />
    </div>
  );
}
