"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { BREAK, VERDICT_LABEL, isRunning, videoSeconds, type Claim, type Debate, type Turn as TurnV2 } from "@debate/shared";
import { pickPlayer } from "@/lib/player-mode";
import { useFeed } from "@/lib/useFeed";
import { useAudience } from "@/lib/useAudience";
import { useGaHeartbeat } from "@/lib/useGaHeartbeat";
import { useTvMode } from "@/lib/useTvMode";
import { fmtTime, personName } from "@/lib/format";
import { deriveLive } from "@/lib/live";
import { checkPace } from "@/lib/pace";
import { computeHeadline, computeScoreboard } from "@/lib/score";
import { METRICS_V2, applyReviews, computeScoreboardV2 } from "@/lib/score-v2";
import { editorToken, hasEditorToken, useV2 } from "@/lib/useV2";
import { initialVersion, resolveVersion, versionsAvailable, type Version } from "@/lib/version";
import type { PlayerHandle } from "./player";
import { VideoPlayer, type EffectivePlayer } from "./VideoPlayer";
import { AI_NOTICE } from "./Shared";
import { TopBar } from "./public/TopBar";
import { Scorebar } from "./public/Scorebar";
import { Metrics } from "./public/Metrics";
import { VersionBar } from "./public/VersionBar";
import { ChangesModal } from "./public/ChangesModal";
import { Rail, Timeline, type RailBlock, type TimelineMarker, type TimelineSpan } from "./public/Timeline";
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
import { IconInfo, SeekableContext } from "./public/ui";
import { ReviewsContext, isWorking } from "./public/Cards";
import { CrowdPane, CrowdTab, useCrowdPref } from "./public/Crowd";
import { ShareNudge } from "./public/ShareNudge";

type Pane = "feed" | "score" | "crowd";
type Phase = "pre" | "live" | "ended";

const PIN_KEY = "dc-pin";
/** Última checagem aberta por clique nesta aba (ver jumpTo): o ?c= igual a ela não é um link de fora. */
const SELF_CLAIM_KEY = "pv-c-self";

export function DebateView({ slug, initialDebate }: { slug: string; initialDebate: Debate }) {
  // Prévia da v2 antes de publicada: o feed público não leva turnos nem revisões, então quem tem o token do editor
  // (e já viu a v2 carregar) lê o feed do editor, que traz tudo. Depois de publicada, volta ao feed público.
  const [previewToken, setPreviewToken] = useState("");
  const { debate, speakerMaps, segments, claims, turns, claimReviews, loaded, error, serverNow, apply } = useFeed(slug, initialDebate, {
    editorToken: previewToken || undefined,
  });
  const player = useRef<PlayerHandle>(null);
  // Qual player está ativo (a Globo pode falhar e cair para o YouTube ou a segunda tela); "none" encolhe a caixa do vídeo.
  const [playerKind, setPlayerKind] = useState<EffectivePlayer>(() => pickPlayer(initialDebate, false));
  const rootRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const playerBoxRef = useRef<HTMLDivElement>(null);
  // Debate já encerrado ao abrir: começa pelo resumo/placar (o vídeo fica à vista nos dois painéis).
  const [pane, setPane] = useState<Pane>(() => (initialDebate.status === "ended" ? "score" : "feed"));
  const [howOpen, setHowOpen] = useState(false);
  const [changesOpen, setChangesOpen] = useState(false);
  // Versão da análise: a v2 é o padrão (ver lib/version.ts). O primeiro render só depende dos dados do servidor
  // (o HTML vem de CDN e é igual para todos); a escolha do visitante (?v=1 / ?v=2, seletor) entra depois de montar.
  const [asked, setAsked] = useState<Version | null>(null);
  const [previewAsked, setPreviewAsked] = useState(false);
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
  // Na segunda tela não há vídeo: clicar num horário não pula nem rola até a arte.
  const seekMs = useCallback(
    (ms: number) => {
      if (rootRef.current?.dataset.player === "none") return;
      player.current?.seekTo(videoSeconds(ms, { offset_s: offsetS }));
      showPlayer();
    },
    [offsetS, showPlayer],
  );
  const seekS = useCallback(
    (s: number) => {
      if (rootRef.current?.dataset.player === "none") return;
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
  const openChanges = useCallback(() => setChangesOpen(true), []);
  const closeChanges = useCallback(() => setChangesOpen(false), []);

  /* ----------------------------------- dados ----------------------------------- */

  // Análise v2: com ela publicada, o feed já a entrega (nada a baixar). Antes de publicada, só a prévia do editor
  // (?v=2 com o token neste navegador) a baixa; ela segue ligada depois de pedida, para o seletor não sumir ao voltar à v1.
  const wantV2 = (asked ?? initialVersion(debate)) === "2";
  const v2 = useV2(slug, (wantV2 || changesOpen || previewAsked) && (!!debate.v2_published || previewAsked), {
    published: debate.v2_published === true,
    loaded,
    turns,
    claimReviews,
    apply,
  });
  // A base da prévia só carrega para quem o servidor reconheceu como editor (a rota /v2 responde 404 aos demais).
  useEffect(() => {
    if (debate.v2_published) setPreviewToken("");
    else if (previewAsked && v2.status === "ready") setPreviewToken(editorToken());
  }, [debate.v2_published, previewAsked, v2.status]);
  const v2Ready = v2.status === "ready" && v2.data != null;
  // v2 disponível, seletor (só em debate com histórico v1 ou na prévia do editor) e a versão em uso. Se a v2 sair do
  // ar (editor despublicou) ou nunca existiu, cai para a v1 em silêncio.
  const { v2: v2Avail, selector: showVersions } = versionsAvailable(debate, v2Ready);
  const version = resolveVersion(debate, asked, v2Ready);
  const inV2 = version === "2" && v2Ready;
  const v2Loading = v2Avail && version === "2" && (v2.status === "idle" || v2.status === "loading");
  const v2Failed = showVersions && version === "2" && (v2.status === "error" || v2.status === "unavailable");
  const reviews = v2.data?.claim_reviews;
  // Só as revisões que de fato valem: a do editor vence (checagem editada fica como está) e veredito desconhecido é ignorado.
  const reviewMap = useMemo(() => {
    if (!inV2 || !reviews) return null;
    const edited = new Set(claims.filter((c) => c.edited_by_editor).map((c) => c.id));
    return new Map(reviews.filter((r) => !edited.has(r.claim_id) && typeof r.verdict === "string" && r.verdict in VERDICT_LABEL).map((r) => [r.claim_id, r]));
  }, [inV2, reviews, claims]);
  // Na v2 as checagens aparecem com o veredito revisado (o cache mantém a identidade dos objetos, para os cartões memoizados).
  const reviewCache = useMemo(() => new WeakMap<Claim, Claim>(), [reviews]);
  const shownClaims = useMemo(() => (inV2 && reviews ? applyReviews(claims, reviews, reviewCache) : claims), [inV2, reviews, claims, reviewCache]);

  const live = useMemo(() => deriveLive(candidates, segments, shownClaims, speakerMaps), [candidates, segments, shownClaims, speakerMaps]);
  const scoresV1 = useMemo(() => computeScoreboard(candidates, segments, claims, speakerMaps), [candidates, segments, claims, speakerMaps]);
  const scoresV2 = useMemo(
    () => (v2.data ? computeScoreboardV2(candidates, v2.data.turns, claims, v2.data.claim_reviews, speakerMaps, segments) : null),
    [v2.data, candidates, claims, speakerMaps, segments],
  );
  const scores = inV2 && scoresV2 ? scoresV2 : scoresV1;
  const paceMs = useMemo(() => checkPace(claims), [claims]);
  // v2: a avaliação é do turno e aparece no último trecho dele que está na transcrição (null na v1: vale a de cada fala).
  const assessBySeg = useMemo(() => {
    if (!inV2) return null;
    const shown = new Set<number>();
    for (const t of live.turns) for (const s of t.segs) shown.add(s.id);
    const m = new Map<number, TurnV2>();
    for (const t of turns) {
      if (t.status !== "done" || !t.quality || !Array.isArray(t.segment_ids)) continue;
      let last = -1;
      for (const id of t.segment_ids) if (shown.has(id) && id > last) last = id;
      if (last >= 0) m.set(last, t);
    }
    return m;
  }, [inV2, turns, live.turns]);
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
  const { markers, spans, blocks, totalS, elapsedS } = useMemo(() => {
    const spans: TimelineSpan[] = [];
    // Trilho: um bloco por turno de fala (candidatos na cor deles; mediação e outros, neutros).
    const blocks: RailBlock[] = [];
    for (const t of live.turns) {
      if (t.who == null) continue;
      blocks.push({ cand: t.cand, s: videoSeconds(t.startMs, { offset_s: offsetS }), e: videoSeconds(t.endMs, { offset_s: offsetS }) });
    }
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
    return { markers, spans, blocks, totalS: Math.max(60, elapsed, maxS) * 1.02, elapsedS: elapsed };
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
  // ?v=1 / ?v=2 na abertura: escolhem a versão (só valem onde há seletor; senão a v2, ou a v1 sem v2).
  const defaultVersion = initialVersion(debate);
  useEffect(() => {
    try {
      const v = new URLSearchParams(window.location.search).get("v");
      if (v === "2") {
        // Antes de publicada, só o editor (com token neste navegador) pede a v2; visitante comum nem consulta.
        if (hasEditorToken()) setPreviewAsked(true);
        setAsked("2");
      } else if (v === "1") {
        setAsked("1");
      }
    } catch {
      /* sem query */
    }
  }, []);
  const changeVersion = useCallback(
    (v: Version) => {
      setAsked(v);
      try {
        const u = new URL(window.location.href);
        // O endereço guarda só o que foge do padrão do debate.
        if (v !== defaultVersion) u.searchParams.set("v", v);
        else u.searchParams.delete("v");
        window.history.replaceState(null, "", `${u.pathname}${u.search}${u.hash}`);
      } catch {
        /* sem history: o link continua sendo o do debate */
      }
    },
    [defaultVersion],
  );
  // "O que mudou" leva ao vídeo ou a uma checagem: fecha o modal para a página aparecer.
  const seekFromChanges = useCallback(
    (ms: number) => {
      setChangesOpen(false);
      seekMs(ms);
    },
    [seekMs],
  );
  const openClaimFromChanges = useCallback(
    (id: number) => {
      setChangesOpen(false);
      changeVersion("2");
      jumpTo(id);
    },
    [changeVersion, jumpTo],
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
      // Vídeo solto: o palco vira display: contents (sem caixa), e quem gruda é a faixa.
      const st = getComputedStyle(stage);
      if (st.position === "sticky" && st.display !== "contents") h = stage.offsetHeight;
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

  const playerEl = <VideoPlayer debate={debate} ref={player} onModeChange={setPlayerKind} />;
  const cols = candidates.length;

  return (
    <ReviewsContext.Provider value={reviewMap}>
      <SeekableContext.Provider value={playerKind !== "none"}>
        <div ref={rootRef} className="pv pv-room" data-phase={phase} data-pane={pane} data-pin={pinned ? "on" : "off"} data-cols={cols} data-mode={tv ? "tv" : undefined} data-player={playerKind === "none" ? "none" : undefined}>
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

          <Scorebar
            scores={scores}
            headline={headline}
            loaded={loaded && !v2Loading}
            speakingId={speakingId}
            skewMs={skewMs}
            onHow={openHow}
            eyebrow={showVersions ? (inV2 ? "Placar revisado (v2)" : "Placar ao vivo (v1)") : undefined}
            revised={inV2}
          />
          {showVersions && <VersionBar version={version} onChange={changeVersion} onChanges={openChanges} loading={v2Loading} failed={v2Failed} />}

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

              <Rail candidates={candidates} blocks={blocks} markers={markers} totalS={totalS} getTime={getTime} onSeek={seekS} onPick={jumpTo} />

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
                assessBySeg={assessBySeg}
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
                    byTurn={inV2}
                  />
                )}
                <Timeline candidates={candidates} markers={markers} spans={spans} totalS={totalS} getTime={getTime} onSeek={seekS} onPick={jumpTo} />
                <Metrics scores={scores} loaded={loaded && !v2Loading} onHow={openHow} defs={inV2 ? METRICS_V2 : undefined} />
              </div>

              {crowd.on && <CrowdPane slug={slug} candidates={candidates} status={status} active={pane === "crowd" && !tv} onHide={hideCrowd} />}
            </div>
          </div>

          {tv && <TvTicker item={latest} candidates={candidates} />}
          {tv && <TvPix slug={slug} />}

          <HowModal open={howOpen} onClose={closeHow} version={inV2 ? "2" : "1"} versions={showVersions} />
          {showVersions && (
            <ChangesModal
              open={changesOpen}
              onClose={closeChanges}
              candidates={candidates}
              v2={v2}
              scoresV1={scoresV1}
              scoresV2={scoresV2}
              segments={segments}
              claims={claims}
              speakerMaps={speakerMaps}
              offset={offsetS}
              onSeekMs={seekFromChanges}
              onOpenClaim={openClaimFromChanges}
            />
          )}
          <Toast />
          <Tour tv={tv} />
          <ShareNudge slug={slug} title={debate.title} candidates={candidates} tv={tv} />
        </div>
      </SeekableContext.Provider>
    </ReviewsContext.Provider>
  );
}
