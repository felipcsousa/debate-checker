import Link from "next/link";
import { ThemeToggle } from "@/components/ThemeToggle";

export type SiteSection = "debates" | "checagens" | "candidatos" | "metodologia";

export const SITE_NAV: ReadonlyArray<{ id: SiteSection; label: string; href: string }> = [
  { id: "debates", label: "Debates", href: "/" },
  { id: "checagens", label: "Checagens", href: "/checagens" },
  { id: "candidatos", label: "Candidatos", href: "/candidatos" },
  { id: "metodologia", label: "Metodologia", href: "/metodologia" },
];

/**
 * Cabeçalho único do site público: marca, quatro seções, sinal de ao vivo (só quando há debate no ar)
 * e tema. Componente de servidor; o alternador de tema é o único cliente. Precisa estar dentro de uma raiz .pv.
 */
export function SiteHeader({ current, live }: { current?: SiteSection; live?: { slug: string; title: string } | null }) {
  return (
    <header className="st-head">
      <div className="st-head-in">
        <Link className="st-brand" href="/" aria-label="Checagem ao vivo: início">
          <span className="pv-brand-mark" aria-hidden="true">
            <i />
          </span>
          <span className="st-brand-text">Checagem ao vivo</span>
        </Link>
        <nav className="st-nav" aria-label="Seções do site">
          {SITE_NAV.map((n) => (
            <Link key={n.id} href={n.href} aria-current={current === n.id ? "page" : undefined}>
              {n.label}
            </Link>
          ))}
        </nav>
        {live ? (
          <Link className="st-live" href={`/d/${live.slug}`} title={live.title}>
            <span className="pv-live-dot" aria-hidden="true" />
            <span className="st-live-lbl">Ao vivo</span>
            <span className="st-live-title">
              <span aria-hidden="true">·</span> {live.title}
            </span>
          </Link>
        ) : null}
        <ThemeToggle className="pv-iconbtn pv-theme st-theme" />
      </div>
    </header>
  );
}
