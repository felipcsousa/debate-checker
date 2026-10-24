"use client";

import { useEffect, useImperativeHandle, useRef, useState, type Ref } from "react";
import type { Debate } from "@debate/shared";
import { dayMonthLabel, hourLabel, parseTitle } from "@/lib/debate-labels";
import { pickPlayer, watchLabel, type EffectivePlayer } from "@/lib/player-mode";
import type { SideLive } from "@/lib/side-lives";
import { Avatar } from "./public/ui";
import { GloboPlayer } from "./GloboPlayer";
import type { PlayerHandle } from "./player";
import { SideLivePicker } from "./SideLivePicker";
import { YouTubePlayer } from "./YouTubePlayer";
import "@/styles/player.css";

export type { EffectivePlayer };

type Choice = EffectivePlayer;
type PlayerDebate = Pick<Debate, "slug" | "globo_id" | "youtube_id" | "player_mode" | "watch_url" | "title" | "starts_at" | "candidates">;

/** "23/10 · 21h30" (rótulo) e "23/10 às 21h30" (leitor de tela), ou null sem horário válido. */
function fmtStart(iso: string | null): { label: string; spoken: string } | null {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  const day = dayMonthLabel(d);
  const hm = hourLabel(d);
  return { label: `${day} · ${hm}`, spoken: `${day} às ${hm}` };
}

const storeKey = (slug: string) => `player-source:${slug}`;

/**
 * Player do debate: Globo, YouTube ou modo segunda tela (sem vídeo, só o link para assistir).
 * A escolha vem de player_mode + IDs (ver pickPlayer); falha do player da Globo cai para o próximo.
 * O espectador pode trocar de fonte (linha sob o vídeo); a escolha é local e some quando o editor muda
 * player_mode/globo_id/youtube_id. O ref repassa ao player ativo; na segunda tela os métodos não fazem nada.
 */
export function VideoPlayer({
  debate,
  ref,
  onModeChange,
}: {
  debate: PlayerDebate;
  ref?: Ref<PlayerHandle>;
  onModeChange?: (mode: EffectivePlayer) => void;
}) {
  const inner = useRef<PlayerHandle>(null);
  const { slug, globo_id, youtube_id, player_mode, watch_url } = debate;
  // Chaves das duas memórias: trocar o que o editor configurou invalida a escolha do espectador, e mexer no
  // player_mode ou no globo_id também perdoa uma falha antiga da Globo (tenta de novo).
  const configKey = `${player_mode}|${globo_id ?? ""}|${youtube_id ?? ""}`;
  const failKey = `${player_mode}|${globo_id ?? ""}`;
  const [failedKey, setFailedKey] = useState<string | null>(null);
  const [override, setOverride] = useState<{ key: string; choice: Choice } | null>(null);
  // Live comentada de terceiros escolhida na segunda tela (só para assistir; não mexe na checagem).
  const [sideLive, setSideLive] = useState<SideLive | null>(null);

  // Escolha guardada na sessão (lida depois de montar, para não divergir do HTML do servidor).
  useEffect(() => {
    try {
      const raw = sessionStorage.getItem(storeKey(slug));
      const saved = raw ? (JSON.parse(raw) as { key?: string; choice?: Choice }) : null;
      if (saved?.key === configKey && (saved.choice === "globo" || saved.choice === "youtube" || saved.choice === "none")) {
        setOverride({ key: saved.key, choice: saved.choice });
      }
    } catch {
      /* sem sessionStorage: a escolha vale só até recarregar */
    }
    // só ao montar (ou trocar de debate)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [slug]);
  const choose = (choice: Choice | null) => {
    setOverride(choice ? { key: configKey, choice } : null);
    try {
      if (choice) sessionStorage.setItem(storeKey(slug), JSON.stringify({ key: configKey, choice }));
      else sessionStorage.removeItem(storeKey(slug));
    } catch {
      /* ignore */
    }
  };

  const globoFailed = globo_id != null && failedKey === failKey;
  const auto = pickPlayer(debate, globoFailed);
  // 'none' do editor vale sempre; fora isso, a escolha do espectador (se ainda válida e possível) vence.
  const choice = override?.key === configKey && player_mode !== "none" ? override.choice : null;
  let mode: EffectivePlayer = auto;
  if (choice === "none") mode = "none";
  else if (choice === "youtube" && youtube_id) mode = "youtube";
  else if (choice === "globo" && globo_id && !globoFailed) mode = "globo";

  useImperativeHandle(
    ref,
    () => ({
      seekTo: (s) => inner.current?.seekTo(s),
      getCurrentTime: () => inner.current?.getCurrentTime() ?? null,
      getDuration: () => inner.current?.getDuration() ?? null,
      isLive: () => inner.current?.isLive() ?? false,
    }),
    [],
  );

  const onChange = useRef(onModeChange);
  useEffect(() => {
    onChange.current = onModeChange;
  }, [onModeChange]);
  useEffect(() => {
    onChange.current?.(mode);
  }, [mode]);

  // Opções que existem agora (player_mode 'none' do editor não oferece nada: não há vídeo para mostrar).
  const options: { label: string; onClick: () => void }[] = [];
  if (player_mode !== "none") {
    if (mode === "globo" && youtube_id) {
      options.push({ label: "Vídeo não carrega? Assistir pelo YouTube", onClick: () => choose("youtube") });
    }
    if (mode === "youtube" && globo_id && player_mode !== "youtube") {
      options.push({
        label: "Voltar ao vídeo da Globo",
        onClick: () => {
          setFailedKey(null);
          choose("globo");
        },
      });
    }
    if (mode !== "none") options.push({ label: "Modo segunda tela", onClick: () => choose("none") });
    else if (auto !== "none") options.push({ label: "Mostrar vídeo", onClick: () => choose(null) });
  }
  const switcher =
    options.length > 0 ? (
      <div className="player-switch">
        {options.map((o) => (
          <button key={o.label} type="button" className="player-switch-btn" onClick={o.onClick}>
            {o.label}
          </button>
        ))}
      </div>
    ) : null;

  if (mode === "globo" && globo_id) {
    return (
      <>
        <GloboPlayer key={globo_id} videoId={globo_id} ref={inner} onFail={() => setFailedKey(failKey)} />
        {switcher}
      </>
    );
  }
  if (mode === "youtube") {
    return (
      <>
        <YouTubePlayer videoId={youtube_id} ref={inner} />
        {switcher}
      </>
    );
  }

  // Debate da Globo com o vídeo desligado pelo editor: o player dela recusa outros domínios.
  const globoBlocked = player_mode === "none" && globo_id != null;
  const when = fmtStart(debate.starts_at);
  const [a, b] = debate.candidates;
  const duel = a && b ? `${a.name} × ${b.name}` : debate.title;
  const { broadcaster } = parseTitle(debate.title);
  const eyebrow = broadcaster === "Debate" ? "Debate" : `Debate ${broadcaster}`;
  const card = (c: (typeof debate.candidates)[number]) => (
    <div className="player-second-cand">
      <Avatar candidate={c} size={160} />
      <b>{c.name}</b>
      {c.party && <small>{c.party}</small>}
    </div>
  );

  const art = (
    <div className="player-second-art" role="img" aria-label={`${duel} — ${eyebrow}${when ? `, ${when.spoken}` : ""}`}>
      <p className="player-second-eyebrow">
        {eyebrow}{when && <> <i aria-hidden="true" /> <span>{when.label}</span></>}
      </p>
      {a && b ? (
        <div className="player-second-duel">
          {card(a)}
          <span className="player-second-x" aria-hidden="true">×</span>
          {card(b)}
        </div>
      ) : (
        <p className="player-second-title">{debate.title}</p>
      )}
      <p className="player-second-cap">Modo segunda tela — assista na TV e acompanhe a checagem aqui</p>
    </div>
  );

  return (
    <div className="player-second">
      {globoBlocked && sideLive ? (
        <>
          <YouTubePlayer key={sideLive.videoId} videoId={sideLive.videoId} />
          <div className="player-side-cap">
            <span>
              Live de <b>{sideLive.name}</b> no YouTube · comentários de terceiros, fora da nossa checagem
            </span>
            <button type="button" className="player-switch-btn" onClick={() => setSideLive(null)}>
              Fechar
            </button>
          </div>
        </>
      ) : (
        art
      )}
      {globoBlocked && (
        <div className="player-second-notice" role="note">
          <span className="player-second-notice-icon" aria-hidden="true">!</span>
          <div>
            <p className="player-second-notice-title">Por limitação da Globo, não conseguimos exibir a transmissão ao vivo aqui.</p>
            <p>A checagem em tempo real acontece normalmente nesta página. Assista na TV ou no g1, ou escolha abaixo uma live comentada.</p>
          </div>
        </div>
      )}
      {globoBlocked && <SideLivePicker slug={slug} selected={sideLive?.videoId ?? null} onSelect={setSideLive} />}
      <div className="player-second-bar">
        {watch_url && (
          <a className="player-second-btn" href={watch_url} target="_blank" rel="noopener noreferrer">
            {watchLabel(watch_url)} <span aria-hidden="true">↗</span>
          </a>
        )}
        {switcher}
      </div>
    </div>
  );
}
