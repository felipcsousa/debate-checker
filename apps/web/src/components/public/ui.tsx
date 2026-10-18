"use client";

import { memo, useState, type CSSProperties, type ReactNode } from "react";
import { VERDICT_LABEL, type Candidate, type Verdict } from "@debate/shared";
import { initials, readableOn } from "@/lib/color";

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

export const VERDICT_ICON: Record<Verdict, (p: IconProps) => ReactNode> = {
  verdadeiro: IconCheck,
  falso: IconX,
  impreciso: IconApprox,
  enganoso: IconBang,
  sem_dados: IconHelp,
};

/* ------------------------------- componentes -------------------------------- */

/** Fundos de referência dos dois temas (espelham --pv-bg no CSS). */
export const BG_LIGHT = "#ffffff";
export const BG_DARK = "#131312";

/**
 * Variáveis de cor de um candidato: a cor original (filetes, marcadores) e versões
 * legíveis como texto em cada tema. O CSS escolhe --cand-ink pelo tema (classe pv-cv).
 */
export function candVars(c: Candidate): CSSProperties {
  return { "--cand": c.color, "--cand-l": readableOn(c.color, BG_LIGHT), "--cand-d": readableOn(c.color, BG_DARK) } as CSSProperties;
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
  const photo = candidate.photo_url && /^https:\/\//i.test(candidate.photo_url) ? candidate.photo_url : null;
  const showPhoto = photo && broken !== photo;
  const style: CSSProperties = {
    ...candVars(candidate),
    width: size,
    height: size,
    fontSize: Math.round(size * 0.36),
  };
  return (
    <span className="pv-avatar pv-cv" style={style} aria-hidden="true">
      {showPhoto ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={photo} alt="" width={size} height={size} loading="lazy" referrerPolicy="no-referrer" onError={() => setBroken(photo)} />
      ) : (
        initials(candidate.name)
      )}
    </span>
  );
});

export function TimeChip({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <button type="button" className="pv-time" onClick={onClick} aria-label={`Assistir a partir de ${label}`}>
      <IconPlay size={9} />
      <span>{label}</span>
    </button>
  );
}

export function fmtPct(n: number | null): string {
  return n == null ? "—" : String(Math.round(n));
}
