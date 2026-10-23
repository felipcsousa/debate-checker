"use client";

import Link from "next/link";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  BREAK,
  JOURNALIST,
  MEDIATOR,
  OTHER,
  VERDICT_LABEL,
  VOTER,
  resolveSpeaker,
  resolveSpeakerSource,
  videoSeconds,
  type Candidate,
  type Claim,
  type Debate,
  type PlayerMode,
  type QuestionMark,
  type Segment,
  type SpeakerMapEntry,
  type SpeakerMaps,
  type Verdict,
} from "@debate/shared";
import { useFeed } from "@/lib/useFeed";
import { VERDICT_ORDER, fmtTime, personColor, personName } from "@/lib/format";
import { EditorGate, type EditorApi } from "./EditorAuth";
import type { PlayerHandle } from "./player";
import { VideoPlayer } from "./VideoPlayer";
import { PersonTag, StatusBadge, VerdictBadge } from "./Shared";
import { EditorShell, ADMIN_USER } from "./EditorShell";

export function EditorDebate({ slug, initialDebate }: { slug: string; initialDebate: Debate }) {
  return <EditorGate>{(api, logout, token) => <Inner slug={slug} initialDebate={initialDebate} api={api} logout={logout} token={token} />}</EditorGate>;
}

function labelKey(l: string): [number, string] {
  const m = /^(\d+):(.*)$/.exec(l);
  return m ? [Number(m[1]), m[2]] : [1, l];
}
function compareLabels(a: string, b: string): number {
  const [sa, la] = labelKey(a);
  const [sb, lb] = labelKey(b);
  return sa - sb || la.localeCompare(lb) || a.localeCompare(b);
}

type LeftTab = "ao-vivo" | "video" | "config";
const LEFT_TAB_KEY = "editor_left_tab";
type Toast = { msg: string; kind: "ok" | "err" } | null;
const HEARTBEAT_OK_S = 15;
/** O áudio do worker chega alguns segundos atrás da ponta ao vivo do player. */
const LIVE_EDGE_LAG_S = 3;

function Inner({ slug, initialDebate, api, logout, token }: { slug: string; initialDebate: Debate; api: EditorApi; logout: () => void; token: string }) {
  // O painel lê o feed sem cache (?fresh=1 + x-editor-token).
  const { debate, debateFull, speakerMaps, mapEntries, segments, claims, error, serverNow, apply, refresh } = useFeed(slug, initialDebate, {
    intervalMs: 2000,
    editorToken: token || undefined,
  });
  const player = useRef<PlayerHandle>(null);
  const [toast, setToast] = useState<Toast>(null);
  const [calibrating, setCalibrating] = useState(false);
  const [listTab, setListTab] = useState<"segmentos" | "checagens">("segmentos");
  const [now, setNow] = useState(() => Date.now());
  const [playerPos, setPlayerPos] = useState(0);
  // Segmento selecionado para os atalhos. null = acompanha o mais recente.
  const [selectedId, setSelectedId] = useState<number | null>(null);
  // Aba da coluna esquerda; lembrada neste navegador.
  const [leftTab, setLeftTab] = useState<LeftTab>("ao-vivo");
  useEffect(() => {
    try {
      const v = localStorage.getItem(LEFT_TAB_KEY);
      if (v === "ao-vivo" || v === "video" || v === "config") setLeftTab(v);
    } catch {}
  }, []);
  function pickLeftTab(t: LeftTab) {
    setLeftTab(t);
    try {
      localStorage.setItem(LEFT_TAB_KEY, t);
    } catch {}
  }
  // A altura da barra de operação (que quebra linha em telas estreitas) dita onde as colunas grudam.
  const editorRef = useRef<HTMLDivElement>(null);
  const opBarRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const bar = opBarRef.current;
    const root = editorRef.current;
    if (!bar || !root || typeof ResizeObserver === "undefined") return;
    const sync = () => root.style.setProperty("--op-h", `${bar.offsetHeight}px`);
    sync();
    const ro = new ResizeObserver(sync);
    ro.observe(bar);
    return () => ro.disconnect();
  }, []);

  const say = (msg: string, kind: "ok" | "err" = "ok") => {
    setToast({ msg, kind });
  };
  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 3500);
    return () => clearTimeout(t);
  }, [toast]);

  useEffect(() => {
    const t = setInterval(() => {
      setNow(Date.now());
      setPlayerPos(player.current?.getCurrentTime() ?? 0);
    }, 500);
    return () => clearInterval(t);
  }, []);

  /* ---------- mutações ---------- */
  async function patchDebate(body: Record<string, unknown>, okMsg: string) {
    const r = await api<{ debate: Debate }>(`/api/debates/${slug}`, { method: "PATCH", body });
    if (!r.ok) return say(r.data.error ?? "Erro ao salvar.", "err"), false;
    apply({ debate: r.data.debate });
    say(okMsg);
    refresh();
    return true;
  }

  async function mapSpeaker(label: string, person: string) {
    const r = await api<{ speaker: SpeakerMapEntry }>(`/api/debates/${slug}/speakers`, {
      method: "PUT",
      body: { label, person },
    });
    if (!r.ok) return say(r.data.error ?? "Erro ao mapear falante.", "err");
    apply({ speaker_map: [r.data.speaker] });
    say(`Rótulo ${label} → ${personName(person, debate.candidates)}`);
    refresh();
  }

  async function overrideSegment(seg: Segment, person: string | null) {
    const r = await api<{ segment: Segment }>(`/api/debates/${slug}/segments/${seg.id}`, {
      method: "PATCH",
      body: { speaker_override: person },
    });
    if (!r.ok) return say(r.data.error ?? "Erro ao alterar falante.", "err");
    apply({ segments: [r.data.segment] });
    say("Falante da fala atualizado.");
  }

  async function reanalyzeSegment(seg: Segment) {
    const r = await api<{ segment: Segment }>(`/api/debates/${slug}/segments/${seg.id}`, {
      method: "PATCH",
      body: { reanalyze: true },
    });
    if (!r.ok) return say(r.data.error ?? "Erro ao enviar para checagem.", "err");
    apply({ segments: [r.data.segment] });
    say("Fala enviada para checagem. O worker reanalisa em até ~30 s.");
  }

  async function patchClaim(c: Claim, body: Record<string, unknown>, okMsg: string) {
    const r = await api<{ claim: Claim }>(`/api/debates/${slug}/claims/${c.id}`, { method: "PATCH", body });
    if (!r.ok) return say(r.data.error ?? "Erro ao salvar checagem.", "err"), false;
    apply({ claims: [r.data.claim] });
    say(okMsg);
    return true;
  }

  /* ---------- atalhos de teclado ---------- */
  // Sem Shift: define o falante do segmento selecionado. Shift+tecla: mapeia o rótulo que está falando agora.
  /** Devolve true se a tecla foi tratada (o ouvinte então bloqueia o comportamento padrão de setas/Backspace). */
  const shortcutRef = useRef<(key: string, shift: boolean) => boolean>(() => false);
  shortcutRef.current = (key: string, shift: boolean) => {
    const sorted = [...segments].reverse(); // mais recente primeiro (igual à lista)
    const sel = sorted.find((s) => s.id === selectedId) ?? sorted[0] ?? null;
    if (key === "escape") {
      setCalibrating(false);
      setSelectedId(null);
      return false;
    }
    if (key === "arrowup" || key === "arrowdown") {
      if (listTab !== "segmentos") return false;
      if (!sel) return true;
      const i = sorted.indexOf(sel);
      const next = sorted[key === "arrowup" ? i - 1 : i + 1];
      if (!next) return true;
      // voltar ao primeiro da lista = voltar a seguir o mais recente
      setSelectedId(next === sorted[0] ? null : next.id);
      setTimeout(() => document.getElementById(`seg-${next.id}`)?.scrollIntoView({ block: "nearest" }), 50);
      return true;
    }
    if (key === "0" || key === "backspace") {
      if (shift) return false;
      if (listTab !== "segmentos") return false;
      if (!sel) return say("Nenhum segmento ainda.", "err"), key === "backspace";
      if (!sel.speaker_override) return say("Esta fala já está no automático.", "err"), key === "backspace";
      void overrideSegment(sel, null);
      return key === "backspace";
    }
    let person: string | null = null;
    if (key === "m") person = MEDIATOR;
    else if (key === "j") person = JOURNALIST;
    else if (key === "e") person = VOTER;
    else if (key === "o") person = OTHER;
    else if (key === "i") person = BREAK;
    else {
      const idx = Number(key) - 1;
      if (/^[1-9]$/.test(key) && debate.candidates[idx]) person = debate.candidates[idx].id;
    }
    if (!person) return false;
    if (shift) {
      // Intervalo só por fala: o rótulo do diarizador volta a ser usado por gente do debate depois do comercial.
      if (person === BREAK) return say("Intervalo vale só por fala: selecione a fala e use I (sem Shift).", "err"), false;
      const label = debate.live_speaker;
      if (!label) return say("Nenhum falante detectado agora.", "err"), false;
      void mapSpeaker(label, person);
      return false;
    }
    if (listTab !== "segmentos") return say("Abra a aba Segmentos para corrigir o falante de uma fala.", "err"), false;
    if (!sel) return say("Nenhum segmento ainda.", "err"), false;
    void overrideSegment(sel, person);
    return false;
  };
  useEffect(() => {
    const keyOf = (e: KeyboardEvent): string => {
      // e.key primeiro; com Shift o dígito vira "!" etc. em teclados US, aí vale o código físico do dígito.
      if (/^[0-9]$/.test(e.key)) return e.key;
      const m = /^(?:Digit|Numpad)(\d)$/.exec(e.code);
      if (m && !/^[a-z]/i.test(e.key) && !e.key.startsWith("Arrow")) return m[1]!;
      return e.key.toLowerCase();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.repeat || e.metaKey || e.ctrlKey || e.altKey) return;
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT" || t.isContentEditable)) return;
      const key = keyOf(e);
      const handled = shortcutRef.current(key, e.shiftKey);
      // setas rolam/ativam controles: não bloqueia o padrão quando o foco está em botão/link/etc.
      const interactive = !!t?.closest?.("button, a, input, select, textarea, [role='button']");
      if (handled && !(interactive && (key === "arrowup" || key === "arrowdown"))) e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  /* ---------- calibração ---------- */
  // Em live, o YouTube conta o tempo desde o início da transmissão e o worker conta desde que
  // começou a capturar. offset = ponta ao vivo no player − relógio de áudio do worker agora
  // (live_audio_ms e worker_heartbeat são gravados juntos, então extrapolamos pelo heartbeat).
  function liveEdgeOffset(): number | null {
    const p = player.current;
    const dur = p?.getDuration();
    if (!p || !dur || !p.isLive() || !debate.worker_heartbeat) return null;
    const serverTime = serverNow ? serverNow.server + (Date.now() - serverNow.local) : Date.now();
    const sinceBeat = Math.max(0, (serverTime - Date.parse(debate.worker_heartbeat)) / 1000);
    if (sinceBeat > HEARTBEAT_OK_S) return null;
    const audioNow = debate.live_audio_ms / 1000 + sinceBeat;
    if (audioNow <= 0) return null;
    return Math.round((dur - audioNow - LIVE_EDGE_LAG_S) * 10) / 10;
  }
  async function calibrateLiveEdge() {
    const offset = liveEdgeOffset();
    if (offset == null) return say("Dê play no vídeo ao vivo (com o worker rodando) e tente de novo.", "err");
    await patchDebate({ offset_s: offset }, `Offset pela ponta ao vivo: ${offset.toLocaleString("pt-BR")} s`);
  }
  // Calibra sozinho uma vez, assim que o player ao vivo e o worker estiverem prontos.
  const autoCalibrated = useRef(false);
  useEffect(() => {
    if (autoCalibrated.current || debate.offset_s !== 0) return;
    const offset = liveEdgeOffset();
    if (offset == null || offset <= 0) return;
    autoCalibrated.current = true;
    void patchDebate({ offset_s: offset }, `Offset calibrado automaticamente pela ponta ao vivo: ${offset.toLocaleString("pt-BR")} s`);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [now]);

  async function calibrateWith(startMs: number) {
    const pos = player.current?.getCurrentTime();
    setCalibrating(false);
    if (pos == null) return say("Player ainda não está pronto.", "err");
    const offset = Math.round((pos - startMs / 1000) * 10) / 10;
    await patchDebate({ offset_s: offset }, `Offset calibrado: ${offset.toLocaleString("pt-BR")} s`);
  }

  /* ---------- derivados ---------- */
  const heartbeatAge = useMemo(() => {
    if (!debate.worker_heartbeat) return null;
    const serverTime = serverNow ? serverNow.server + (now - serverNow.local) : now;
    return Math.max(0, (serverTime - Date.parse(debate.worker_heartbeat)) / 1000);
  }, [debate.worker_heartbeat, serverNow, now]);
  const workerOk = heartbeatAge != null && heartbeatAge < HEARTBEAT_OK_S;

  const labels = useMemo(() => {
    const s = new Set<string>();
    mapEntries.forEach((e) => s.add(e.label));
    segments.forEach((x) => x.speaker_label && s.add(x.speaker_label));
    if (debate.live_speaker) s.add(debate.live_speaker);
    // Rótulos de reconexão têm prefixo de sessão ("A", "B", "2:A", "2:B", "10:A"):
    // ordena por sessão (sem prefixo = 1) e depois pela letra, não lexicograficamente.
    return [...s].sort(compareLabels);
  }, [mapEntries, segments, debate.live_speaker]);

  const liveWho = debate.live_speaker ? speakerMaps.map.get(debate.live_speaker) ?? null : null;
  const recentSegments = useMemo(() => [...segments].reverse(), [segments]);
  const segsWithClaims = useMemo(() => new Set(claims.map((c) => c.segment_id)), [claims]);
  const recentClaims = useMemo(() => [...claims].sort((a, b) => b.start_ms - a.start_ms || b.id - a.id), [claims]);

  const canStart = debate.status === "idle" || debate.status === "ended";
  const canStop = debate.status === "live";

  const leftPanels: { id: LeftTab; label: string }[] = [
    { id: "ao-vivo", label: "Ao vivo" },
    { id: "video", label: "Vídeo" },
    { id: "config", label: "Configurações" },
  ];

  return (
    <EditorShell
      user={ADMIN_USER}
      onLogout={logout}
      title={debate.title}
      crumbs={[{ label: "Debates", href: "/editor" }]}
      meta={<StatusBadge status={debate.status} />}
      actions={
        <Link href={`/d/${slug}`} className="btn small" target="_blank" rel="noopener">
          Página pública ↗
        </Link>
      }
    >
      <div className="editor" ref={editorRef}>
        <div aria-live="polite" className="toast-region">
          {toast && <div className={`toast ${toast.kind}`}>{toast.msg}</div>}
        </div>
        {error && <p className="conn-error">{error}</p>}

        {/* Operação: fica visível ao rolar */}
        <div className="op-bar" ref={opBarRef} role="region" aria-label="Operação">
          <span className={`hb ${workerOk ? "ok" : "bad"}`}>
            <span className="hb-dot" aria-hidden="true" />
            {heartbeatAge == null
              ? "Worker nunca respondeu"
              : workerOk
                ? `Worker ativo (há ${Math.round(heartbeatAge)} s)`
                : `Worker sem sinal há ${formatAge(heartbeatAge)}`}
          </span>
          <span className="op-audio">
            Áudio {fmtTime(debate.live_audio_ms / 1000)} · vídeo {fmtTime(videoSeconds(debate.live_audio_ms, debate))}
          </span>
          {debate.status === "stopping" && <span className="op-note">Aguardando o worker encerrar…</span>}
          <span className="op-live" aria-live="polite">
            <span className="op-live-k">Falando</span>
            {debate.live_speaker ? (
              <>
                <span className="label-chip">{debate.live_speaker}</span>
                <span aria-hidden="true">→</span>
                <PersonTag name={personName(liveWho, debate.candidates) ?? "não mapeado"} color={personColor(liveWho, debate.candidates)} />
              </>
            ) : (
              <span className="muted">ninguém detectado</span>
            )}
          </span>
          <span className="op-actions">
            <button
              className="btn primary"
              disabled={!canStart}
              onClick={() => patchDebate({ status: "live" }, "Debate iniciado. O worker assume em instantes.")}
            >
              Iniciar
            </button>
            <button
              className="btn danger"
              disabled={!canStop}
              onClick={() => {
                if (confirm("Parar a captura e encerrar este debate?")) void patchDebate({ status: "stopping" }, "Encerrando…");
              }}
            >
              Parar
            </button>
          </span>
        </div>

        <div className="editor-grid">
          <div className="editor-col editor-left">
            {/* Os três painéis ficam sempre montados (só `hidden`): o player e o formulário não podem perder estado ao trocar de aba. */}
            <div className="tabbar left-tabs" role="tablist" aria-label="Controles do debate">
              {leftPanels.map((t) => (
                <button
                  key={t.id}
                  id={`lt-${t.id}`}
                  role="tab"
                  aria-selected={leftTab === t.id}
                  aria-controls={`lp-${t.id}`}
                  className="tab"
                  onClick={() => pickLeftTab(t.id)}
                >
                  {t.label}
                  {t.id === "video" && calibrating && (
                    <span className="tab-dot" role="img" aria-label="calibração em andamento" />
                  )}
                </button>
              ))}
            </div>

            <div id="lp-ao-vivo" role="tabpanel" aria-labelledby="lt-ao-vivo" className="left-panel" hidden={leftTab !== "ao-vivo"}>
              {/* Pergunta atual (v2) */}
              <QuestionBox slug={slug} api={api} now={now} serverNow={serverNow} onSay={say} />

              {/* Falantes */}
              <section className="box">
                <h2 className="h3">Falando agora</h2>
                <div className="btn-row wrap">
                  {debate.candidates.map((c, i) => (
                    <button key={c.id} className="btn" disabled={!debate.live_speaker} onClick={() => shortcutRef.current(String(i + 1), true)}>
                      <kbd>⇧{i + 1}</kbd> {c.name}
                    </button>
                  ))}
                  <button className="btn" disabled={!debate.live_speaker} onClick={() => shortcutRef.current("m", true)}>
                    <kbd>⇧M</kbd> Mediador
                  </button>
                  <button className="btn" disabled={!debate.live_speaker} onClick={() => shortcutRef.current("j", true)}>
                    <kbd>⇧J</kbd> Jornalista
                  </button>
                  <button className="btn" disabled={!debate.live_speaker} onClick={() => shortcutRef.current("e", true)}>
                    <kbd>⇧E</kbd> Eleitor
                  </button>
                  <button className="btn" disabled={!debate.live_speaker} onClick={() => shortcutRef.current("o", true)}>
                    <kbd>⇧O</kbd> Outro
                  </button>
                </div>
                <p className="hint">Estes botões (e Shift + tecla) mapeiam o rótulo inteiro que está falando agora. Para corrigir uma fala só, use as teclas sem Shift na lista de segmentos.</p>

                <h3 className="h4">Rótulos → pessoa</h3>
                {labels.length === 0 ? (
                  <p className="muted">Nenhum rótulo ainda.</p>
                ) : (
                  <table className="map-table">
                    <tbody>
                      {labels.map((l) => {
                        const entry = mapEntries.find((e) => e.label === l);
                        return (
                          <tr key={l}>
                            <th scope="row">{l}</th>
                            <td>
                              <PersonSelect
                                label={`Pessoa do rótulo ${l}`}
                                value={entry?.person ?? ""}
                                candidates={debate.candidates}
                                emptyLabel="Não mapeado"
                                onChange={(p) => p && mapSpeaker(l, p)}
                              />
                            </td>
                            <td className="muted small">{entry ? (entry.source === "editor" ? "editor" : "IA") : ""}</td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                )}
              </section>
            </div>

            {/* O player não pode sair do layout (display:none faz o YouTube parar e quebra a calibração pela ponta ao vivo): fora da aba, vai para fora da tela. */}
            <div
              id="lp-video"
              role="tabpanel"
              aria-labelledby="lt-video"
              className={`left-panel ${leftTab === "video" ? "" : "is-offstage"}`}
              inert={leftTab !== "video"}
              aria-hidden={leftTab !== "video" || undefined}
            >
              {/* Player e offset */}
              <section className="box">
                <h2 className="h3">Calibração do vídeo</h2>
                <VideoPlayer debate={debate} ref={player} />
                <p className="hint">
                  Posição do player: <strong>{fmtTime(playerPos)}</strong> · offset atual: <strong>{debate.offset_s.toLocaleString("pt-BR")} s</strong>
                </p>
                <div className="btn-row wrap">
                  {[-5, -1, 1, 5].map((d) => (
                    <button key={d} className="btn small" onClick={() => patchDebate({ offset_s: debate.offset_s + d }, `Offset ${d > 0 ? "+" : "−"}${Math.abs(d)} s`)}>
                      {d > 0 ? `+${d}` : `−${Math.abs(d)}`} s
                    </button>
                  ))}
                  <OffsetInput value={debate.offset_s} onApply={(v) => patchDebate({ offset_s: v }, "Offset atualizado.")} />
                </div>
                <div className="btn-row">
                  <button className={`btn ${calibrating ? "primary" : ""}`} onClick={() => setCalibrating((v) => !v)} aria-pressed={calibrating}>
                    {calibrating ? "Cancelar calibração" : "Calibrar aqui"}
                  </button>
                  <button className="btn" onClick={() => void calibrateLiveEdge()} title="Live: alinha os tempos com a ponta ao vivo do player">
                    Calibrar pela ponta ao vivo
                  </button>
                </div>
                <p className="hint">
                  {calibrating
                    ? "Pause o vídeo no momento exato da frase que você está ouvindo e clique nessa frase na lista de segmentos."
                    : "Live: dê play no vídeo; o offset é calibrado sozinho pela ponta ao vivo (ou use o botão). Ajuste fino: pause numa frase conhecida, ative “Calibrar aqui” e clique na mesma frase na lista."}
                </p>
              </section>
            </div>

            <div id="lp-config" role="tabpanel" aria-labelledby="lt-config" className="left-panel" hidden={leftTab !== "config"}>
              {debateFull ? (
                <SettingsForm debate={debate} onSave={(b, msg) => patchDebate(b, msg ?? "Configurações salvas.")} />
              ) : (
                <section className="box">
                  <h2 className="h3">Configurações</h2>
                  <p className="muted">Carregando…</p>
                </section>
              )}
            </div>
          </div>

          <div className="editor-col wide">
            <div className="tabbar" role="tablist">
              <button role="tab" aria-selected={listTab === "segmentos"} className="tab" onClick={() => setListTab("segmentos")}>
                Segmentos <span className="tab-count">{segments.length}</span>
              </button>
              <button role="tab" aria-selected={listTab === "checagens"} className="tab" onClick={() => setListTab("checagens")}>
                Checagens <span className="tab-count">{claims.length}</span>
              </button>
            </div>

            {listTab === "segmentos" ? (
              <SegmentList
                segments={recentSegments}
                debate={debate}
                speakerMaps={speakerMaps}
                selectedId={selectedId ?? recentSegments[0]?.id ?? null}
                following={selectedId === null}
                onSelect={setSelectedId}
                calibrating={calibrating}
                onCalibrate={calibrateWith}
                onOverride={overrideSegment}
                canReanalyze={debate.status === "live"}
                segsWithClaims={segsWithClaims}
                onReanalyze={reanalyzeSegment}
              />
            ) : (
              <ClaimEditList claims={recentClaims} segments={segments} debate={debate} speakerMaps={speakerMaps} onPatch={patchClaim} />
            )}
          </div>
        </div>
      </div>
    </EditorShell>
  );
}

function formatAge(s: number): string {
  if (s < 90) return `${Math.round(s)} s`;
  if (s < 5400) return `${Math.round(s / 60)} min`;
  return `${Math.round(s / 3600)} h`;
}

/* ---------------- peças ---------------- */

const MAX_QUESTION = 1000;
const MAX_FORMAT_HINT = 2000;

/**
 * "Pergunta atual" da v2: o editor digita a pergunta em vigor (vale para os turnos que terminam daí em diante,
 * até a próxima marca) ou volta ao automático. Mostra a marca vigente e há quanto tempo foi feita.
 * Não reavalia turnos já fechados.
 */
function QuestionBox({
  slug,
  api,
  now,
  serverNow,
  onSay,
}: {
  slug: string;
  api: EditorApi;
  now: number;
  serverNow: { server: number; local: number } | null;
  onSay: (msg: string, kind?: "ok" | "err") => void;
}) {
  const [mark, setMark] = useState<QuestionMark | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  // Diferença entre o relógio do servidor e o local na última resposta, para "há quanto tempo" não depender do relógio do editor.
  const skew = useRef(0);
  const path = `/api/debates/${slug}/question`;

  useEffect(() => {
    let alive = true;
    void api<{ mark: QuestionMark | null; server_now: string }>(path).then((r) => {
      if (!alive || !r.ok) return;
      skew.current = Date.parse(r.data.server_now) - Date.now();
      setMark(r.data.mark);
      setLoaded(true);
    });
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [slug]);

  async function send(question: string | null) {
    setBusy(true);
    const r = await api<{ mark: QuestionMark; server_now: string }>(path, { method: "POST", body: { question } });
    setBusy(false);
    if (!r.ok) return onSay(r.data.error ?? "Erro ao marcar a pergunta.", "err");
    skew.current = Date.parse(r.data.server_now) - Date.now();
    setMark(r.data.mark);
    setLoaded(true);
    if (question !== null) setText("");
    onSay(question === null ? "Pergunta atual: de volta ao automático." : "Pergunta atual marcada.");
  }

  // só o server_now desta rota (no-store): o Date do feed pode vir de resposta em cache
  const clock = skew.current;
  const age = mark ? Math.max(0, (now + clock - Date.parse(mark.created_at)) / 1000) : null;
  const canSend = text.trim() !== "" && !busy;

  return (
    <section className="box">
      <h2 className="h3">Pergunta atual</h2>
      <p className="q-current" aria-live="polite">
        {!loaded ? (
          <span className="muted">Carregando…</span>
        ) : mark?.question ? (
          <>
            <q>{mark.question}</q> <span className="muted">· marcada há {formatAge(age ?? 0)}</span>
          </>
        ) : (
          <span className="muted">Automático (o modelo identifica a pergunta){mark && age != null ? ` · desde há ${formatAge(age)}` : ""}</span>
        )}
      </p>
      <label className="field">
        <span>Nova pergunta em vigor</span>
        <textarea
          value={text}
          maxLength={MAX_QUESTION}
          rows={2}
          placeholder="Ex.: O que o senhor pretende fazer para reduzir a fila do SUS?"
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && canSend) {
              e.preventDefault();
              void send(text.trim());
            }
          }}
        />
      </label>
      <div className="btn-row wrap">
        <button className="btn primary" disabled={!canSend} onClick={() => void send(text.trim())}>
          Marcar
        </button>
        <button className="btn" disabled={busy || !mark || mark.question === null} onClick={() => void send(null)}>
          Voltar ao automático
        </button>
      </div>
      <p className="hint">
        A marca vale para o turno que está em andamento e os seguintes, até a próxima marca: marque depois que o candidato começar a responder.
        Turnos já avaliados não mudam. Ctrl/⌘ + Enter marca.
      </p>
    </section>
  );
}

function PersonSelect({
  value,
  candidates,
  onChange,
  label,
  emptyLabel,
  allowBreak = false,
}: {
  value: string;
  candidates: Candidate[];
  onChange: (v: string | null) => void;
  label: string;
  emptyLabel: string;
  /** "Intervalo" só por fala (não para o rótulo inteiro do diarizador). */
  allowBreak?: boolean;
}) {
  return (
    <select className="select" aria-label={label} value={value} onChange={(e) => onChange(e.target.value || null)}>
      <option value="">{emptyLabel}</option>
      {candidates.map((c) => (
        <option key={c.id} value={c.id}>
          {c.name}
        </option>
      ))}
      <option value={MEDIATOR}>Mediador</option>
      <option value={JOURNALIST}>Jornalista</option>
      <option value={VOTER}>Eleitor</option>
      <option value={OTHER}>Outro</option>
      {(allowBreak || value === BREAK) && <option value={BREAK}>Intervalo (comercial/vinheta)</option>}
    </select>
  );
}

function OffsetInput({ value, onApply }: { value: number; onApply: (v: number) => void }) {
  const [text, setText] = useState("");
  return (
    <form
      className="inline-form"
      onSubmit={(e) => {
        e.preventDefault();
        const n = Number(text.replace(",", "."));
        if (Number.isFinite(n)) {
          onApply(n);
          setText("");
        }
      }}
    >
      <input
        className="input small-input"
        aria-label="Definir offset em segundos"
        inputMode="decimal"
        placeholder={String(value)}
        value={text}
        onChange={(e) => setText(e.target.value)}
      />
      <button className="btn small" disabled={!text.trim()}>
        Aplicar
      </button>
    </form>
  );
}

/** ISO → valor de <input type="datetime-local"> no fuso do navegador. */
function toLocalInput(iso: string | null): string {
  if (!iso) return "";
  const d = new Date(iso);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/**
 * Valor de um campo do formulário que acompanha o debate do servidor: se outra aba (ou o worker) o mudou e o
 * usuário não mexeu nele, atualiza; se ele está no meio de uma edição, a digitação fica.
 */
function useSynced<T extends string = string>(server: T): [T, (v: T) => void] {
  const [value, setValue] = useState<T>(server);
  const last = useRef(server);
  useEffect(() => {
    if (server === last.current) return;
    setValue((cur) => (cur === last.current ? server : cur));
    last.current = server;
  }, [server]);
  return [value, setValue];
}

function SettingsForm({ debate, onSave }: { debate: Debate; onSave: (b: Record<string, unknown>, okMsg?: string) => Promise<boolean> }) {
  const [title, setTitle] = useSynced(debate.title);
  const [yt, setYt] = useSynced(debate.youtube_id ?? "");
  const [globo, setGlobo] = useSynced(debate.globo_id ?? "");
  const [mode, setMode] = useSynced<PlayerMode>(debate.player_mode ?? "auto");
  const [watch, setWatch] = useSynced(debate.watch_url ?? "");
  const [src, setSrc] = useSynced(debate.source_url ?? "");
  const [start, setStart] = useSynced(String(debate.source_start_s));
  const [startsAt, setStartsAt] = useSynced(toLocalInput(debate.starts_at));
  const [hint, setHint] = useSynced(debate.format_hint ?? "");
  const [busy, setBusy] = useState(false);
  // Caixas da v2: salvam na hora, só o campo mexido (nunca reenviam o estado antigo de outro campo).
  const [toggling, setToggling] = useState<string | null>(null);
  const v2Live = debate.v2_live === true;
  const v2Pub = debate.v2_published === true;

  async function toggle(field: "v2_live" | "v2_published", value: boolean) {
    if (field === "v2_published") {
      const ask = value
        ? "Publicar a v2? A versão revisada passa a aparecer no site para todos."
        : "Despublicar a v2? A versão revisada some do site para todos (a prévia do editor continua).";
      if (!confirm(ask)) return;
    }
    setToggling(field);
    const msg = field === "v2_live" ? (value ? "v2 ao vivo ligada." : "v2 ao vivo desligada.") : value ? "v2 publicada." : "v2 despublicada.";
    await onSave({ [field]: value }, msg);
    setToggling(null);
  }

  return (
    <section className="box">
      <h2 className="h3">Configurações</h2>
      <form
        className="form"
        onSubmit={async (e) => {
          e.preventDefault();
          // Só o que mudou em relação ao debate atual: salvar não atropela o que outra aba ou o servidor alterou.
          const body: Record<string, unknown> = {};
          if (title !== debate.title) body.title = title;
          if (yt !== (debate.youtube_id ?? "")) body.youtube_id = yt;
          if (globo !== (debate.globo_id ?? "")) body.globo_id = globo;
          if (mode !== (debate.player_mode ?? "auto")) body.player_mode = mode;
          if (watch !== (debate.watch_url ?? "")) body.watch_url = watch;
          if (src !== (debate.source_url ?? "")) body.source_url = src;
          if ((Number(start) || 0) !== debate.source_start_s) body.source_start_s = Number(start) || 0;
          if (startsAt !== toLocalInput(debate.starts_at)) body.starts_at = startsAt ? new Date(startsAt).toISOString() : null;
          if (hint !== (debate.format_hint ?? "")) body.format_hint = hint;
          if (Object.keys(body).length === 0) return;
          setBusy(true);
          await onSave(body);
          setBusy(false);
        }}
      >
        <label className="field">
          <span>Título</span>
          <input value={title} onChange={(e) => setTitle(e.target.value)} required />
        </label>
        <label className="field">
          <span>Vídeo do YouTube (ID ou URL)</span>
          <input value={yt} onChange={(e) => setYt(e.target.value)} />
        </label>
        <label className="field">
          <span>Vídeo da Globo (ID ou URL)</span>
          <input value={globo} onChange={(e) => setGlobo(e.target.value)} placeholder="11072254 ou https://globoplay.globo.com/v/11072254/" />
        </label>
        <label className="field">
          <span>Player</span>
          <select value={mode} onChange={(e) => setMode(e.target.value as PlayerMode)}>
            <option value="auto">Automático: Globo → YouTube → segunda tela</option>
            <option value="globo">Globo</option>
            <option value="youtube">YouTube</option>
            <option value="none">Segunda tela (sem vídeo)</option>
          </select>
        </label>
        <label className="field">
          <span>Link para assistir (segunda tela)</span>
          <input value={watch} onChange={(e) => setWatch(e.target.value)} placeholder="https://g1.globo.com/…" />
        </label>
        <label className="field">
          <span>Fonte do áudio (URL ou arquivo)</span>
          <input value={src} onChange={(e) => setSrc(e.target.value)} />
        </label>
        <label className="field narrow-field">
          <span>Início da captura (s)</span>
          <input type="number" min={0} step={1} value={start} onChange={(e) => setStart(e.target.value)} />
        </label>
        <label className="field narrow-field">
          <span>Início previsto (contagem regressiva)</span>
          <input type="datetime-local" value={startsAt} onChange={(e) => setStartsAt(e.target.value)} />
        </label>
        <label className="field">
          <span>Formato do debate (dica para a análise v2)</span>
          <textarea
            value={hint}
            maxLength={MAX_FORMAT_HINT}
            rows={4}
            placeholder="Ex.: Bloco 1: perguntas de jornalistas. Bloco 2: confronto direto entre candidatos, com direito de resposta. Considerações finais de 1 min."
            onChange={(e) => setHint(e.target.value)}
          />
          <small>
            Blocos, regras, quem pergunta. Vai no começo da análise de cada turno. {hint.length}/{MAX_FORMAT_HINT}
          </small>
        </label>
        <button className="btn" disabled={busy}>
          {busy ? "Salvando…" : "Salvar configurações"}
        </button>
      </form>
      <div className="form check-group">
        <label className="check">
          <input type="checkbox" checked={v2Live} disabled={toggling !== null} onChange={(e) => void toggle("v2_live", e.target.checked)} />
          <span>
            Análise v2 ao vivo
            <small>Debates novos já nascem com a v2 calculada: o worker avalia os turnos e revisa as checagens durante a transmissão. Desligue só em caso de problema. Salva na hora.</small>
          </span>
        </label>
        <label className="check">
          <input type="checkbox" checked={v2Pub} disabled={toggling !== null} onChange={(e) => void toggle("v2_published", e.target.checked)} />
          <span>
            v2 publicada no site
            <small>Debates novos já nascem com a v2 publicada para todos. Desmarcada, só o editor vê, pela prévia (?v=2); desmarque só em caso de problema. Salva na hora, com confirmação.</small>
          </span>
        </label>
      </div>
    </section>
  );
}

/** Selo de origem do falante exibido de um segmento. */
function speakerBadge(seg: Segment, speakerMaps: SpeakerMaps): { text: string; title: string } | null {
  const label = seg.speaker_label;
  switch (resolveSpeakerSource(seg, speakerMaps).source) {
    case "override":
      return { text: "editor", title: "Definido pelo editor para esta fala." };
    case "label-editor":
      return { text: "editor", title: `Rótulo ${label} mapeado pelo editor.` };
    case "break":
    case "ai":
      return { text: "IA", title: seg.speaker_ai_reason ? `IA: ${seg.speaker_ai_reason}` : "Atribuído pela IA a esta fala." };
    case "label-ai":
      return { text: `rótulo ${label}`, title: `Sem atribuição por fala; usa o mapa do rótulo ${label}.` };
    default:
      return null;
  }
}

function SegmentList({
  segments,
  debate,
  speakerMaps,
  selectedId,
  following,
  onSelect,
  calibrating,
  onCalibrate,
  onOverride,
  canReanalyze,
  segsWithClaims,
  onReanalyze,
}: {
  segments: Segment[];
  debate: Debate;
  speakerMaps: SpeakerMaps;
  selectedId: number | null;
  /** true = a seleção acompanha o segmento mais recente */
  following: boolean;
  onSelect: (id: number | null) => void;
  calibrating: boolean;
  onCalibrate: (startMs: number) => void;
  onOverride: (seg: Segment, person: string | null) => void;
  /** debate ao vivo: o worker está rodando e a varredura pega a fala de volta */
  canReanalyze: boolean;
  segsWithClaims: Set<number>;
  onReanalyze: (seg: Segment) => void;
}) {
  const [limit, setLimit] = useState(40);
  if (segments.length === 0) return <p className="empty">Nenhum segmento ainda.</p>;
  const selIdx = segments.findIndex((s) => s.id === selectedId);
  const shown = Math.max(limit, selIdx + 1);
  return (
    <>
      <p className="sel-hint">
        Fala selecionada{following ? " (acompanha a mais recente)" : ""} · <kbd>↑</kbd>/<kbd>↓</kbd> muda · <kbd>Esc</kbd> segue a mais recente
      </p>
      <details className="kbd-help">
        <summary>Atalhos</summary>
        <dl>
          <dt>
            <kbd>1</kbd>–<kbd>{Math.max(1, debate.candidates.length)}</kbd>
          </dt>
          <dd>Candidato correspondente na fala selecionada</dd>
          <dt>
            <kbd>M</kbd> <kbd>J</kbd> <kbd>E</kbd> <kbd>O</kbd>
          </dt>
          <dd>Mediador, jornalista, eleitor, outro</dd>
          <dt>
            <kbd>I</kbd>
          </dt>
          <dd>Intervalo (some do site)</dd>
          <dt>
            <kbd>0</kbd> / <kbd>⌫</kbd>
          </dt>
          <dd>Volta ao automático</dd>
          <dt>
            <kbd>↑</kbd> / <kbd>↓</kbd>
          </dt>
          <dd>Muda a fala selecionada</dd>
          <dt>
            <kbd>Esc</kbd>
          </dt>
          <dd>Segue a mais recente</dd>
          <dt>
            <kbd>⇧</kbd> + tecla
          </dt>
          <dd>Mapeia o rótulo inteiro que está falando (não a fala só)</dd>
        </dl>
      </details>
      <ol className={`cards ${calibrating ? "calibrating" : ""}`}>
        {segments.slice(0, shown).map((seg) => {
          const who = resolveSpeaker(seg, speakerMaps);
          const src = speakerBadge(seg, speakerMaps);
          const selected = seg.id === selectedId;
          return (
            <li
              key={seg.id}
              id={`seg-${seg.id}`}
              className={`card ${selected ? "is-selected" : ""}`}
              aria-current={selected ? "true" : undefined}
              onClick={(e) => {
                const t = e.target as HTMLElement;
                if (t.closest("button, select, a")) return;
                onSelect(seg.id === segments[0]?.id ? null : seg.id);
              }}
              style={{ ["--cand" as string]: personColor(who, debate.candidates) ?? "var(--line-strong)" }}
            >
              <div className="card-head">
                <span className="row-gap">
                  <span className="time-static">{fmtTime(videoSeconds(seg.start_ms, debate))}</span>
                  <PersonTag
                    name={personName(who, debate.candidates) ?? (seg.speaker_label ? `Rótulo ${seg.speaker_label}` : null)}
                    color={personColor(who, debate.candidates)}
                  />
                  {src && (
                    <span className="tag" title={src.title}>
                      {src.text}
                    </span>
                  )}
                  <span className="tag">{seg.analysis_status}</span>
                  {canReanalyze && seg.analysis_status !== "pending" && !segsWithClaims.has(seg.id) && (
                    <button
                      type="button"
                      className="btn small"
                      title="Extrair de novo as afirmações desta fala e mandar para checagem"
                      onClick={() => onReanalyze(seg)}
                    >
                      Enviar para checagem
                    </button>
                  )}
                </span>
                <PersonSelect
                  label={`Falante do segmento ${seg.id}`}
                  value={seg.speaker_override ?? ""}
                  candidates={debate.candidates}
                  emptyLabel="Automático (IA/rótulo)"
                  allowBreak
                  onChange={(p) => onOverride(seg, p)}
                />
              </div>
              <p className="utter-text">
                {seg.sentences.length > 0
                  ? seg.sentences.map((s) => (
                      <span key={s.i}>
                        <button
                          type="button"
                          className={`sent ${calibrating ? "armed" : ""}`}
                          disabled={!calibrating}
                          onClick={() => onCalibrate(s.start_ms)}
                          title={calibrating ? "Calibrar o offset com esta frase" : undefined}
                        >
                          {s.text}
                        </button>{" "}
                      </span>
                    ))
                  : seg.text}
              </p>
            </li>
          );
        })}
      </ol>
      {segments.length > shown && (
        <button className="btn" onClick={() => setLimit(shown + 40)}>
          Mostrar mais ({segments.length - shown})
        </button>
      )}
    </>
  );
}

function ClaimEditList({
  claims,
  segments,
  debate,
  speakerMaps,
  onPatch,
}: {
  claims: Claim[];
  segments: Segment[];
  debate: Debate;
  speakerMaps: SpeakerMaps;
  onPatch: (c: Claim, body: Record<string, unknown>, okMsg: string) => Promise<boolean>;
}) {
  const segById = useMemo(() => new Map(segments.map((s) => [s.id, s])), [segments]);
  if (claims.length === 0) return <p className="empty">Nenhuma checagem ainda.</p>;
  return (
    <ol className="cards">
      {claims.map((c) => (
        <ClaimEditCard key={c.id} claim={c} debate={debate} seg={segById.get(c.segment_id)} speakerMaps={speakerMaps} onPatch={onPatch} />
      ))}
    </ol>
  );
}

function ClaimEditCard({
  claim: c,
  debate,
  seg,
  speakerMaps,
  onPatch,
}: {
  claim: Claim;
  debate: Debate;
  seg: Segment | undefined;
  speakerMaps: SpeakerMaps;
  onPatch: (c: Claim, body: Record<string, unknown>, okMsg: string) => Promise<boolean>;
}) {
  const [editing, setEditing] = useState(false);
  const [verdict, setVerdict] = useState<Verdict | "">(c.verdict ?? "");
  const [explanation, setExplanation] = useState(c.explanation ?? "");
  const who = seg ? resolveSpeaker(seg, speakerMaps) : null;
  const hidden = c.status === "hidden";

  return (
    <li className={`card ${hidden ? "is-hidden" : ""}`} style={{ ["--cand" as string]: personColor(who, debate.candidates) ?? "var(--line-strong)" }}>
      <div className="card-head">
        <span className="row-gap">
          <span className="time-static">{fmtTime(videoSeconds(c.start_ms, debate))}</span>
          <PersonTag name={personName(who, debate.candidates)} color={personColor(who, debate.candidates)} />
          <span className="tag">{hidden ? "oculta" : c.status}</span>
          {c.duplicate_of != null && <span className="tag">duplicada de #{c.duplicate_of}</span>}
          {c.edited_by_editor && <span className="tag">editada</span>}
        </span>
        <span className="row-gap">
          <button
            className="btn small"
            onClick={() => (hidden ? onPatch(c, { status: "done" }, "Checagem visível.") : onPatch(c, { status: "hidden" }, "Checagem ocultada."))}
            disabled={hidden && !c.verdict}
          >
            {hidden ? "Mostrar" : "Ocultar"}
          </button>
          <button className="btn small" onClick={() => setEditing((v) => !v)} aria-expanded={editing}>
            {editing ? "Fechar" : "Editar"}
          </button>
        </span>
      </div>
      <blockquote className="quote">“{c.quote}”</blockquote>
      <p className="claim">
        <span className="label">Afirmação</span> {c.claim}
      </p>
      {c.verdict && (
        <div className="result">
          <VerdictBadge verdict={c.verdict} />
          {c.explanation && <p className="explanation">{c.explanation}</p>}
          {c.confidence != null && <p className="hint">Confiança do modelo: {Math.round(c.confidence * 100)}%</p>}
        </div>
      )}
      {editing && (
        <form
          className="form edit-form"
          onSubmit={async (e) => {
            e.preventDefault();
            if (!verdict) return;
            const ok = await onPatch(
              c,
              { verdict, explanation, status: hidden ? "hidden" : "done" },
              "Checagem atualizada.",
            );
            if (ok) setEditing(false);
          }}
        >
          <label className="field">
            <span>Veredito</span>
            <select className="select" value={verdict} onChange={(e) => setVerdict(e.target.value as Verdict)} required>
              <option value="" disabled>
                Escolha…
              </option>
              {VERDICT_ORDER.map((v) => (
                <option key={v} value={v}>
                  {VERDICT_LABEL[v]}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            <span>Explicação</span>
            <textarea className="input" rows={4} value={explanation} onChange={(e) => setExplanation(e.target.value)} />
          </label>
          <div className="btn-row">
            <button className="btn primary" disabled={!verdict}>
              Salvar
            </button>
            <button type="button" className="btn" onClick={() => setEditing(false)}>
              Cancelar
            </button>
          </div>
        </form>
      )}
    </li>
  );
}
