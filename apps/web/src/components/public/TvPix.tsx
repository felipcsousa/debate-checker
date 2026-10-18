"use client";

import { useEffect, useState } from "react";
import { useChat } from "@/lib/useChat";
import { LIVEPIX_LABEL, formatPix, type PixMessage } from "@/lib/pix";
import { useActivePix, usePixTiming } from "@/lib/useActivePix";
import { LIVEPIX_QR } from "./PixSupport";

/** Além do destaque, quantos outros apoios ativos aparecem como chips. */
const CHIPS_MAX = 2;
const QR_HIDDEN_KEY = "dc-tv-qr-hidden";

/** QR recolhível: quem não quer vê-lo deixa só uma etiqueta pequena (lembrado neste navegador). */
function TvQr() {
  const [hidden, setHidden] = useState(false);
  useEffect(() => {
    try {
      setHidden(localStorage.getItem(QR_HIDDEN_KEY) === "1");
    } catch {
      /* sem armazenamento */
    }
  }, []);
  const set = (v: boolean) => {
    setHidden(v);
    try {
      localStorage.setItem(QR_HIDDEN_KEY, v ? "1" : "0");
    } catch {
      /* sem armazenamento: vale só nesta visita */
    }
  };
  if (hidden) {
    return (
      <button type="button" className="pv-tvqr is-min" onClick={() => set(false)} aria-label="Mostrar QR Code do Pix">
        <b>Apoie via Pix</b>
      </button>
    );
  }
  return (
    <aside className="pv-tvqr" aria-label="Apoie via Pix">
      <img src={LIVEPIX_QR} width={160} height={160} alt={`QR Code do Pix: ${LIVEPIX_LABEL}`} />
      <p>
        <b>Apoie via Pix</b>
        <span>{LIVEPIX_LABEL}</span>
        <small>Leia com a câmera do celular, não com o app do banco</small>
      </p>
      <button type="button" className="pv-tvqr-x" onClick={() => set(true)} aria-label="Recolher QR Code do Pix" title="Recolher">
        ×
      </button>
    </aside>
  );
}

function TvPixTop({ m }: { m: PixMessage }) {
  const timing = usePixTiming(m, 0);
  return (
    <div className="pv-tvpix">
      <div className="pv-tvpix-card" style={timing}>
        <span className="pv-tvpix-amount">{formatPix(m.pix)}</span>
        <span className="pv-tvpix-who">
          <b>{m.nick}</b> apoiou via Pix
        </span>
        {m.text && <span className="pv-tvpix-text">{m.text}</span>}
        <i className="pv-pix-bar" aria-hidden="true" />
      </div>
    </div>
  );
}

function TvPixChip({ m }: { m: PixMessage }) {
  const timing = usePixTiming(m, 0);
  return (
    <li className="pv-tvpix-chip" style={timing}>
      <span className="pv-tvpix-chip-amount">{formatPix(m.pix)}</span>
      <span className="pv-tvpix-chip-who">{m.nick}</span>
      <i className="pv-pix-bar" aria-hidden="true" />
    </li>
  );
}

/**
 * Modo TV: o apoio via Pix mais recente em destaque pelo tempo dele (cresce com o valor) e até
 * 2 outros ainda ativos como chips. O chat fica oculto na TV, então o apoio aparece só aqui.
 * Inclui os ativos que já estavam na primeira carga. Com o chat aberto, um cartão fixo com o QR
 * fica no canto inferior esquerdo do vídeo (o placar está na linha de baixo; os apoios, no alto à direita).
 */
export function TvPix({ slug }: { slug: string }) {
  const { messages, open } = useChat(slug, true);
  const pins = useActivePix(messages);
  const top = pins[0];
  const rest = pins.slice(1, 1 + CHIPS_MAX);
  return (
    <>
      {open !== false && <TvQr />}
      <div className="pv-tvpix-slot">
        {/* key: um novo no topo remonta e entra animado; a barra parte do tempo já decorrido */}
        <div role="status">{top && <TvPixTop key={top.id} m={top} />}</div>
        {rest.length > 0 && (
          <ul className="pv-tvpix-chips" aria-label="Outros apoios via Pix">
            {rest.map((m) => (
              <TvPixChip key={m.id} m={m} />
            ))}
          </ul>
        )}
      </div>
    </>
  );
}
