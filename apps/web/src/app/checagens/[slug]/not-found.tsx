import Link from "next/link";
import { FactCheckShell } from "@/components/factcheck/FactCheckShell";

export default function FactCheckNotFound() {
  return (
    <FactCheckShell current="checagens">
      <div className="hm-wrap fc-wrap">
        <header className="fc-pagehead">
          <h1 className="fc-h1">Checagem não encontrada</h1>
          <p className="fc-lede">O endereço pode estar incorreto, ou a checagem ainda não foi publicada. Estes caminhos levam ao que está no ar.</p>
          <p className="fc-empty-actions">
            <Link href="/checagens" className="fc-btn is-primary">
              Checagens
            </Link>
            <Link href="/candidatos" className="fc-btn">
              Candidatos
            </Link>
            <Link href="/" className="fc-btn">
              Debates
            </Link>
          </p>
        </header>
      </div>
    </FactCheckShell>
  );
}
