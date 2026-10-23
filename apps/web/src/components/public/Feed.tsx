"use client";

import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type MutableRefObject } from "react";
import { JOURNALIST, MEDIATOR, OTHER, VOTER, videoSeconds, type Candidate, type Claim, type Segment, type Turn as TurnV2 } from "@debate/shared";
import { fmtTime } from "@/lib/format";
import { isEvaluated } from "@/lib/score";
import { splitByQuotes, type ClaimItem, type Turn } from "@/lib/live";
import { Assessment, ClaimCard, TurnAssessment, isWorking } from "./Cards";
import { IconArrowUp, TimeChip, candVars, shortName } from "./ui";

export type FeedView = "all" | "claims";

/** Pedido para mostrar uma checagem (n muda a cada pedido, mesmo para o mesmo id). */
export interface RevealRequest {
  id: number;
  n: number;
  /** rolagem instantânea (link direto ao abrir a página: nada de animação competindo com a carga) */
  instant?: boolean;
}

const PAGE = 40;
const READING_PX = 120;
const FRESH_MS = 9000;
// Chrome/Firefox mantêm a posição de leitura sozinhos (scroll anchoring); o Safari não.
const hasNativeAnchoring = () => typeof CSS !== "undefined" && typeof CSS.supports === "function" && CSS.supports("overflow-anchor", "auto");

type Arrival = MutableRefObject<Map<string, number>>;
const isFresh = (arrival: Arrival, key: string) => {
  const t = arrival.current.get(key);
  return !!t && Date.now() - t < FRESH_MS;
};

/* ---------------------------------- parágrafo ---------------------------------- */

const Para = memo(function Para({
  seg,
  claims,
  cand,
  first,
  v2,
  turnQ,
  offset,
  arrival,
  claimIds,
  onSeekMs,
  onJump,
}: {
  seg: Segment;
  claims: Claim[];
  cand: Candidate | null;
  first: boolean;
  /** v2: a avaliação vem do turno (no último trecho dele), não da fala */
  v2: boolean;
  turnQ: TurnV2 | null;
  offset: number;
  arrival: Arrival;
  claimIds: ReadonlySet<number>;
  onSeekMs: (ms: number) => void;
  onJump: (id: number) => void;
}) {
  const parts = useMemo(() => splitByQuotes(seg.text.trim(), claims), [seg.text, claims]);
  const fresh = isFresh(arrival, `s${seg.id}`);
  return (
    <div className={`pv-para ${fresh ? "is-fresh" : ""}`} id={`pv-seg-${seg.id}`}>
      <p className="pv-text">
        {!first && (
          <>
            <TimeChip label={fmtTime(videoSeconds(seg.start_ms, { offset_s: offset }))} onClick={() => onSeekMs(seg.start_ms)} quiet />{" "}
          </>
        )}
        {parts.map((p, i) =>
          p.claim ? (
            <mark
              key={i}
              className={`pv-hl ${p.claim.status === "done" && p.claim.verdict ? `pv-v-${p.claim.verdict}` : isWorking(p.claim) ? "is-working" : ""}`}
            >
              {p.text}
            </mark>
          ) : (
            <span key={i}>{p.text}</span>
          ),
        )}
      </p>
      {cand &&
        claims.map((c) => (
          <ClaimCard
            key={c.id}
            claim={c}
            cand={cand}
            offset={offset}
            originAvailable={c.duplicate_of != null && claimIds.has(c.duplicate_of)}
            freshVerdict={isFresh(arrival, `v${c.id}`)}
            showWho={false}
            onSeekMs={onSeekMs}
            onJump={onJump}
          />
        ))}
      {cand && (v2 ? turnQ && <TurnAssessment turn={turnQ} /> : isEvaluated(seg) && <Assessment q={seg.quality} />)}
    </div>
  );
});

/* ------------------------------------ turno ------------------------------------ */

function sameTurn(a: TurnProps, b: TurnProps): boolean {
  if (a.cand !== b.cand || a.live !== b.live || a.offset !== b.offset || a.claimIds !== b.claimIds || a.v2 !== b.v2) return false;
  if (a.onSeekMs !== b.onSeekMs || a.onJump !== b.onJump) return false;
  const ta = a.turn;
  const tb = b.turn;
  if (ta === tb) return true;
  if (ta.who !== tb.who || ta.segs.length !== tb.segs.length) return false;
  for (let i = 0; i < ta.segs.length; i++) {
    if (ta.segs[i] !== tb.segs[i] || a.assess[i] !== b.assess[i]) return false;
    const ca = ta.claims[i];
    const cb = tb.claims[i];
    if (ca.length !== cb.length) return false;
    for (let k = 0; k < ca.length; k++) if (ca[k] !== cb[k]) return false;
  }
  return true;
}

interface TurnProps {
  turn: Turn;
  cand: Candidate | null;
  live: boolean;
  /** v2: avaliação por turno (`assess`, na ordem de `turn.segs`) no lugar da avaliação por fala */
  v2: boolean;
  assess: (TurnV2 | null)[];
  offset: number;
  arrival: Arrival;
  claimIds: ReadonlySet<number>;
  onSeekMs: (ms: number) => void;
  onJump: (id: number) => void;
}

function turnLabel(who: string | null): string {
  if (who === MEDIATOR) return "Mediação";
  if (who === JOURNALIST) return "Jornalista";
  if (who === VOTER) return "Eleitor";
  if (who === OTHER) return "Outro participante";
  return "Identificando quem fala…";
}

const TurnBlock = memo(function TurnBlock({ turn, cand, live, v2, assess, offset, arrival, claimIds, onSeekMs, onJump }: TurnProps) {
  const kind = cand ? "is-cand" : turn.who === MEDIATOR || turn.who === JOURNALIST || turn.who === VOTER || turn.who === OTHER ? "is-host" : "is-unknown";
  const fresh = isFresh(arrival, `s${turn.segs[0].id}`);
  return (
    <li className={`pv-turn ${kind} ${cand ? "pv-cv" : ""} ${live ? "is-live" : ""} ${fresh ? "is-fresh" : ""}`} style={cand ? candVars(cand) : undefined}>
      <header className="pv-turn-head">
        <span className="pv-turn-name">{cand ? cand.name : turnLabel(turn.who)}</span>
        {live && (
          <span className="pv-turn-live">
            <span className="pv-live-dot" aria-hidden="true" />
            falando
          </span>
        )}
        <span className="pv-grow" />
        <TimeChip label={fmtTime(videoSeconds(turn.startMs, { offset_s: offset }))} onClick={() => onSeekMs(turn.startMs)} quiet />
      </header>
      {turn.segs.map((s, i) => (
        <Para
          key={s.id}
          seg={s}
          claims={turn.claims[i]}
          cand={cand}
          first={i === 0}
          v2={v2}
          turnQ={assess[i] ?? null}
          offset={offset}
          arrival={arrival}
          claimIds={claimIds}
          onSeekMs={onSeekMs}
          onJump={onJump}
        />
      ))}
    </li>
  );
}, sameTurn);

/* ------------------------------------- feed ------------------------------------ */

export const Feed = memo(function Feed({
  candidates,
  turns,
  claimItems,
  offset,
  loaded,
  liveWho,
  reveal,
  assessBySeg,
  onSeekMs,
  onJump,
  children,
}: {
  candidates: Candidate[];
  turns: Turn[];
  claimItems: ClaimItem[];
  offset: number;
  loaded: boolean;
  liveWho: string | null;
  reveal: RevealRequest | null;
  /** v2: turno avaliado por id do último trecho dele (null na v1: vale a avaliação de cada fala) */
  assessBySeg: ReadonlyMap<number, TurnV2> | null;
  onSeekMs: (ms: number) => void;
  onJump: (id: number) => void;
  /** destaque fixo acima da lista (última checagem) */
  children?: React.ReactNode;
}) {
  const colRef = useRef<HTMLElement>(null);
  const headRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLOListElement>(null);
  const [view, setView] = useState<FeedView>("all");
  const [who, setWho] = useState<string>("all");
  const [limit, setLimit] = useState(PAGE);
  const [unseen, setUnseen] = useState(0);

  // Quando cada item apareceu: o que já existia na carga não anima; o resto entra com destaque.
  const arrival = useRef(new Map<string, number>());
  const based = useRef(false);
  if (loaded) {
    const now = Date.now();
    const t = based.current ? now : 0;
    const a = arrival.current;
    for (const turn of turns) for (const s of turn.segs) if (!a.has(`s${s.id}`)) a.set(`s${s.id}`, t);
    for (const { claim: c } of claimItems) {
      if (!a.has(`c${c.id}`)) a.set(`c${c.id}`, t);
      if (c.status === "done" && c.verdict && !a.has(`v${c.id}`)) a.set(`v${c.id}`, t);
    }
    based.current = true;
  }

  const candById = useMemo(() => new Map(candidates.map((c) => [c.id, c])), [candidates]);
  const claimIds = useMemo(() => new Set(claimItems.map((i) => i.claim.id)), [claimItems]);

  const turnsDesc = useMemo(() => {
    const out: Turn[] = [];
    for (let i = turns.length - 1; i >= 0; i--) if (who === "all" || turns[i].who === who) out.push(turns[i]);
    return out;
  }, [turns, who]);
  const claimsDesc = useMemo(() => {
    const out: ClaimItem[] = [];
    for (let i = claimItems.length - 1; i >= 0; i--) if (who === "all" || claimItems[i].candId === who) out.push(claimItems[i]);
    return out;
  }, [claimItems, who]);

  const total = view === "claims" ? claimsDesc.length : turnsDesc.length;
  const liveKey = liveWho && turnsDesc[0]?.who === liveWho && turns[turns.length - 1] === turnsDesc[0] ? turnsDesc[0].key : null;

  /* ---- "n novos ↑" sem mexer na rolagem de quem está lendo mais abaixo ---- */

  const isReading = useCallback((): boolean => {
    const col = colRef.current;
    const list = listRef.current;
    if (!col || !list) return false;
    if (getComputedStyle(col).overflowY === "auto") return col.scrollTop > READING_PX;
    const stick = headRef.current ? parseFloat(getComputedStyle(headRef.current).scrollMarginTop) || 0 : 0;
    return list.getBoundingClientRect().top < stick - 80;
  }, []);

  const known = useRef<Set<string> | null>(null);
  const viewKey = `${view}|${who}`;
  const lastViewKey = useRef(viewKey);
  useEffect(() => {
    if (!loaded) return;
    const keys: string[] = [];
    if (view === "claims") for (const i of claimsDesc) keys.push(`c${i.claim.id}`);
    else for (const t of turnsDesc) for (const s of t.segs) keys.push(`s${s.id}`);
    if (known.current == null || lastViewKey.current !== viewKey) {
      known.current = new Set(keys);
      lastViewKey.current = viewKey;
      setUnseen(0);
      return;
    }
    let n = 0;
    for (const k of keys) {
      if (known.current.has(k)) continue;
      known.current.add(k);
      n++;
    }
    if (n > 0 && isReading()) setUnseen((u) => u + n);
  }, [loaded, view, viewKey, claimsDesc, turnsDesc, isReading]);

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

  // Safari: compensa a altura do que entrou no topo para não "pular" quem está lendo.
  const top = view === "claims" ? claimsDesc[0] : turnsDesc[0];
  const topSig = top ? ("key" in top ? `${top.key}:${top.segs.length}:${top.claims.flat().length}` : `c${top.claim.id}`) : "";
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
  }, [topSig, isReading]);

  const toTop = () => {
    setUnseen(0);
    const col = colRef.current;
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const behavior: ScrollBehavior = reduce ? "auto" : "smooth";
    if (col && getComputedStyle(col).overflowY === "auto") col.scrollTo({ top: 0, behavior });
    else headRef.current?.scrollIntoView({ block: "start", behavior });
  };

  /* ---- levar até uma checagem (linha do tempo, destaque, repetição) ---- */

  const pending = useRef<number | null>(null);
  const pendingInstant = useRef(false);
  useEffect(() => {
    if (!reveal) return;
    const item = claimItems.find((i) => i.claim.id === reveal.id);
    if (!item) return;
    if (who !== "all" && who !== item.candId) setWho("all");
    const at = view === "claims" ? claimItems.length - claimItems.indexOf(item) : turns.length - turns.findIndex((t) => t.segs.some((s) => s.id === item.claim.segment_id));
    setLimit((l) => Math.max(l, at + 5));
    pending.current = reveal.id;
    pendingInstant.current = !!reveal.instant;
    // só reage a um novo pedido (o resto é lido no momento do pedido)
  }, [reveal]);
  useEffect(() => {
    const id = pending.current;
    if (id == null) return;
    const el = document.getElementById(`pv-claim-${id}`);
    if (!el) return;
    pending.current = null;
    requestAnimationFrame(() => {
      const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      const instant = pendingInstant.current;
      el.scrollIntoView({ block: "start", behavior: reduce || instant ? "auto" : "smooth" });
      // Os turnos fora da tela têm altura estimada (content-visibility): depois que os de
      // cima ganham a altura real, o alvo pode ter saído do lugar. Corrige uma vez.
      if (instant) setTimeout(() => el.scrollIntoView({ block: "start", behavior: "auto" }), 350);
      el.classList.remove("is-flash");
      void el.offsetWidth;
      el.classList.add("is-flash");
      setTimeout(() => el.classList.remove("is-flash"), 2200);
    });
  });

  const claimCount = claimsDesc.length;
  const whoName = who === "all" ? null : candById.get(who)?.name ?? null;

  return (
    <section ref={colRef} id="feed" className="pv-feedcol" aria-label="Transcrição e checagens ao vivo">
      {children}

      <div ref={headRef} className="pv-feed-head">
        {/* O título visível já está na aba ("Ao vivo") e no status do topo. */}
        <h2 className="sr-only">{view === "claims" ? "Checagens" : "Transcrição"}</h2>
        <div className="pv-filters">
          <div className="pv-seg" role="group" aria-label="Mostrar">
            <button type="button" aria-pressed={view === "all"} onClick={() => setView("all")}>
              Tudo
            </button>
            <button type="button" aria-pressed={view === "claims"} onClick={() => setView("claims")}>
              Checagens
              {loaded && <span className="pv-count">{claimCount}</span>}
            </button>
          </div>
          <div className="pv-seg" role="group" aria-label="Candidato">
            <button type="button" aria-pressed={who === "all"} onClick={() => setWho("all")}>
              Todos
            </button>
            {candidates.map((c) => (
              <button key={c.id} type="button" aria-pressed={who === c.id} className="pv-cv" style={candVars(c)} onClick={() => setWho(c.id)} title={c.name}>
                <i className="pv-dot" aria-hidden="true" />
                {shortName(c.name)}
              </button>
            ))}
          </div>
        </div>
        {unseen > 0 && (
          <button type="button" className="pv-new" onClick={toTop}>
            <IconArrowUp size={13} />
            {unseen} {unseen === 1 ? "novo" : "novos"}
          </button>
        )}
      </div>

      {!loaded ? (
        <div className="pv-loading" aria-hidden="true">
          <span />
          <span />
          <span />
        </div>
      ) : total === 0 ? (
        <p className="pv-empty">
          {view === "claims"
            ? whoName
              ? `Nenhuma checagem de ${whoName} por enquanto.`
              : "Nenhuma checagem ainda. As afirmações verificáveis aparecem aqui assim que a IA as identificar, com veredito e fontes."
            : whoName
              ? `Ainda sem falas de ${whoName}.`
              : "As falas aparecem aqui quando o debate começar."}
        </p>
      ) : (
        <ol ref={listRef} className={`pv-feed ${view === "claims" ? "is-claims" : ""}`}>
          {view === "claims"
            ? claimsDesc.slice(0, limit).map((it) => (
                <li key={it.claim.id} className={`pv-feed-claim ${isFresh(arrival, `c${it.claim.id}`) ? "is-fresh" : ""}`}>
                  <ClaimCard
                    claim={it.claim}
                    cand={candidates[it.cand]}
                    offset={offset}
                    originAvailable={it.claim.duplicate_of != null && claimIds.has(it.claim.duplicate_of)}
                    freshVerdict={isFresh(arrival, `v${it.claim.id}`)}
                    showWho
                    onSeekMs={onSeekMs}
                    onJump={onJump}
                  />
                </li>
              ))
            : turnsDesc.slice(0, limit).map((t) => (
                <TurnBlock
                  key={t.key}
                  turn={t}
                  cand={t.cand >= 0 ? candidates[t.cand] : null}
                  live={t.key === liveKey}
                  v2={assessBySeg != null}
                  assess={t.segs.map((s) => assessBySeg?.get(s.id) ?? null)}
                  offset={offset}
                  arrival={arrival}
                  claimIds={claimIds}
                  onSeekMs={onSeekMs}
                  onJump={onJump}
                />
              ))}
        </ol>
      )}
      {loaded && total > limit && (
        <button type="button" className="pv-more" onClick={() => setLimit((l) => l + PAGE)}>
          Mostrar {view === "claims" ? "checagens anteriores" : "trechos anteriores"} ({total - limit})
        </button>
      )}
    </section>
  );
});
