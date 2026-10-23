"use client";

import { useEffect, useRef } from "react";
import { VERDICT_LABEL } from "@debate/shared";
import { VERDICT_HELP, VERDICT_ORDER } from "@/lib/format";
import { METRICS } from "@/lib/score";
import { METRICS_V2 } from "@/lib/score-v2";
import { AI_NOTICE } from "../Shared";
import { IconClose, VerdictSeal } from "./ui";

export function HowModal({
  open,
  onClose,
  version = "1",
  versions = false,
}: {
  open: boolean;
  onClose: () => void;
  version?: "1" | "2";
  /** o debate tem as duas versões à escolha (seletor): só então o título distingue "revisado" */
  versions?: boolean;
}) {
  const v2 = version === "2";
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
          <h2 id="pv-how-title">{v2 && versions ? "Como calculamos o placar revisado" : "Como calculamos o placar"}</h2>
          <button type="button" className="pv-iconbtn" onClick={onClose} aria-label="Fechar">
            <IconClose size={18} />
          </button>
        </header>
        <div className="pv-modal-body">
          {v2 ? (
            <>
              <p>
                {versions ? "A versão revisada lê" : "O placar lê"} o debate por <b>turnos</b>: tudo o que o candidato disse em resposta a uma pergunta, até a
                vez passar, recebe uma nota só. A nota do debate (0 a 100) é uma média ponderada de seis métricas. Quando uma
                métrica ainda não tem dados, ela sai da conta e os pesos dos demais são reajustados. Cada turno pesa pela
                duração (de 5 s a 180 s) e 20 s fictícios de nota 50 (de respeito, 100) puxam poucos turnos para o meio.
              </p>
              <table className="pv-how-table">
                <caption className="sr-only">Métricas, pesos e como cada uma é calculada na versão revisada</caption>
                <thead>
                  <tr>
                    <th scope="col">Métrica</th>
                    <th scope="col">Peso</th>
                    <th scope="col">O que mede</th>
                  </tr>
                </thead>
                <tbody>
                  {METRICS_V2.map((m) => (
                    <tr key={m.key}>
                      <th scope="row">{m.label}</th>
                      <td className="pv-tabular">{m.weight}</td>
                      <td>{m.help}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <h3>Rubrica de evasão</h3>
              <p>Cada turno com pergunta recebe uma nota de evasão, de 0 a 10, que mede o quanto o candidato fugiu do assunto:</p>
              <ul className="pv-how-list">
                <li>
                  <b>0 a 2</b>: responde logo e direto.
                </li>
                <li>
                  <b>3 a 5</b>: responde, mas depois de desviar, ou só em parte.
                </li>
                <li>
                  <b>6 a 8</b>: fala de outro assunto e toca na pergunta só de passagem.
                </li>
                <li>
                  <b>9 e 10</b>: não toca na pergunta.
                </li>
              </ul>
              <p>
                Quando há evasão, a análise diz o tipo (contra-ataque, adiamento, troca de tema ou generalidade) e mostra o
                trecho que responde à pergunta. A pergunta é a de quem conduz o debate (mediador, jornalista ou eleitor), mesmo na réplica e na tréplica;
                avisos de tempo não contam. Num confronto direto, vale a provocação do adversário, e um turno sem pergunta
                (como as considerações finais) não entra em respostas diretas.
              </p>
              <h3>Propostas</h3>
              <p>
                Cada proposta ou promessa ganha de 0 a 4 pontos, um para cada coisa que ela diz: <b>o quê</b> (específico),{" "}
                <b>quanto</b> (valor ou meta), <b>como</b> (ou de onde vem o dinheiro) e <b>até quando</b> (prazo). Promessas
                não são checáveis, então a nota mede o quanto cada uma é concreta. A média entra com 2 propostas fictícias de
                nota 50, e o peso cresce com o número de propostas; quem não fez nenhuma fica sem esta nota, sem punição.
              </p>
              <h3>Checagens revisadas</h3>
              <p>
                As checagens passaram por uma segunda leitura. Afirmações compostas são divididas em fatos, a explicação precisa
                sustentar o veredito, afirmações parecidas da mesma fala não podem se contradizer e um veredito falso ou
                enganoso sem fonte vira “sem dados”. Na veracidade vale o veredito revisado (e a confiança dele); os cartões
                com veredito diferente da versão ao vivo levam o selo “revisado” e o motivo da mudança. Checagens editadas pela
                redação continuam como a redação deixou.
              </p>
              <p>
                A veracidade segue a regra da versão ao vivo: média dos vereditos com 3 checagens fictícias de nota 50, peso
                que cresce com o número de checagens e repetição de afirmação falsa ou enganosa do próprio candidato contando
                de novo. O tempo de fala soma todas as falas do candidato.
              </p>
              <p>
                A manchete só aponta um líder quando os dois primeiros colocados têm ao menos 3 turnos avaliados. Diferença pequena é
                empate técnico: menos de 3 pontos, ou mais quando há poucos turnos (10 dividido pela raiz do número de turnos
                do que tem menos).
              </p>
            </>
          ) : (
            <>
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
                A manchete só aponta um líder quando os dois primeiros colocados têm ao menos 3 falas avaliadas. Diferença pequena é empate
                técnico: menos de 3 pontos, ou mais quando há poucas falas (10 dividido pela raiz do número de falas do que tem
                menos).
              </p>
            </>
          )}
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
          <p className="pv-how-more">
            <a className="pv-link" href="/metodologia#placar">
              Metodologia completa
            </a>
          </p>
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
