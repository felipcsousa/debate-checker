import Link from "next/link";
import { FactCheckShell } from "@/components/factcheck/FactCheckShell";

export default function CandidateNotFound() {
  return (
    <FactCheckShell>
      <div className="hm-wrap fc-wrap">
        <header className="fc-pagehead">
          <p className="hm-kicker">404</p>
          <h1 className="fc-h1">Candidato não encontrado</h1>
          <p className="fc-lede">
            O endereço pode estar incorreto. <Link href="/checagens">Ver as checagens publicadas</Link>.
          </p>
        </header>
      </div>
    </FactCheckShell>
  );
}
