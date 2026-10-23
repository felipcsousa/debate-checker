import Link from "next/link";
import { FactCheckShell } from "@/components/factcheck/FactCheckShell";

export default function CandidateNotFound() {
  return (
    <FactCheckShell current="candidatos">
      <div className="hm-wrap fc-wrap">
        <header className="fc-pagehead">
          <h1 className="fc-h1">Candidato não encontrado</h1>
          <p className="fc-lede">O endereço pode estar incorreto. Veja quem tem checagens publicadas ou volte ao que está no ar.</p>
          <p className="fc-empty-actions">
            <Link href="/candidatos" className="fc-btn is-primary">
              Candidatos
            </Link>
            <Link href="/checagens" className="fc-btn">
              Checagens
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
