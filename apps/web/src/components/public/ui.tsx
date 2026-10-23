"use client";

import { createContext, memo, useContext, useState, type CSSProperties, type ReactNode } from "react";
import { VERDICT_LABEL, type Candidate, type Verdict } from "@debate/shared";
import { initials, onColor, readableOn } from "@/lib/color";
import { validPhotoUrl } from "@/lib/photo";

/* ---------------------------- ícones (traço único) ---------------------------- */

type IconProps = { size?: number; className?: string };

function Svg({ size = 16, className, children, fill = false }: IconProps & { children: ReactNode; fill?: boolean }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill={fill ? "currentColor" : "none"}
      stroke={fill ? "none" : "currentColor"}
      strokeWidth="2.2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
      className={className}
    >
      {children}
    </svg>
  );
}

export const IconPlay = (p: IconProps) => (
  <Svg {...p} fill>
    <path d="M8 5.5v13a1 1 0 0 0 1.5.86l10.5-6.5a1 1 0 0 0 0-1.72L9.5 4.64A1 1 0 0 0 8 5.5Z" />
  </Svg>
);
export const IconCheck = (p: IconProps) => (
  <Svg {...p}>
    <path d="m5 12.5 4.5 4.5L19 7.5" />
  </Svg>
);
export const IconX = (p: IconProps) => (
  <Svg {...p}>
    <path d="M6.5 6.5 17.5 17.5M17.5 6.5 6.5 17.5" />
  </Svg>
);
export const IconApprox = (p: IconProps) => (
  <Svg {...p}>
    <path d="M4.5 9.5c2.5-3 4.5 3 7.5 0s5 3 7.5 0M4.5 16c2.5-3 4.5 3 7.5 0s5 3 7.5 0" />
  </Svg>
);
export const IconBang = (p: IconProps) => (
  <Svg {...p}>
    <path d="M12 5v9M12 19v.01" />
  </Svg>
);
export const IconHelp = (p: IconProps) => (
  <Svg {...p}>
    <path d="M9 9.2a3 3 0 1 1 4.4 2.6c-.9.5-1.4 1.1-1.4 2.2M12 18.5v.01" />
  </Svg>
);
export const IconInfo = (p: IconProps) => (
  <Svg {...p}>
    <circle cx="12" cy="12" r="9" />
    <path d="M12 11v5.5M12 7.8v.01" />
  </Svg>
);
export const IconArrowUp = (p: IconProps) => (
  <Svg {...p}>
    <path d="M12 19V5M6 11l6-6 6 6" />
  </Svg>
);
export const IconExternal = (p: IconProps) => (
  <Svg {...p}>
    <path d="M14 5h5v5M19 5l-8 8M18 14v4a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h4" />
  </Svg>
);
export const IconChevron = (p: IconProps) => (
  <Svg {...p}>
    <path d="m9 6 6 6-6 6" />
  </Svg>
);
export const IconWarn = (p: IconProps) => (
  <Svg {...p}>
    <path d="M12 4 3 19.5h18L12 4ZM12 10v4.5M12 17.2v.01" />
  </Svg>
);
export const IconRepeat = (p: IconProps) => (
  <Svg {...p}>
    <path d="M17 3.5 20.5 7 17 10.5M3.5 11V9.5A2.5 2.5 0 0 1 6 7h14.5M7 20.5 3.5 17 7 13.5M20.5 13v1.5A2.5 2.5 0 0 1 18 17H3.5" />
  </Svg>
);
export const IconClose = IconX;
export const IconShare = (p: IconProps) => (
  <Svg {...p}>
    <path d="M12 3.5v11M7.5 8 12 3.5 16.5 8M5 12.5v6a1.5 1.5 0 0 0 1.5 1.5h11a1.5 1.5 0 0 0 1.5-1.5v-6" />
  </Svg>
);
export const IconExpand = (p: IconProps) => (
  <Svg {...p}>
    <path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5" />
  </Svg>
);
export const IconContract = (p: IconProps) => (
  <Svg {...p}>
    <path d="M9 4v5H4M15 4v5h5M9 20v-5H4M15 20v-5h5" />
  </Svg>
);
export const IconWhatsApp = (p: IconProps) => (
  <Svg {...p}>
    <path d="M3.5 20.5 5 16A8.5 8.5 0 1 1 8.2 19z" />
    <path d="M9.2 8.6c0 3 2.9 5.9 6 6.2l1.2-1.3-1.8-1-.9.7c-.9-.4-1.8-1.2-2.2-2.2l.7-.9-1-1.8z" />
  </Svg>
);
export const IconImage = (p: IconProps) => (
  <Svg {...p}>
    <rect x="3.5" y="4" width="17" height="16" rx="2.5" />
    <circle cx="9" cy="9.5" r="1.6" />
    <path d="m4 18 5-5 3.5 3.5L15.5 14 20 18.5" />
  </Svg>
);
export const IconLink = (p: IconProps) => (
  <Svg {...p}>
    <path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3A4 4 0 0 0 11 18.7l1-1" />
  </Svg>
);
export const IconXMark = (p: IconProps) => (
  <Svg {...p}>
    <path d="M4.5 4.5 19.5 19.5M19.5 4.5 4.5 19.5" />
  </Svg>
);
export const IconTelegram = (p: IconProps) => (
  <Svg {...p}>
    <path d="M21 4 3 11l5.5 2L10 19l3-3.5 4.5 3.5z" />
    <path d="m8.5 13 8-6" />
  </Svg>
);
export const IconFacebook = (p: IconProps) => (
  <Svg {...p}>
    <path d="M15.5 3.5h-2.2A3.8 3.8 0 0 0 9.5 7.3V10H7v3.5h2.5V21h3.5v-7.5h2.6l.6-3.5H13V7.6c0-.6.4-1.1 1.1-1.1h1.4z" />
  </Svg>
);
export const IconEye = (p: IconProps) => (
  <Svg {...p}>
    <path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12Z" />
    <circle cx="12" cy="12" r="2.8" />
  </Svg>
);
export const IconPin = (p: IconProps) => (
  <Svg {...p}>
    <path d="M9 4h6M10 4v5.5L7 13h10l-3-3.5V4M12 13v7" />
  </Svg>
);
export const IconLive = (p: IconProps) => (
  <Svg {...p}>
    <path d="M5 12h9M10 7l5 5-5 5M19 6v12" />
  </Svg>
);
export const IconMenu = (p: IconProps) => (
  <Svg {...p}>
    <path d="M4 7h16M4 12h16M4 17h16" />
  </Svg>
);
export const IconPause = (p: IconProps) => (
  <Svg {...p}>
    <path d="M9 6v12M15 6v12" />
  </Svg>
);

export const VERDICT_ICON: Record<Verdict, (p: IconProps) => ReactNode> = {
  verdadeiro: IconCheck,
  falso: IconX,
  impreciso: IconApprox,
  enganoso: IconBang,
  sem_dados: IconHelp,
};

/* ------------------------------- componentes -------------------------------- */

/**
 * Fundos de referência dos dois temas, os de menor contraste com o texto colorido (tokens.css):
 * o fundo (--pv-bg) no claro e o módulo elevado (--pv-surface-2) no escuro.
 */
export const BG_LIGHT = "#f2f3f4";
export const BG_DARK = "#1e2022";

/**
 * Variáveis de cor de um candidato: a cor original (filetes, marcadores) e versões
 * legíveis como texto em cada tema. O CSS escolhe --cand-ink pelo tema (classe pv-cv).
 */
export function candVars(c: Candidate): CSSProperties {
  // 5:1 (não 4.5) deixa folga para as superfícies levemente tingidas com a cor do candidato.
  return {
    "--cand": c.color,
    "--cand-on": onColor(c.color, true),
    "--cand-l": readableOn(c.color, BG_LIGHT, 5),
    "--cand-d": readableOn(c.color, BG_DARK, 5),
  } as CSSProperties;
}

/** Rótulo curto do selo (o texto longo fica na legenda/metodologia). */
export const VERDICT_SHORT: Record<Verdict, string> = {
  verdadeiro: "Verdadeiro",
  falso: "Falso",
  impreciso: "Impreciso",
  enganoso: "Enganoso",
  sem_dados: "Sem dados",
};

export function VerdictSeal({ verdict, size = "md" }: { verdict: Verdict; size?: "sm" | "md" }) {
  const Icon = VERDICT_ICON[verdict];
  return (
    <span className={`pv-seal pv-v-${verdict} ${size === "sm" ? "is-sm" : ""}`} title={VERDICT_LABEL[verdict]}>
      <Icon size={size === "sm" ? 11 : 12} className="pv-seal-ico" />
      <span>{VERDICT_SHORT[verdict]}</span>
    </span>
  );
}

export const Avatar = memo(function Avatar({ candidate, size = 40 }: { candidate: Candidate; size?: number }) {
  // Se a foto falhar ao carregar, volta para as iniciais (sem quebrar o layout).
  const [broken, setBroken] = useState<string | null>(null);
  const photo = candidate.photo_url && validPhotoUrl(candidate.photo_url) ? candidate.photo_url : null;
  const showPhoto = photo && broken !== photo;
  // Tamanho por variável (não por width/height inline): o CSS pode reduzir o avatar sem !important.
  const style = {
    ...candVars(candidate),
    "--av": `${size}px`,
    "--av-fs": `${Math.round(size * 0.36)}px`,
  } as CSSProperties;
  return (
    <span className={`pv-avatar pv-cv ${showPhoto ? "has-photo" : ""}`} style={style} aria-hidden="true">
      {showPhoto ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={photo} alt="" width={size} height={size} loading="lazy" referrerPolicy="no-referrer" onError={() => setBroken(photo)} />
      ) : (
        initials(candidate.name)
      )}
    </span>
  );
});

/**
 * Bolinha na cor do candidato + nome em negrito (a cor vem de `--cand`, via candVars no pai).
 * `name` substitui o nome do candidato (ex.: mediador); `dot={false}` omite a bolinha.
 */
export function CandTag({ candidate, name = candidate?.name, dot = true }: { candidate: Candidate | null | undefined; name?: string; dot?: boolean }) {
  return (
    <>
      {dot && <i className="pv-dot" aria-hidden="true" />}
      <b>{name}</b>
    </>
  );
}

/** Falso no modo segunda tela: sem vídeo para pular, os horários viram texto. */
export const SeekableContext = createContext(true);

export function TimeChip({ label, onClick, quiet = false }: { label: string; onClick: () => void; quiet?: boolean }) {
  const seekable = useContext(SeekableContext);
  if (!seekable) return <span className={`pv-time is-static ${quiet ? "is-quiet" : ""}`}>{label}</span>;
  return (
    <button type="button" className={`pv-time ${quiet ? "is-quiet" : ""}`} onClick={onClick} aria-label={`Assistir a partir de ${label}`} title="Assistir este trecho">
      <IconPlay size={quiet ? 8 : 9} />
      <span>{label}</span>
    </button>
  );
}

/** Nome curto para rótulos apertados (filtros, abas): "Flávio Bolsonaro" → "Flávio". */
export function shortName(name: string): string {
  const t = name.trim();
  if (t.length <= 10) return t;
  return t.split(/\s+/)[0] ?? t;
}

export function fmtPct(n: number | null): string {
  return n == null ? "—" : String(Math.round(n));
}
