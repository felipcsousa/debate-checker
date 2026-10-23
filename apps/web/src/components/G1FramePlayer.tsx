"use client";

import { useEffect, useRef, useState } from "react";
import "@/styles/player.css";

/**
 * Página ao vivo do g1 num iframe, recortada no player. O SDK da Globo recusa outros domínios
 * (not-allowed-domain), mas a página do g1 aceita ser embutida; o leitor entra com a própria Conta Globo
 * no player dela. A página fica no layout de celular (375 px, player na largura toda) e é ampliada
 * para a largura do nosso quadro. O player começa entre 408 e 458 px conforme o anúncio do topo: a janela
 * mostra 395–695 px, e o leitor ainda pode rolar dentro do iframe se a página mudar.
 */
const PAGE_W = 375;
const WIN_TOP = 395;
const WIN_H = 300;

export function G1FramePlayer({ url }: { url: string }) {
  const boxRef = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(1);
  // Barra de rolagem do iframe: o iframe fica mais largo nessa medida e ela sai do recorte (0 em barras sobrepostas).
  const [bar, setBar] = useState(0);
  // Depois do load, muda o transform para forçar um novo desenho: no celular o iframe deslocado ficava em branco.
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    const probe = document.createElement("div");
    probe.style.cssText = "position:absolute;top:-9999px;width:100px;height:100px;overflow:scroll";
    document.body.appendChild(probe);
    setBar(probe.offsetWidth - probe.clientWidth);
    probe.remove();
  }, []);

  useEffect(() => {
    const box = boxRef.current;
    if (!box) return;
    const measure = () => setScale(box.clientWidth / PAGE_W || 1);
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(box);
    return () => ro.disconnect();
  }, []);

  return (
    <>
      <div ref={boxRef} className="player-frame player-frame-g1">
        <iframe
          src={url}
          title="Transmissão ao vivo no g1"
          allow="autoplay; fullscreen; encrypted-media; picture-in-picture"
          allowFullScreen
          onLoad={() => setTimeout(() => setLoaded(true), 500)}
          style={{
            width: PAGE_W + bar,
            height: WIN_TOP + WIN_H + 400,
            transform: `translateY(${-WIN_TOP * scale}px) scale(${scale})${loaded ? " translateZ(0)" : ""}`,
          }}
        />
      </div>
      <p className="player-g1-note">
        Por limitações da Globo, não conseguimos exibir o vídeo aqui da melhor maneira: entre com sua Conta Globo no
        player ou{" "}
        <a href={url} target="_blank" rel="noopener noreferrer">
          assista no g1 <span aria-hidden="true">↗</span>
        </a>
        . A checagem acontece em tempo real nesta página, e você pode acompanhar no modo segunda tela.
      </p>
    </>
  );
}
