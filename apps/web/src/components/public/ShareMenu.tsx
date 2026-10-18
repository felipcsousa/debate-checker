"use client";

import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import {
  NETWORK_LABEL,
  canNativeShare,
  copyShare,
  shareImage,
  shareOrCopy,
  shareToNetwork,
  warmImage,
  type ShareNetwork,
  type SharePayload,
} from "@/lib/share";
import { IconFacebook, IconImage, IconLink, IconTelegram, IconWhatsApp, IconXMark } from "./ui";

const NETWORK_ICON: Record<ShareNetwork, (p: { size?: number }) => ReactNode> = {
  whatsapp: IconWhatsApp,
  x: IconXMark,
  telegram: IconTelegram,
  facebook: IconFacebook,
};
const NETWORKS: ShareNetwork[] = ["whatsapp", "x", "telegram", "facebook"];

const MENU_W = 232;

/**
 * Botão "Compartilhar". No celular com Web Share abre a planilha nativa; no desktop abre um
 * menu com as redes, "Copiar link" e, quando o conteúdo tem imagem vertical, "Imagem para stories".
 * O menu é desenhado num portal (posição fixa) para não ser cortado por cartões com overflow/contain.
 */
export function ShareMenu({
  getPayload,
  image = false,
  className,
  ariaLabel,
  title,
  children,
}: {
  /** Montado só no clique: depende de window.location, que não existe na renderização no servidor. */
  getPayload: () => SharePayload;
  /** O conteúdo tem imagem vertical (item "Imagem para stories"). */
  image?: boolean;
  className: string;
  ariaLabel: string;
  title?: string;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  const btn = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const id = useId();

  const close = useCallback((refocus = false) => {
    setOpen(false);
    if (refocus) btn.current?.focus();
  }, []);

  const onClick = () => {
    if (canNativeShare()) {
      try {
        void shareOrCopy(getPayload());
      } catch {
        /* compartilhar nunca pode derrubar a página */
      }
      return;
    }
    if (open) {
      close();
      return;
    }
    // Imagem para stories: começa a baixar já (no iOS o clique não pode esperar o download).
    if (image) {
      try {
        warmImage(getPayload());
      } catch {
        /* sem aquecimento */
      }
    }
    setPos(null);
    setOpen(true);
  };

  // Abaixo do botão, alinhado à direita dele; sem espaço embaixo, abre para cima (altura real do menu).
  const place = useCallback(() => {
    const b = btn.current;
    if (!b) return;
    try {
      const r = b.getBoundingClientRect();
      const h = menu.current?.offsetHeight ?? 280;
      const left = Math.max(8, Math.min(r.right - MENU_W, window.innerWidth - MENU_W - 8));
      const below = r.bottom + 6;
      const above = r.top - 6 - h;
      const top = below + h <= window.innerHeight - 8 || above < 8 ? below : above;
      setPos((p) => (p && p.left === left && p.top === top ? p : { left, top }));
    } catch {
      setPos({ left: 8, top: 64 });
    }
  }, []);
  useLayoutEffect(() => {
    if (open) place();
  }, [open, place]);

  useEffect(() => {
    if (!open) return;
    menu.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus({ preventScroll: true });
    const width = window.innerWidth;
    const onDown = (e: PointerEvent) => {
      const t = e.target as Node;
      if (menu.current?.contains(t) || btn.current?.contains(t)) return;
      close();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        close(true);
      } else if (e.key === "Tab") {
        // sem preventDefault: o foco volta ao botão e o Tab segue dali
        close(true);
      }
    };
    // Rolagem: acompanha o botão; só fecha se ele saiu da tela.
    const onScroll = () => {
      try {
        const r = btn.current?.getBoundingClientRect();
        if (!r || r.bottom < 0 || r.top > window.innerHeight) close();
        else place();
      } catch {
        close();
      }
    };
    // Resize: só fecha se a largura mudou (a barra de endereços do celular muda só a altura).
    const onResize = () => {
      if (window.innerWidth !== width) close();
      else place();
    };
    document.addEventListener("pointerdown", onDown);
    document.addEventListener("keydown", onKey);
    window.addEventListener("scroll", onScroll, true);
    window.addEventListener("resize", onResize);
    return () => {
      document.removeEventListener("pointerdown", onDown);
      document.removeEventListener("keydown", onKey);
      window.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("resize", onResize);
    };
  }, [open, close, place]);

  const onMenuKey = (e: ReactKeyboardEvent) => {
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp" && e.key !== "Home" && e.key !== "End") return;
    const items = Array.from(menu.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? []);
    if (items.length === 0) return;
    e.preventDefault();
    const cur = items.indexOf(document.activeElement as HTMLElement);
    const next =
      e.key === "Home" ? 0 : e.key === "End" ? items.length - 1 : e.key === "ArrowDown" ? (cur + 1) % items.length : (cur - 1 + items.length) % items.length;
    items[next].focus({ preventScroll: true });
  };

  const warm = () => {
    try {
      warmImage(getPayload());
    } catch {
      /* sem aquecimento */
    }
  };

  // A ação roda primeiro (precisa do toque ainda "ativo"); depois o menu fecha e o foco volta ao botão.
  const pick = (fn: () => void) => () => {
    try {
      fn();
    } catch {
      /* compartilhar nunca pode derrubar a página */
    }
    close(true);
  };

  // Portal dentro da raiz .pv (herda as variáveis de tema); sem ela, no body.
  const host = open ? ((btn.current?.closest(".pv") as HTMLElement | null) ?? document.body) : null;

  return (
    <>
      <button
        ref={btn}
        type="button"
        className={className}
        onClick={onClick}
        aria-label={ariaLabel}
        title={title}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
      >
        {children}
      </button>
      {open && host
        ? createPortal(
            <div ref={menu} id={id} role="menu" aria-label="Compartilhar" className="pv-sharemenu" style={{ left: pos?.left ?? 0, top: pos?.top ?? 0, width: MENU_W, visibility: pos ? "visible" : "hidden" }} onKeyDown={onMenuKey}>
              {NETWORKS.map((n) => {
                const Icon = NETWORK_ICON[n];
                return (
                  <button key={n} type="button" role="menuitem" className="pv-sharemenu-item" onClick={pick(() => shareToNetwork(n, getPayload()))}>
                    <Icon size={17} />
                    {NETWORK_LABEL[n]}
                  </button>
                );
              })}
              <button type="button" role="menuitem" className="pv-sharemenu-item" onClick={pick(() => void copyShare(getPayload()))}>
                <IconLink size={17} />
                Copiar link
              </button>
              {image && (
                <button type="button" role="menuitem" className="pv-sharemenu-item" onClick={pick(() => void shareImage(getPayload()))} onPointerEnter={warm} onFocus={warm}>
                  <IconImage size={17} />
                  Imagem para stories
                </button>
              )}
            </div>,
            host,
          )
        : null}
    </>
  );
}

/** Atalho do WhatsApp: abre a conversa já com o texto e o link (principal canal de divulgação). */
export function WhatsAppButton({ getPayload, className = "pv-claim-share pv-share-wa" }: { getPayload: () => SharePayload; className?: string }) {
  return (
    <button
      type="button"
      className={className}
      aria-label="Enviar pelo WhatsApp"
      onClick={() => {
        try {
          shareToNetwork("whatsapp", getPayload());
        } catch {
          /* compartilhar nunca pode derrubar a página */
        }
      }}
    >
      <IconWhatsApp size={14} />
      <span>WhatsApp</span>
    </button>
  );
}

/** Gera a imagem vertical da checagem e compartilha/baixa (no toque, caminho direto fora do menu). */
export function ImageShareButton({ getPayload, className = "pv-claim-share pv-share-img" }: { getPayload: () => SharePayload; className?: string }) {
  // Pré-aquece o PNG ao tocar/focar: no iOS o clique não pode esperar o download.
  const warm = () => {
    try {
      warmImage(getPayload());
    } catch {
      /* sem aquecimento */
    }
  };
  return (
    <button
      type="button"
      className={className}
      aria-label="Compartilhar imagem para stories"
      title="Imagem para stories"
      onPointerEnter={warm}
      onTouchStart={warm}
      onFocus={warm}
      onClick={() => {
        try {
          void shareImage(getPayload());
        } catch {
          /* compartilhar nunca pode derrubar a página */
        }
      }}
    >
      <IconImage size={14} />
      <span className="pv-share-img-label">Imagem</span>
    </button>
  );
}
