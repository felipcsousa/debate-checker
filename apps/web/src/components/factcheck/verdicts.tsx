import Link from "next/link";
import type { ReactNode } from "react";
import { VERDICT_LABEL, type Verdict } from "@debate/shared";
import { VERDICT_ORDER } from "@/lib/format";
import { IconApprox, IconBang, IconCheck, IconHelp, IconX } from "@/components/public/ui";

/** Glifo desenhado de cada veredito (o mesmo do selo). Mapa local: o VERDICT_ICON mora num módulo client e não indexa em server components. */
const GLYPH: Record<Verdict, (p: { size?: number; className?: string }) => ReactNode> = {
  verdadeiro: IconCheck,
  falso: IconX,
  impreciso: IconApprox,
  enganoso: IconBang,
  sem_dados: IconHelp,
};

export function VerdictGlyph({ verdict, size = 14, className }: { verdict: Verdict; size?: number; className?: string }) {
  const Icon = GLYPH[verdict];
  return <Icon size={size} className={className} />;
}

type BarProps = {
  counts: Record<Verdict, number>;
  total: number;
  /** destino de cada veredito (a barra e a legenda viram atalhos de filtro); sem isso, só leitura */
  hrefFor?: (v: Verdict) => string;
  /** veredito atualmente filtrado: os demais ficam esmaecidos */
  active?: Verdict;
  size?: "md" | "sm";
  /** sem legenda de números (a linha que embute a barra mostra os seus) */
  bare?: boolean;
};

/**
 * Barra empilhada: o comprimento de cada trecho é a quantidade de checagens daquele veredito (flex-grow = contagem).
 * A legenda embaixo traz rótulo, glifo e número, então o veredito nunca depende só da cor.
 */
export function VerdictBar({ counts, total, hrefFor, active, size = "md", bare = false }: BarProps) {
  const present = VERDICT_ORDER.filter((v) => counts[v] > 0);
  const summary = present.map((v) => `${counts[v]} ${VERDICT_LABEL[v].toLowerCase()}`).join(", ");
  return (
    <div className={`fc-vbar is-${size}`}>
      <div className="fc-vbar-track" role="img" aria-label={total > 0 ? `Checagens por veredito: ${summary}` : "Nenhuma checagem publicada"}>
        {present.map((v) => {
          const cls = `fc-vseg pv-v-${v}${active && active !== v ? " is-dim" : ""}`;
          const style = { flexGrow: counts[v] };
          return hrefFor ? (
            <Link key={v} href={hrefFor(v)} className={cls} style={style} tabIndex={-1} aria-hidden="true" />
          ) : (
            <span key={v} className={cls} style={style} />
          );
        })}
      </div>
      {!bare && (
        <ul className="fc-vlegend">
          {VERDICT_ORDER.map((v) => {
            const n = counts[v];
            const body = (
              <>
                <b className="pv-tabular">{n}</b>
                <span>
                  <VerdictGlyph verdict={v} size={12} />
                  {VERDICT_LABEL[v]}
                </span>
              </>
            );
            const cls = `pv-v-${v}${n === 0 ? " is-zero" : ""}${active === v ? " is-active" : ""}${active && active !== v ? " is-dim" : ""}`;
            return (
              <li key={v} className={cls}>
                {hrefFor && n > 0 ? (
                  <Link href={hrefFor(v)} aria-current={active === v ? "true" : undefined} aria-label={`${n} ${VERDICT_LABEL[v]}${active === v ? " (filtro ativo)" : ""}`}>
                    {body}
                  </Link>
                ) : (
                  <div aria-label={`${n} ${VERDICT_LABEL[v]}`}>{body}</div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

/** Contagem em linha ("2 Falso · 1 Impreciso") para as linhas densas; só os vereditos que existem. */
export function CountsInline({ counts }: { counts: Record<Verdict, number> }) {
  const present = VERDICT_ORDER.filter((v) => counts[v] > 0);
  if (present.length === 0) return <p className="fc-dim fc-inline-counts">Nenhuma checagem publicada ainda</p>;
  return (
    <ul className="fc-inline-counts">
      {present.map((v) => (
        <li key={v} className={`pv-v-${v}`}>
          <i aria-hidden="true" />
          <b className="pv-tabular">{counts[v]}</b> {VERDICT_LABEL[v]}
        </li>
      ))}
    </ul>
  );
}
