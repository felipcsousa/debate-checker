"use client";

import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { TOUR_START_MS, TOUR_STEPS, TOUR_STEP_MS, markTourSeen, placeBalloon, readTourSeen, tourMode, type Box, type Placement } from "@/lib/tour";

/** Sem localStorage (modo privado), o tour aparece no máximo uma vez por carga da página. */
let shownThisLoad = false;

/** Alvo do passo, só se existir e estiver visível (ex.: o botão de tela cheia não existe no celular). */
function visibleTarget(id: string): HTMLElement | null {
  const el = document.querySelector<HTMLElement>(`[data-tour="${id}"]`);
  if (!el) return null;
  const r = el.getBoundingClientRect();
  if (r.width < 1 || r.height < 1 || getComputedStyle(el).visibility === "hidden") return null;
  return el;
}

const PAD = 4; // folga do anel em volta do alvo
const TICK_MS = 50;

/**
 * Mini onboarding (coach marks) da página do debate: aparece uma vez por navegador, anda sozinho
 * (~6 s por passo) e nunca bloqueia a página. Só roda no cliente, depois de montar.
 */
export function Tour({ tv }: { tv: boolean }) {
  const [ids, setIds] = useState<string[] | null>(null); // passos com alvo visível; null = fechado
  const [i, setI] = useState(0);
  const [ring, setRing] = useState<Box | null>(null);
  const [place, setPlace] = useState<Placement | null>(null);
  const titleId = useId();
  const balloonRef = useRef<HTMLDivElement>(null);
  const nextRef = useRef<HTMLButtonElement>(null);
  const barRef = useRef<HTMLElement>(null);
  const tvRef = useRef(tv);
  const openerRef = useRef<Element | null>(null);
  const idsRef = useRef<string[] | null>(null);
  const iRef = useRef(0);
  const elapsed = useRef(0);
  const hover = useRef(false);
  const kbPause = useRef(false);

  useEffect(() => {
    tvRef.current = tv;
  }, [tv]);

  // Entrou em modo TV com o tour aberto: fecha sem marcar como visto.
  if (tv && ids) setIds(null);

  const finish = useCallback(() => {
    markTourSeen();
    idsRef.current = null;
    setIds(null);
    setRing(null);
    setPlace(null);
    const opener = openerRef.current;
    openerRef.current = null;
    if (opener instanceof HTMLElement && opener !== document.body && document.contains(opener)) opener.focus({ preventScroll: true });
  }, []);

  const go = useCallback(
    (n: number) => {
      const list = idsRef.current;
      if (!list) return;
      if (n >= list.length) {
        finish();
        return;
      }
      elapsed.current = 0;
      iRef.current = n;
      setI(n);
    },
    [finish],
  );

  // Começa ~1,5 s depois de montar. Nunca no servidor: tudo isto roda em efeito.
  useEffect(() => {
    const mode = tourMode(window.location.search, readTourSeen());
    if (mode === "off") return;
    const t = window.setTimeout(() => {
      if (tvRef.current || (mode === "auto" && shownThisLoad)) return;
      const list = TOUR_STEPS.filter((s) => visibleTarget(s.id)).map((s) => s.id);
      if (!list.length) return;
      shownThisLoad = true;
      openerRef.current = document.activeElement;
      idsRef.current = list;
      iRef.current = 0;
      elapsed.current = 0;
      setI(0);
      setIds(list);
    }, TOUR_START_MS);
    return () => window.clearTimeout(t);
  }, []);

  const open = ids !== null && !tv;

  // Mede o alvo do passo atual e posiciona anel e balão (coordenadas da janela, position: fixed).
  const measure = useCallback(() => {
    const list = idsRef.current;
    const balloon = balloonRef.current;
    if (!list || !balloon) return;
    const el = visibleTarget(list[iRef.current]);
    if (!el) {
      go(iRef.current + 1); // alvo sumiu (ex.: redimensionou): pula
      return;
    }
    const r = el.getBoundingClientRect();
    const target = { x: r.left - PAD, y: r.top - PAD, w: r.width + PAD * 2, h: r.height + PAD * 2 };
    setRing(target);
    setPlace(placeBalloon(target, { w: balloon.offsetWidth, h: balloon.offsetHeight }, { w: window.innerWidth, h: window.innerHeight }));
  }, [go]);

  // A cada passo: traz o alvo para a vista (sem rolar à toa) e posiciona.
  useLayoutEffect(() => {
    if (!open || !ids) return;
    visibleTarget(ids[i])?.scrollIntoView({ block: "nearest", inline: "nearest" });
    measure();
  }, [open, ids, i, measure]);

  // Resize e rolagem (de qualquer contêiner) reposicionam, uma vez por quadro.
  useEffect(() => {
    if (!open) return;
    let raf = 0;
    const schedule = () => {
      if (raf) return;
      raf = window.requestAnimationFrame(() => {
        raf = 0;
        measure();
      });
    };
    window.addEventListener("resize", schedule);
    window.addEventListener("scroll", schedule, { capture: true, passive: true });
    return () => {
      window.removeEventListener("resize", schedule);
      window.removeEventListener("scroll", schedule, { capture: true });
      if (raf) window.cancelAnimationFrame(raf);
    };
  }, [open, measure]);

  // Avanço automático e progresso (pílula do passo atual). Pausa com o mouse no balão, Tab dentro dele ou aba oculta.
  useEffect(() => {
    if (!open) return;
    const timer = window.setInterval(() => {
      if (!hover.current && !kbPause.current && !document.hidden) elapsed.current += TICK_MS;
      if (barRef.current) barRef.current.style.transform = `scaleX(${Math.min(elapsed.current / TOUR_STEP_MS, 1)})`;
      if (elapsed.current >= TOUR_STEP_MS) go(iRef.current + 1);
    }, TICK_MS);
    return () => window.clearInterval(timer);
  }, [open, go]);

  // Esc fecha o tour sem passar para os outros atalhos (sai do modo TV só no próximo Esc).
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || document.querySelector("dialog[open]")) return;
      e.preventDefault();
      e.stopPropagation();
      finish();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [open, finish]);

  // Foco no "Próximo" ao abrir, sem rolar a página.
  useEffect(() => {
    if (open) nextRef.current?.focus({ preventScroll: true });
  }, [open]);

  if (!open || !ids) return null;
  const step = TOUR_STEPS.find((s) => s.id === ids[i]);
  if (!step) return null;
  const last = i === ids.length - 1;

  return (
    <>
      {ring && <div className="pv-tour-ring" style={{ left: ring.x, top: ring.y, width: ring.w, height: ring.h }} aria-hidden="true" />}
      <div
        ref={balloonRef}
        className="pv-tour"
        role="dialog"
        aria-labelledby={titleId}
        data-side={place?.side}
        data-ready={place ? "on" : undefined}
        style={place ? { left: place.left, top: place.top, ["--tour-ax" as string]: `${place.arrowX}px` } : undefined}
        onPointerEnter={() => {
          hover.current = true;
        }}
        onPointerLeave={() => {
          hover.current = false;
        }}
        onKeyDown={(e) => {
          if (e.key === "Tab") kbPause.current = true;
        }}
        onBlur={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) kbPause.current = false;
        }}
      >
        <div aria-live="polite" aria-atomic="true">
          <h2 id={titleId} className="pv-tour-title">
            {step.title}
          </h2>
          <p className="pv-tour-text">{step.text}</p>
        </div>
        <div className="pv-tour-foot">
          {/* um ponto por passo; o atual vira pílula e enche com o tempo do avanço automático */}
          <span className="pv-tour-dots" role="img" aria-label={`Passo ${i + 1} de ${ids.length}`}>
            {ids.map((id, n) => (
              <i key={id} className={n === i ? "is-on" : n < i ? "is-done" : undefined}>
                {n === i && <b ref={barRef} />}
              </i>
            ))}
          </span>
          {!last && (
            <button type="button" className="pv-tour-skip" onClick={finish}>
              Pular
            </button>
          )}
          <button ref={nextRef} type="button" className="pv-tour-next" onClick={() => go(i + 1)}>
            {last ? "Concluir" : "Próximo"}
          </button>
        </div>
      </div>
    </>
  );
}
