import Link from "next/link";
import { SiteFooter } from "@/components/site/SiteFooter";
import { SiteHeader } from "@/components/site/SiteHeader";
import { sans, serif } from "@/components/site/fonts";
// O 404 renderiza fora do layout do grupo (public): importa o mínimo para ficar estilizado.
import "@/styles/public/tokens.css";
import "@/styles/public/base.css";
import "@/styles/public/site.css";

export default function NotFound() {
  return (
    <div className={`${serif.variable} ${sans.variable} pv-fonts`}>
      <div className="pv st-nf">
        <SiteHeader />
        <main className="st-nf-main">
          <p className="st-nf-code" aria-hidden="true">
            404
          </p>
          <h1 className="st-nf-title">Esta página não foi encontrada</h1>
          <p className="st-nf-text">O endereço pode estar incorreto ou o debate ou a checagem foi removido. Volte para a lista e procure por lá.</p>
          <div className="st-nf-actions">
            <Link className="st-btn st-btn-primary" href="/">
              Ver os debates
            </Link>
            <Link className="st-btn" href="/checagens">
              Ver as checagens
            </Link>
          </div>
        </main>
        <SiteFooter />
      </div>
    </div>
  );
}
