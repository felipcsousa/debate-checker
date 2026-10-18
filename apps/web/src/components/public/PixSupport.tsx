"use client";

import { useEffect, useId, useRef, useState } from "react";
import { LIVEPIX_LABEL, LIVEPIX_URL, PIX_TEXT_MAX, PIX_TIERS, pixTierHold, pixTierRange } from "@/lib/pix";

export const LIVEPIX_QR = "/livepix-qr.svg";

function IconQr({ size = 14 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
      <rect x="4" y="4" width="6" height="6" rx="1" />
      <rect x="14" y="4" width="6" height="6" rx="1" />
      <rect x="4" y="14" width="6" height="6" rx="1" />
      <path d="M14 14h2v2M20 14v.01M14 20h6v-3" />
    </svg>
  );
}
function IconOut({ size = 16 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
      <path d="M14 5h5v5M19 5l-8 8M18 14v4a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h4" />
    </svg>
  );
}
function IconClose({ size = 16 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" aria-hidden="true" focusable="false">
      <path d="M6 6l12 12M18 6L6 18" />
    </svg>
  );
}

/**
 * "Apoiar com Pix" no cabeçalho do chat: abre um <dialog> modal (o navegador prende o foco e
 * fecha no Esc) com o link do LivePix, o QR e as faixas de destaque. Ao fechar, o foco volta ao botão.
 * No celular o link vem primeiro e o QR fica pequeno (serve para pagar de outro aparelho).
 */
export function PixSupportButton() {
  const [open, setOpen] = useState(false);
  const btnRef = useRef<HTMLButtonElement>(null);
  const dlgRef = useRef<HTMLDialogElement>(null);
  const uid = useId();

  useEffect(() => {
    const d = dlgRef.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    else if (!open && d.open) d.close();
  }, [open]);

  // Esc, botão "fechar" ou clique fora: o evento close cobre os três
  const onClose = () => {
    setOpen(false);
    btnRef.current?.focus();
  };

  return (
    <>
      <button ref={btnRef} type="button" className="pv-chat-pixbtn" aria-haspopup="dialog" onClick={() => setOpen(true)}>
        <IconQr />
        Apoiar com Pix
      </button>
      <dialog
        ref={dlgRef}
        className="pv-pixdlg"
        aria-labelledby={`${uid}-h`}
        aria-describedby={`${uid}-d`}
        onClose={onClose}
        onClick={(e) => {
          // o miolo ocupa a caixa toda: clique no próprio <dialog> = fundo
          if (e.target === e.currentTarget) dlgRef.current?.close();
        }}
      >
        <div className="pv-pixdlg-in">
          <div className="pv-pixdlg-head">
            <h2 id={`${uid}-h`} className="pv-pixdlg-h">
              Apoiar com Pix
            </h2>
            <button type="button" className="pv-pixdlg-x" onClick={() => dlgRef.current?.close()} aria-label="Fechar">
              <IconClose />
            </button>
          </div>
          <p id={`${uid}-d`} className="pv-pixdlg-lede">
            Sua mensagem (até {PIX_TEXT_MAX} caracteres) aparece em destaque no chat e na tela cheia; quanto maior o valor, mais tempo ela fica em destaque.
          </p>
          <a className="pv-pixdlg-open" href={LIVEPIX_URL} target="_blank" rel="noopener">
            Abrir {LIVEPIX_LABEL}
            <IconOut />
            <span className="sr-only"> (abre em nova aba)</span>
          </a>
          <figure className="pv-pixdlg-qr">
            <img src={LIVEPIX_QR} width={200} height={200} alt={`QR Code do Pix: ${LIVEPIX_LABEL}`} />
            <figcaption>
              <span className="pv-pixdlg-qr-wide">Leia com a câmera do celular (não com o app do banco)</span>
              <span className="pv-pixdlg-qr-narrow">Ou leia de outro aparelho com a câmera (não com o app do banco)</span>
            </figcaption>
          </figure>
          <table className="pv-pixdlg-tiers">
            <caption className="sr-only">Tempo em destaque por valor</caption>
            <thead>
              <tr>
                <th scope="col">Valor</th>
                <th scope="col">Destaque</th>
              </tr>
            </thead>
            <tbody>
              {PIX_TIERS.map((t) => (
                <tr key={t.min}>
                  <td>{pixTierRange(t)}</td>
                  <td className="pv-num">{pixTierHold(t)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </dialog>
    </>
  );
}
