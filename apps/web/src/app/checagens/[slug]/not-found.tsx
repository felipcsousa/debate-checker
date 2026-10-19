import Link from "next/link";
import { FactCheckShell } from "@/components/factcheck/FactCheckShell";

export default function FactCheckNotFound() {
  return (
    <FactCheckShell>
      <div className="hm-wrap fc-wrap">
        <header className="fc-pagehead">
          <p className="hm-kicker">404</p>
          <h1 className="fc-h1">Checagem não encontrada</h1>
          <p className="fc-lede">
            O endereço pode estar incorreto, ou a checagem ainda não foi publicada. <Link href="/checagens">Ver as checagens publicadas</Link>.
          </p>
        </header>
      </div>
    </FactCheckShell>
  );
}
