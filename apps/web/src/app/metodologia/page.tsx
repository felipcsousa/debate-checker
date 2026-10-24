import type { Metadata } from "next";
import Link from "next/link";
import { VERDICT_LABEL } from "@debate/shared";
import { FactCheckShell } from "@/components/factcheck/FactCheckShell";
import { VerdictSeal } from "@/components/public/ui";
import { RATING_BEST, RATING_WORST, VERDICT_RATING } from "@/lib/factchecks-public";
import { VERDICT_HELP, VERDICT_ORDER } from "@/lib/format";
import { getBaseUrl } from "@/lib/share-server";
import { METHOD_CHANGES, METRICS_V2 } from "@/lib/score-v2";
import "@/styles/public/method.css";
import { Toc, type TocItem } from "./Toc";

// Página estática: o texto só muda com um deploy.
export const dynamic = "force-static";

export async function generateMetadata(): Promise<Metadata> {
  const base = await getBaseUrl();
  const url = `${base}/metodologia`;
  const title = "Metodologia";
  const description =
    "Como acompanhamos os debates ao vivo, como a nota de cada candidato é calculada e como a redação checa as redes: rubrica, pesos, vereditos, correções e fontes.";
  return {
    title,
    description,
    alternates: { canonical: url },
    openGraph: { type: "website", url, title, description, siteName: "Checagem ao vivo", locale: "pt_BR" },
    twitter: { card: "summary_large_image", title, description },
  };
}

const TOC: TocItem[] = [
  { id: "debates", label: "Debates ao vivo" },
  { id: "placar", label: "O placar" },
  { id: "respostas", label: "Respostas diretas" },
  { id: "propostas", label: "Propostas" },
  { id: "checagens-debate", label: "Checagens no debate" },
  { id: "redes", label: "Checagens das redes" },
  { id: "vereditos", label: "Os vereditos" },
  { id: "correcoes", label: "Correções" },
  { id: "imparcialidade", label: "Imparcialidade" },
  { id: "fontes", label: "Fontes" },
  { id: "historico", label: "Histórico do método" },
];

const DEBATE_STEPS: { title: string; body: string }[] = [
  { title: "Transcrição", body: "O áudio da transmissão é transcrito em tempo real. Cada fala fica com a hora em que foi dita no vídeo." },
  {
    title: "Quem fala",
    body: "A IA identifica quem está falando: candidato, mediador, jornalista ou eleitor. Quem pergunta nunca é avaliado. O editor corrige quando a IA erra.",
  },
  {
    title: "Turnos",
    body: "Tudo o que um candidato diz em resposta a uma pergunta, do começo até a vez passar, forma um turno. Apartes curtos de outra pessoa não quebram o turno. O turno é avaliado quando termina, em geral até 1 ou 2 minutos depois.",
  },
  {
    title: "Avaliação do turno",
    body: "Cada turno recebe notas de respostas diretas, substância, clareza e respeito, e as propostas que ele contém são avaliadas uma a uma.",
  },
  {
    title: "Checagem das afirmações",
    body: "As afirmações que podem ser verificadas (números, datas, comparações, fatos) são separadas das opiniões e promessas e checadas com busca em fontes públicas.",
  },
  { title: "Revisão da checagem", body: "Cada checagem passa por uma segunda leitura automática antes de entrar na nota (detalhes abaixo)." },
];

// Faixas da rubrica de evasão (0 a 10). `span` é quantos pontos inteiros a faixa cobre, para a régua ser proporcional.
const EVASION: { range: string; span: number; text: string }[] = [
  { range: "0 a 2", span: 3, text: "Responde à pergunta logo no começo, de forma direta." },
  { range: "3 a 5", span: 3, text: "Responde, mas só depois de desviar, ou só em parte." },
  { range: "6 a 8", span: 3, text: "Fala de outro assunto e toca na pergunta só de passagem." },
  { range: "9 e 10", span: 2, text: "Não toca na pergunta: contra-ataca, adia ou faz campanha." },
];

const PROPOSAL_CRITERIA: { name: string; good: string; vague: string | null }[] = [
  { name: "O quê", good: "prontuário único no SUS", vague: "vou cuidar da saúde" },
  { name: "Quanto ou meta", good: "meio milhão de vagas", vague: "mais vagas" },
  { name: "Como (ou de onde vem o dinheiro)", good: "usando o espaço de R$ 200 bi", vague: "tem dinheiro" },
  { name: "Até quando", good: "até 2028", vague: null },
];

const NETWORK_STEPS: { title: string; body: string }[] = [
  {
    title: "Captura",
    body: "Os posts oficiais dos candidatos são coletados nas plataformas que permitem, e a redação envia o link das demais. Guardamos o texto, a transcrição do vídeo e uma cópia arquivada, para que a prova continue existindo mesmo se o post for editado ou apagado.",
  },
  {
    title: "Extração e triagem",
    body: "A IA separa as afirmações que podem ser verificadas (números, datas, comparações e fatos) e deixa de fora opinião e promessa. Cada afirmação recebe uma nota de checabilidade e de dano potencial.",
  },
  {
    title: "Memória de checagens",
    body: "Quando um candidato repete algo que já checamos, o novo post vira mais uma ocorrência da mesma checagem e o veredito publicado vale para ele. Todas as ocorrências aparecem na página, com o link do original e da cópia arquivada.",
  },
  {
    title: "Primeira checagem assistida por IA",
    body: "A IA pesquisa fontes, divide a afirmação em fatos menores e propõe um rascunho. O rascunho nunca é publicado sozinho.",
  },
  {
    title: "Redação, em duas etapas",
    body: "Um editor assume a checagem, escreve o veredito, a explicação e as fontes, e a envia para revisão. Outro editor, sempre uma pessoa diferente, aprova e publica ou devolve com observações. Todas as etapas ficam registradas.",
  },
  { title: "Publicação", body: "Cada checagem tem uma página própria, com marcação ClaimReview (schema.org), que buscadores e plataformas leem." },
];

const TOTAL_WEIGHT = METRICS_V2.reduce((s, m) => s + m.weight, 0);

export default function MetodologiaPage() {
  return (
    <FactCheckShell current="metodologia">
      <div className="hm-wrap mt-wrap">
        <header className="mt-head">
          <h1 className="mt-h1">Metodologia</h1>
          <p className="mt-lede">
            Como acompanhamos os debates ao vivo, como a nota de cada candidato é calculada e como a redação checa o que os candidatos
            publicam nas redes. O método é o mesmo para todos os candidatos.
          </p>
        </header>

        <div className="mt-layout">
          <Toc items={TOC} />

          <article className="mt-article">
            <section id="debates" className="mt-section" aria-labelledby="m-debates">
              <h2 id="m-debates">Debates ao vivo</h2>
              <p>
                Durante o debate, tudo é feito automaticamente, em poucos segundos ou minutos depois de cada fala. Um editor acompanha a
                transmissão e pode corrigir quem está falando, marcar a pergunta em vigor e ocultar ou corrigir uma checagem.
              </p>
              <ol className="mt-steps">
                {DEBATE_STEPS.map((s) => (
                  <li key={s.title}>
                    <h3>{s.title}</h3>
                    <p>{s.body}</p>
                  </li>
                ))}
              </ol>
              <p className="mt-note" role="note">
                No debate, transcrição, notas e checagens são geradas por IA e podem conter erros. Cada veredito mostra as fontes para você
                conferir.
              </p>
            </section>

            <section id="placar" className="mt-section" aria-labelledby="m-placar">
              <h2 id="m-placar">O placar</h2>
              <p>
                A nota do debate vai de 0 a 100 e é uma média ponderada de seis métricas. Quando uma métrica ainda não tem dados, ela sai da
                conta e o peso das outras é reajustado.
              </p>

              <figure className="mt-weights">
                <figcaption>Peso de cada métrica na nota, em pontos de 100</figcaption>
                <ol className="mt-weightbar" aria-hidden="true">
                  {METRICS_V2.map((m, i) => (
                    <li key={m.key} style={{ flexGrow: m.weight, ["--mt-i" as string]: i }}>
                      {m.weight >= 10 ? m.weight : ""}
                    </li>
                  ))}
                </ol>
              </figure>

              <table className="mt-table">
                <caption className="mt-sr">Métricas da nota do debate, com peso e o que cada uma mede</caption>
                <thead>
                  <tr>
                    <th scope="col">Métrica</th>
                    <th scope="col" className="mt-num">Peso</th>
                    <th scope="col">O que mede</th>
                  </tr>
                </thead>
                <tbody>
                  {METRICS_V2.map((m) => (
                    <tr key={m.key}>
                      <th scope="row">{m.label}</th>
                      <td className="mt-num">
                        {m.weight}
                        <span className="mt-pct" aria-hidden="true">/{TOTAL_WEIGHT}</span>
                      </td>
                      <td>{m.help}</td>
                    </tr>
                  ))}
                </tbody>
              </table>

              <p>
                Cada turno pesa pela duração, de 5 a 180 segundos. Para que poucos turnos não decidam a nota, cada métrica começa com 20
                segundos fictícios de nota 50 (no respeito, de nota 100).
              </p>
              <p>
                A manchete só aponta quem lidera quando os dois primeiros colocados têm ao menos 3 turnos avaliados. Diferença pequena é
                empate técnico: menos de 3 pontos, ou mais quando há poucos turnos (10 dividido pela raiz do número de turnos de quem tem
                menos).
              </p>
              <p>O tempo de fala soma todas as falas de cada candidato, avaliadas ou não. Ele é mostrado, mas não entra na nota.</p>
            </section>

            <section id="respostas" className="mt-section" aria-labelledby="m-respostas">
              <h2 id="m-respostas">Respostas diretas e evasão</h2>
              <p>
                A pergunta de um turno é a de quem conduz o debate: mediador, jornalista ou eleitor, mesmo na réplica e na tréplica. Avisos de
                tempo e chamadas (<q>candidato, o senhor tem 2 minutos</q>) não são pergunta. Num confronto direto entre candidatos, a
                pergunta é a provocação do outro candidato. No direito de resposta, é a acusação que gerou o direito. Turnos sem pergunta,
                como as considerações finais, não entram em respostas diretas.
              </p>
              <p>
                A pergunta é dividida em partes (uma pergunta sobre segurança e maioridade penal tem duas). Responder exige posição ou
                conteúdo sobre a parte; mencionar o tema não basta. A nota do turno é a fração das partes respondidas, reduzida pela evasão.
              </p>

              <figure className="mt-ruler">
                <figcaption>Rubrica de evasão, de 0 (responde) a 10 (foge da pergunta)</figcaption>
                <div className="mt-ticks" aria-hidden="true">
                  {Array.from({ length: 11 }, (_, n) => (
                    <span key={n}>{n}</span>
                  ))}
                </div>
                <ol className="mt-bands" aria-hidden="true">
                  {EVASION.map((b, i) => (
                    <li key={b.range} style={{ flexGrow: b.span, ["--mt-i" as string]: i }}>
                      {b.range}
                    </li>
                  ))}
                </ol>
                <dl className="mt-bandlist">
                  {EVASION.map((b, i) => (
                    <div key={b.range} style={{ ["--mt-i" as string]: i }}>
                      <dt>
                        <i aria-hidden="true" />
                        {b.range}
                      </dt>
                      <dd>{b.text}</dd>
                    </div>
                  ))}
                </dl>
              </figure>

              <p>
                Quando há evasão, a análise diz o tipo (contra-ataque, adiamento, troca de tema ou generalidade) e mostra o trecho que
                responde à pergunta, ou avisa que ela não foi respondida.
              </p>
              <ul className="mt-defs">
                <li>
                  <b>Substância.</b> Dados, propostas e fatos concretos em vez de slogans. Proposta vaga (<q>vou cuidar da saúde</q>) não conta
                  como substância.
                </li>
                <li>
                  <b>Clareza.</b> Quão fácil é entender a resposta.
                </li>
                <li>
                  <b>Respeito.</b> Fração do tempo em turnos sem ataque pessoal.
                </li>
              </ul>
            </section>

            <section id="propostas" className="mt-section" aria-labelledby="m-propostas">
              <h2 id="m-propostas">Propostas</h2>
              <p>
                Promessas não podem ser checadas, mas dá para medir o quanto são concretas. Cada proposta ganha um ponto para cada coisa que
                diz:
              </p>
              <div className="mt-criteria" role="table" aria-label="Critérios de proposta, com exemplo concreto e exemplo vago">
                <div className="mt-crow mt-chead" role="row">
                  <span role="columnheader">Critério</span>
                  <span role="columnheader">Concreto, ganha o ponto</span>
                  <span role="columnheader">Vago, não ganha</span>
                </div>
                {PROPOSAL_CRITERIA.map((c) => (
                  <div key={c.name} className="mt-crow" role="row">
                    <span className="mt-cname" role="rowheader">{c.name}</span>
                    <span className="mt-good" role="cell">
                      <b className="mt-tag">Concreto</b>
                      <q>{c.good}</q>
                    </span>
                    <span className="mt-vague" role="cell">
                      <b className="mt-tag">Vago</b>
                      {c.vague ? <q>{c.vague}</q> : <em>sem prazo</em>}
                    </span>
                  </div>
                ))}
              </div>
              <p>
                A nota de propostas é a média das propostas do candidato, com 2 propostas fictícias de nota 50. O peso dela cresce com o
                número de propostas; quem não fez nenhuma fica sem esta nota, sem ser punido. Ataques disfarçados de proposta não contam.
              </p>
            </section>

            <section id="checagens-debate" className="mt-section" aria-labelledby="m-checagens-debate">
              <h2 id="m-checagens-debate">Checagens no debate</h2>
              <p>
                Durante o debate, a IA pesquisa fontes públicas e dá um veredito a cada afirmação checável. Em seguida, uma segunda leitura
                revisa cada checagem:
              </p>
              <ul className="mt-bullets">
                <li>Afirmações compostas são divididas em fatos menores. Se o fato central é falso, o veredito é falso, mesmo que o contexto seja verdadeiro; se o fato central é verdadeiro e um detalhe está errado, é impreciso.</li>
                <li>Se não há fonte para o fato central, o veredito é <q>sem dados</q>: contexto verdadeiro não confirma o que a afirmação diz.</li>
                <li>A explicação e os números precisam sustentar o veredito.</li>
                <li>Afirmações parecidas na mesma fala não podem ter vereditos que se contradizem.</li>
                <li>Veredito falso ou enganoso sem fonte que o sustente vira <q>sem dados</q>.</li>
                <li>Quando a revisão muda o veredito, o cartão mostra o selo <q>revisado</q> e o motivo.</li>
                <li>Afirmação repetida aponta para a checagem original. Checagem corrigida pelo editor fica como o editor deixou.</li>
              </ul>
              <p>
                Na veracidade vale o veredito revisado: verdadeiro vale 1, impreciso 0,75, enganoso e falso 0 (na média, enganoso conta como 1,5 checagem e falso como 2); <q>sem dados</q> fica de
                fora; veredito com pouca confiança pesa menos; entram 3 checagens fictícias de nota 50; e repetir uma afirmação falsa ou
                enganosa conta de novo.
              </p>
            </section>

            <section id="redes" className="mt-section" aria-labelledby="m-redes">
              <h2 id="m-redes">Checagens das redes</h2>
              <p>
                Fora dos debates, a redação checa o que os candidatos publicam nas redes. Aqui a IA só ajuda: cada checagem publicada é
                decidida e aprovada por pessoas.
              </p>
              <ol className="mt-steps">
                {NETWORK_STEPS.map((s) => (
                  <li key={s.title}>
                    <h3>{s.title}</h3>
                    <p>{s.body}</p>
                  </li>
                ))}
              </ol>
              <h3 className="mt-sub">O que escolhemos checar</h3>
              <p>A fila de checagens é ordenada por três critérios, aplicados a todos os candidatos da mesma forma:</p>
              <ul className="mt-defs">
                <li><b>Checabilidade.</b> A afirmação precisa tratar de um fato que se possa confirmar ou desmentir com fontes públicas.</li>
                <li><b>Alcance.</b> Quanto mais gente vê o post, mais cedo ele sobe na fila.</li>
                <li><b>Dano potencial.</b> Afirmações que podem causar prejuízo (saúde, segurança, o processo eleitoral) têm prioridade.</li>
              </ul>
              <p>Opiniões, promessas e previsões não são checadas. Nem tudo o que é checável é publicado: a redação decide o que entra.</p>
            </section>

            <section id="vereditos" className="mt-section" aria-labelledby="m-vereditos">
              <h2 id="m-vereditos">Os vereditos</h2>
              <p>
                A mesma escala vale para o debate e para as redes. Na marcação ClaimReview, cada veredito vira uma nota de {RATING_WORST} a{" "}
                {RATING_BEST}, e o nome do veredito acompanha a nota.
              </p>
              <ul className="fc-verdict-list mt-verdicts">
                {VERDICT_ORDER.map((v) => (
                  <li key={v} className={`pv-v-${v}`}>
                    <VerdictSeal verdict={v} />
                    <div>
                      <p><b>{VERDICT_LABEL[v]}.</b> {VERDICT_HELP[v]}</p>
                      <p className="fc-dim">
                        Nota na marcação: <span className="pv-tabular">{VERDICT_RATING[v]}</span> de {RATING_BEST}
                        {v === "sem_dados" ? " (ponto médio; não é uma nota de veracidade)" : ""}.
                      </p>
                    </div>
                  </li>
                ))}
              </ul>
            </section>

            <section id="correcoes" className="mt-section" aria-labelledby="m-correcoes">
              <h2 id="m-correcoes">Política de correções</h2>
              <p>
                Errar faz parte do trabalho; esconder o erro, não. Depois de publicada, toda mudança de veredito ou de texto gera uma
                correção pública, com data e explicação, mostrada na própria página da checagem. A data de atualização também fica visível.
              </p>
              <p>
                No debate ao vivo, o editor pode corrigir ou ocultar uma checagem durante a transmissão; a nota é recalculada na hora.
              </p>
              <p>Se encontrar um erro, ou tiver uma fonte que contradiga uma checagem, avise a redação. Toda contestação com fonte é analisada.</p>
            </section>

            <section id="imparcialidade" className="mt-section" aria-labelledby="m-imparcialidade">
              <h2 id="m-imparcialidade">Imparcialidade</h2>
              <p>
                Os mesmos critérios, a mesma rubrica e os mesmos pesos valem para todos os candidatos. As cores identificam os candidatos,
                nada mais.
              </p>
              <p>
                Nas checagens das redes, valem a mesma triagem, a mesma escala e o mesmo rito de revisão. A contagem de vereditos na página
                de cada candidato mostra apenas o que foi checado e publicado. Ela não é um placar nem uma nota, porque a seleção do que
                checar depende de alcance e dano, não de equilíbrio entre candidatos.
              </p>
            </section>

            <section id="fontes" className="mt-section" aria-labelledby="m-fontes">
              <h2 id="m-fontes">Compromisso com as fontes</h2>
              <p>
                Cada checagem lista as fontes consultadas, sempre públicas, para que qualquer pessoa possa conferir o raciocínio por conta
                própria. Quando não encontramos fonte confiável para confirmar ou negar uma afirmação, dizemos isso com todas as letras, em
                vez de arriscar um veredito.
              </p>
              <p className="fc-actions">
                <Link href="/checagens" className="fc-btn is-primary">Ver as checagens</Link>
              </p>
            </section>

            <section id="historico" className="mt-section" aria-labelledby="m-historico">
              <h2 id="m-historico">Histórico do método</h2>
              <p>
                Até o debate da Band de 18 de outubro de 2026, o placar ao vivo usava a primeira versão do método (v1): cada pedaço de fala
                recebia uma nota, com cinco métricas (veracidade 40, respostas diretas 25, substância 20, clareza 10, respeito 5), e as
                checagens não passavam pela revisão. Desde então, todos os debates usam o método descrito nesta página. Nos debates que
                aconteceram com a v1, a página do debate mostra as duas leituras e o que mudou entre elas.
              </p>
              <h3 className="mt-sub">O que mudou</h3>
              <ol className="mt-changes">
                {METHOD_CHANGES.map((c) => (
                  <li key={c.title}>
                    <h4>{c.title}</h4>
                    <p>{c.body}</p>
                  </li>
                ))}
              </ol>
              <p className="fc-actions">
                <Link href="/d/band-2turno-2026?v=1" className="fc-btn">Ver o debate da Band com as duas versões</Link>
              </p>
            </section>
          </article>
        </div>
      </div>
    </FactCheckShell>
  );
}
