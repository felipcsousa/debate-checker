"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { TV_MIN_WIDTH, isTvHotkey, tvFromSearch } from "./tv";
import { previewTheme, readTheme } from "./theme";

/**
 * Modo TV (tela cheia) da página do debate: estado, tela cheia do navegador, atalho "F" e tema escuro
 * só visual. O estado nunca é guardado (nem na URL, nem no localStorage): nasce desligado e só liga
 * por ação do visitante ou por ?tv=1 ao abrir.
 */
export function useTvMode(): { tv: boolean; toggle: () => void } {
  const [tv, setTv] = useState(false);
  // A tela cheia foi pedida por nós (documentElement): só o fim dela desliga o modo. Sem isso, sair
  // da tela cheia do próprio YouTube, com o layout de TV ligado por ?tv=1, desligaria o modo.
  const ownFullscreen = useRef(false);
  // Espelho do estado para o retorno assíncrono de requestFullscreen (ver toggle).
  const tvRef = useRef(false);
  useEffect(() => {
    tvRef.current = tv;
  }, [tv]);

  // ?tv=1: lido depois da hidratação (o HTML vem de CDN e não conhece a query). Layout puro: o
  // navegador só libera tela cheia a partir de um gesto. Layout antes da pintura: sem piscar a página normal.
  useLayoutEffect(() => {
    if (window.innerWidth >= TV_MIN_WIDTH && tvFromSearch(window.location.search)) setTv(true);
  }, []);

  const toggle = useCallback(() => {
    if (tv) {
      setTv(false);
      if (document.fullscreenElement) document.exitFullscreen?.().catch(() => {});
      return;
    }
    setTv(true);
    // iOS Safari não tem tela cheia de elemento: o layout de TV vale sozinho.
    if (!document.fullscreenElement) {
      document.documentElement
        .requestFullscreen?.()
        .then(() => {
          // "f" duas vezes antes da tela cheia abrir: o modo já foi desligado, então não deixa a tela cheia sozinha.
          if (!tvRef.current && document.fullscreenElement) document.exitFullscreen?.().catch(() => {});
        })
        .catch(() => {});
    }
  }, [tv]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // Esc sem tela cheia (modo ligado por ?tv=1): o navegador não trata, então sai daqui.
      // Não atrapalha o menu de compartilhar (preventDefault) nem o modal "Como calculamos".
      if (e.key === "Escape") {
        if (tv && !e.defaultPrevented && !document.fullscreenElement && !document.querySelector("dialog[open]")) setTv(false);
        return;
      }
      if (!isTvHotkey(e)) return;
      e.preventDefault();
      toggle();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [toggle, tv]);

  // Esc (ou qualquer saída da tela cheia que pedimos) desliga o modo.
  useEffect(() => {
    const onChange = () => {
      const el = document.fullscreenElement;
      if (el === document.documentElement) ownFullscreen.current = true;
      else if (!el && ownFullscreen.current) {
        ownFullscreen.current = false;
        setTv(false);
      }
    };
    document.addEventListener("fullscreenchange", onChange);
    return () => document.removeEventListener("fullscreenchange", onChange);
  }, []);

  // Escuro só visual enquanto o modo está ligado; o tema escolhido (e o localStorage) ficam como estavam.
  useEffect(() => {
    if (!tv) return;
    const before = readTheme();
    previewTheme("dark");
    return () => previewTheme(before);
  }, [tv]);

  return { tv, toggle };
}
