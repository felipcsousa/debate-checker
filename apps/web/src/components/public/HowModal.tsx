"use client";

import { useEffect, useRef } from "react";
import { VERDICT_LABEL } from "@debate/shared";
import { VERDICT_HELP, VERDICT_ORDER } from "@/lib/format";
import { METRICS } from "@/lib/score";
import { AI_NOTICE } from "../Shared";
import { IconClose, VerdictSeal } from "./ui";

export function HowModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const opener = useRef<Element | null>(null);

  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) {
      opener.current = document.activeElement;
      try {
        d.showModal();
      } catch {
        d.setAttribute("open", "");
      }
    } else if (!open && d.open) {
      d.close();
    }
  }, [open]);

  return (
    <dialog
      ref={ref}
      className="pv-modal"
      aria-labelledby="pv-how-title"
      onClose={() => {
        onClose();
        (opener.current as HTMLElement | null)?.focus?.();
      }}
      onClick={(e) => {
        // Clique no fundo (fora da caixa) fecha.
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="pv-modal-box">
        <header>
          <h2 id="pv-how-title">Como calculamos o placar</h2>
          <button type="button" className="pv-iconbtn" onClick={onClose} aria-label="Fechar">
            <IconClose size={18} />
          </button>
        </header>
        <div className="pv-modal-body">
          <p>
            A nota do debate (0 a 100) é uma média ponderada de cinco métricas calculadas sobre o que cada candidato disse.
            Quando uma métrica ainda não tem dados, ela sai da conta e os pesos dos demais são reajustados. Nas métricas de
            falas, cada fala pesa pela duração (de 3 s a 60 s) e 60 s fictícios de nota 50 (de respeito, 100) puxam poucas
            falas para o meio. Na veracidade, três checagens fictícias de nota 50 fazem o mesmo, e vereditos com pouca
            confiança pesam menos.
          </p>
          <p>
            O peso da veracidade na nota cresce com o número de checagens: quem ainda não tem nenhuma aparece com 50, mas
            esse 50 não entra na nota, e substância e respostas diretas decidem. Promessas não são checáveis, então falar de propostas não
            é punido, mas também não rende nota neutra cheia.
          </p>
          <table className="pv-how-table">
            <caption className="sr-only">Métricas, pesos e como cada uma é calculada</caption>
            <thead>
              <tr>
                <th scope="col">Métrica</th>
                <th scope="col">Peso</th>
                <th scope="col">O que mede</th>
              </tr>
            </thead>
            <tbody>
              {METRICS.map((m) => (
                <tr key={m.key}>
                  <th scope="row">{m.label}</th>
                  <td className="pv-tabular">{m.weight}</td>
                  <td>{m.help}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p>
            Contam só falas já avaliadas e checagens concluídas, sem as ocultadas pela equipe nem as que deram erro. Quem repete
            uma afirmação falsa ou enganosa que ele mesmo já fez é penalizado de novo; repetir uma afirmação verdadeira não
            soma. Repetir a afirmação de outro candidato conta para quem repetiu. Se o falante de um trecho for corrigido, o
            placar se recalcula. O tempo de fala soma todas as falas do candidato, avaliadas ou não.
          </p>
          <p>
            A manchete só aponta um líder quando os dois primeiros têm ao menos 3 falas avaliadas. Diferença pequena é empate
            técnico: menos de 3 pontos, ou mais quando há poucas falas (10 dividido pela raiz do número de falas do que tem
            menos).
          </p>
          <h3>Vereditos das checagens</h3>
          <ul className="pv-how-verdicts">
            {VERDICT_ORDER.map((v) => (
              <li key={v}>
                <VerdictSeal verdict={v} size="sm" />
                <span className="sr-only">{VERDICT_LABEL[v]}.</span>
                <span>{VERDICT_HELP[v]}</span>
              </li>
            ))}
          </ul>
          <p className="pv-how-ai">{AI_NOTICE} O placar é uma leitura automática e não representa a opinião de ninguém.</p>
          <p className="pv-how-credits">
            Fotos dos candidatos via Wikimedia Commons: Lula, por Palácio do Planalto (
            <a href="https://creativecommons.org/licenses/by/2.0/deed.pt-br" target="_blank" rel="noopener noreferrer">
              CC BY 2.0
            </a>
            ); Flávio Bolsonaro, por Agência Senado (uso livre com atribuição).
          </p>
        </div>
      </div>
    </dialog>
  );
}
