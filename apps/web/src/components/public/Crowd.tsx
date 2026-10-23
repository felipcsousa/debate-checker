"use client";

import { useCallback, useEffect, useId, useRef, useState, type MutableRefObject, type ReactNode } from "react";
import type { Candidate, DebateStatus } from "@debate/shared";
import { UNDECIDED, useSupport } from "@/lib/useSupport";
import { Avatar, candVars, shortName } from "./ui";
import { ChatBlock } from "./Chat";

/* ----------------------------- preferência (ligar/desligar) ----------------------------- */

const PREF_KEY = "dc-crowd";

/**
 * Torcida + chat ligados/desligados neste navegador (padrão: ligados). Desligado, o módulo
 * vira só um botão discreto na fileira de abas e não faz nenhuma requisição.
 */
export function useCrowdPref() {
  const [on, setOn] = useState(true);
  // Mudança feita pelo visitante (não a leitura inicial): o foco acompanha o botão da aba.
  const focusRef = useRef(false);
  useEffect(() => {
    try {
      if (localStorage.getItem(PREF_KEY) === "0") setOn(false);
    } catch {
      /* sem armazenamento */
    }
  }, []);
  const set = useCallback((v: boolean) => {
    focusRef.current = true;
    setOn(v);
    try {
      localStorage.setItem(PREF_KEY, v ? "1" : "0");
    } catch {
      /* sem armazenamento: vale só nesta visita */
    }
  }, []);
  return { on, enable: useCallback(() => set(true), [set]), disable: useCallback(() => set(false), [set]), focusRef };
}

/* ---------------------------------------- ícones ---------------------------------------- */

function Svg({ size, children }: { size: number; children: ReactNode }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
      {children}
    </svg>
  );
}
const IconChat = ({ size = 16 }: { size?: number }) => (
  <Svg size={size}>
    {/* balão quadrado com rabicho: o redondo, pequeno, parecia uma lupa */}
    <path d="M5 4.5h14A1.5 1.5 0 0 1 20.5 6v9a1.5 1.5 0 0 1-1.5 1.5h-8.5L6 20v-3.5H5A1.5 1.5 0 0 1 3.5 15V6A1.5 1.5 0 0 1 5 4.5Z" />
    <path d="M8 9.5h8M8 12.5h5" />
  </Svg>
);
const IconEyeOff = ({ size = 14 }: { size?: number }) => (
  <Svg size={size}>
    <path d="M3 3l18 18M10.6 5.1A10 10 0 0 1 12 5c5 0 9 4.5 10 7a13 13 0 0 1-3 4.1M6.6 6.6C4.4 8 2.8 10.2 2 12c1 2.5 5 7 10 7a9.6 9.6 0 0 0 4.4-1.1M9.9 9.9a3 3 0 0 0 4.2 4.2" />
  </Svg>
);

/* ------------------------------------------ aba ------------------------------------------ */

/**
 * Terceira aba da coluna lateral. Desligado: vira um botão-ícone no fim da fileira
 * ("Mostrar torcida e chat"), que religa e abre o painel.
 */
export function CrowdTab({ on, active, onOpen, focusRef }: { on: boolean; active: boolean; onOpen: () => void; focusRef: MutableRefObject<boolean> }) {
  const ref = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!focusRef.current) return;
    focusRef.current = false;
    ref.current?.focus();
  }, [on, focusRef]);
  if (!on) {
    return (
      <button ref={ref} type="button" data-tour="crowd" className="pv-tab pv-tab-crowdon" onClick={onOpen} aria-label="Mostrar torcida e chat" title="Mostrar torcida e chat">
        <IconChat size={17} />
      </button>
    );
  }
  return (
    <button ref={ref} type="button" data-tour="crowd" aria-pressed={active} aria-controls="crowd" className="pv-tab pv-tab-crowd" onClick={onOpen}>
      <IconChat size={15} />
      <span>Torcida</span>
    </button>
  );
}

/* ---------------------------------------- torcida ---------------------------------------- */

/** Percentuais inteiros que somam 100 (maiores restos). */
function shares(values: number[], total: number): (number | null)[] {
  if (total <= 0) return values.map(() => null);
  const raw = values.map((v) => (v / total) * 100);
  const out = raw.map(Math.floor);
  let rest = 100 - out.reduce((a, b) => a + b, 0);
  const order = raw.map((r, i) => [r - Math.floor(r), i] as const).sort((a, b) => b[0] - a[0]);
  for (const [, i] of order) {
    if (rest <= 0) break;
    out[i]++;
    rest--;
  }
  return out;
}

const fmtCount = (n: number) => n.toLocaleString("pt-BR");

/** Nome curto de cada candidato; se dois encurtam igual ("Candidato A/B" → "Candidato"), usa o completo. */
function shortLabels(names: string[]): string[] {
  const shorts = names.map((n) => shortName(n));
  const key = (s: string) => s.toLocaleLowerCase("pt-BR");
  return shorts.map((s, i) => (shorts.some((o, j) => j !== i && key(o) === key(s)) ? names[i].trim() : s));
}

function SupportBlock({ slug, candidates, readOnly, active, onHide }: { slug: string; candidates: Candidate[]; readOnly: boolean; active: boolean; onHide: () => void }) {
  const { state, status, notice, closed, vote } = useSupport(slug, active, readOnly);
  const uid = useId();
  const locked = readOnly || closed;
  const mine = state?.mine ?? null;
  // null = automático: opções abertas enquanto o visitante não votou; depois, só a barra.
  const [editing, setEditing] = useState<boolean | null>(null);
  const expanded = !locked && state != null && (editing ?? mine == null);

  const shorts = shortLabels(candidates.map((c) => c.name));
  const options = [
    ...candidates.map((c, i) => ({ id: c.id, name: c.name, short: shorts[i], cand: c as Candidate | null })),
    { id: UNDECIDED, name: "Ainda não decidi", short: "Indecisos", cand: null },
  ];
  const total = state?.total ?? 0;
  const counts = options.map((o) => state?.counts[o.id] ?? 0);
  // Percentuais sobre a soma do que é exibido (counts pode ter chaves fora das opções).
  const pcts = shares(counts, counts.reduce((a, b) => a + b, 0));
  const mineOpt = options.find((o) => o.id === mine) ?? null;
  const summary = options.map((o, i) => `${o.short} ${pcts[i] ?? 0}%`).join(", ");

  const pick = (id: string) => {
    setEditing(null);
    void vote(id);
  };

  const unavailable = status === "unavailable" && !state;

  return (
    <section className="pv-sup" aria-labelledby={`${uid}-h`}>
      <div className="pv-crowd-head">
        <h3 id={`${uid}-h`} className="pv-crowd-h">
          {locked ? "Torcida final" : (mine && !expanded) || status === "unavailable" ? "Torcida" : "Pra quem você torce?"}
        </h3>
        {state && (
          <span className="pv-crowd-meta pv-num">
            {fmtCount(total)} {total === 1 ? "voto" : "votos"}
          </span>
        )}
        <button type="button" className="pv-crowd-hide" onClick={onHide} aria-label="Ocultar torcida e chat" title="Ocultar torcida e chat (volta pelo ícone nas abas)">
          <IconEyeOff />
          <span>Ocultar</span>
        </button>
      </div>

      {unavailable ? (
        <p className="pv-sup-off">Torcida indisponível no momento.</p>
      ) : !state ? (
        <div className="pv-sup-bar is-loading" aria-hidden="true" />
      ) : expanded ? (
        <div className="pv-sup-opts" role="group" aria-label="Escolha sua torcida">
          {options.map((o, i) => {
            const on = mine === o.id;
            return (
              <button
                key={o.id}
                type="button"
                className={`pv-sup-opt ${o.cand ? "pv-cv" : "is-undec"}`}
                style={o.cand ? candVars(o.cand) : undefined}
                aria-pressed={on}
                onClick={() => (on ? setEditing(null) : pick(o.id))}
              >
                <span className="pv-sup-fill" style={{ transform: `scaleX(${(pcts[i] ?? 0) / 100})` }} aria-hidden="true" />
                {o.cand ? <Avatar candidate={o.cand} size={24} /> : <span className="pv-sup-q" aria-hidden="true">?</span>}
                <span className="pv-sup-name">{o.name}</span>
                {on && <span className="pv-sup-you">seu voto</span>}
                <span className="pv-sup-pct pv-num">{pcts[i] == null ? "—" : `${pcts[i]}%`}</span>
              </button>
            );
          })}
        </div>
      ) : (
        <>
          <div className="pv-sup-bar" role="img" aria-label={total > 0 ? `Torcida: ${summary}` : "Ninguém votou ainda"}>
            {total > 0 &&
              options.map((o, i) =>
                counts[i] > 0 ? <i key={o.id} className={o.cand ? "pv-cv" : "is-undec"} style={{ ...(o.cand ? candVars(o.cand) : {}), flexGrow: counts[i] }} /> : null,
              )}
          </div>
          <ul className="pv-sup-legend" aria-hidden="true">
            {options.map((o, i) => (
              <li key={o.id} className={o.cand ? "pv-cv" : "is-undec"} style={o.cand ? candVars(o.cand) : undefined}>
                <i className="pv-dot" />
                <span>{o.short}</span>
                <b className="pv-num">{pcts[i] == null ? "—" : `${pcts[i]}%`}</b>
              </li>
            ))}
          </ul>
        </>
      )}

      {state && (
        <div className="pv-sup-foot">
          {mineOpt && !expanded && (
            <span className="pv-sup-mine">
              Seu voto: <b>{mineOpt.cand ? mineOpt.short : mineOpt.name}</b>
            </span>
          )}
          {!locked && mine && (
            <>
              <button type="button" className="pv-chat-link" onClick={() => setEditing(!expanded)} aria-expanded={expanded}>
                {expanded ? "fechar" : "mudar"}
              </button>
              {expanded && (
                <button type="button" className="pv-chat-link" onClick={() => void vote(null)}>
                  retirar voto
                </button>
              )}
            </>
          )}
          <span className="pv-sup-note">{locked ? "Não é pesquisa." : "Não é pesquisa: um voto por navegador."}</span>
        </div>
      )}

      <p className="pv-crowd-notice" role="status" aria-live="polite">
        {notice}
      </p>
    </section>
  );
}

/* ----------------------------------------- painel ----------------------------------------- */

/** Painel "Torcida": torcida compacta no alto e o chat ocupando o resto da coluna. */
export function CrowdPane({
  slug,
  candidates,
  status,
  active,
  onHide,
}: {
  slug: string;
  candidates: Candidate[];
  status: DebateStatus;
  active: boolean;
  onHide: () => void;
}) {
  const readOnly = status === "ended" || status === "stopping";
  return (
    <section id="crowd" className="pv-pane-crowd" aria-label="Torcida e chat">
      <SupportBlock key={`support:${slug}`} slug={slug} candidates={candidates} readOnly={readOnly} active={active} onHide={onHide} />
      <ChatBlock key={`chat:${slug}`} slug={slug} readOnly={readOnly} active={active} />
    </section>
  );
}
