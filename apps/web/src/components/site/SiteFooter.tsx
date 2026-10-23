import Link from "next/link";
import type { ReactNode } from "react";

const DEFAULT_AI_NOTE =
  "Transcrição, notas e checagens dos debates são geradas automaticamente por IA e podem conter erros. As checagens das redes são decididas pela redação.";

/** Rodapé único do site público: marca, navegação, aviso sobre IA e o endereço. Componente de servidor. */
export function SiteFooter({ aiNote }: { aiNote?: ReactNode }) {
  return (
    <footer className="st-foot">
      <div className="st-foot-in">
        <div className="st-foot-top">
          <p className="st-foot-brand">
            <span className="pv-brand-mark" aria-hidden="true">
              <i />
            </span>
            <span>Checagem ao vivo</span>
          </p>
          <nav className="st-foot-nav" aria-label="Rodapé">
            <div className="st-foot-col">
              <h2 className="st-foot-h">Acompanhar</h2>
              <ul>
                <li>
                  <Link href="/">Debates</Link>
                </li>
                <li>
                  <Link href="/checagens">Checagens</Link>
                </li>
                <li>
                  <Link href="/candidatos">Candidatos</Link>
                </li>
              </ul>
            </div>
            <div className="st-foot-col">
              <h2 className="st-foot-h">Como funciona</h2>
              <ul>
                <li>
                  <Link href="/metodologia">Metodologia</Link>
                </li>
                <li>
                  <Link href="/metodologia#correcoes">Correções</Link>
                </li>
                <li>
                  <Link href="/metodologia#imparcialidade">Imparcialidade</Link>
                </li>
              </ul>
            </div>
          </nav>
        </div>
        <p className="st-foot-ai" role="note">
          <span className="st-ai-tag" aria-hidden="true">
            IA
          </span>
          <span>{aiNote ?? DEFAULT_AI_NOTE}</span>
        </p>
        <p className="st-foot-fine">debates.cc</p>
      </div>
    </footer>
  );
}
