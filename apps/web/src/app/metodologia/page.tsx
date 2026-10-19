import type { Metadata } from "next";
import Link from "next/link";
import { VERDICT_LABEL } from "@debate/shared";
import { FactCheckShell } from "@/components/factcheck/FactCheckShell";
import { VerdictSeal } from "@/components/public/ui";
import { RATING_BEST, RATING_WORST, VERDICT_RATING } from "@/lib/factchecks-public";
import { VERDICT_HELP, VERDICT_ORDER } from "@/lib/format";
import { getBaseUrl } from "@/lib/share-server";

// Página estática: o texto só muda com um deploy.
export const dynamic = "force-static";

export async function generateMetadata(): Promise<Metadata> {
  const base = await getBaseUrl();
  const url = `${base}/metodologia`;
  const title = "Metodologia";
  const description = "Como escolhemos, checamos e corrigimos: inteligência artificial com revisão humana em duas etapas, escala de vereditos e fontes públicas.";
  return {
    title,
    description,
    alternates: { canonical: url },
    openGraph: { type: "website", url, title, description, siteName: "Checagem ao vivo", locale: "pt_BR" },
    twitter: { card: "summary_large_image", title, description },
  };
}

export default function MetodologiaPage() {
  return (
    <FactCheckShell>
      <div className="hm-wrap fc-wrap fc-narrow">
        <header className="fc-pagehead">
          <p className="hm-kicker">Metodologia</p>
          <h1 className="fc-h1">Como checamos</h1>
          <p className="fc-lede">
            A inteligência artificial acelera a apuração; quem decide e responde pelo que é publicado são pessoas. Esta página explica cada
            etapa, a escala de vereditos e o que fazemos quando erramos.
          </p>
          <ul className="fc-toc" aria-label="Nesta página">
            <li><a href="#como-funciona">Como funciona</a></li>
            <li><a href="#selecao">O que escolhemos checar</a></li>
            <li><a href="#vereditos">Os vereditos</a></li>
            <li><a href="#correcoes">Correções</a></li>
            <li><a href="#imparcialidade">Imparcialidade</a></li>
            <li><a href="#fontes">Fontes</a></li>
          </ul>
        </header>

        <section id="como-funciona" className="fc-section" aria-labelledby="m-como">
          <h2 id="m-como">Como funciona</h2>
          <ol className="fc-steps">
            <li>
              <h3>Captura</h3>
              <p>
                Os posts oficiais dos candidatos são coletados nas plataformas que permitem, e a redação envia o link das demais. Guardamos o
                texto, a transcrição do vídeo e uma cópia arquivada, para que a prova continue existindo mesmo se o post for editado ou apagado.
              </p>
            </li>
            <li>
              <h3>Extração e triagem</h3>
              <p>
                A IA separa as afirmações que podem ser verificadas (números, datas, comparações e fatos) e deixa de fora opinião e promessa.
                Cada afirmação recebe uma nota de checabilidade e de dano potencial.
              </p>
            </li>
            <li>
              <h3>Memória de checagens</h3>
              <p>
                Quando um candidato repete algo que já checamos, o novo post vira mais uma ocorrência da mesma checagem e o veredito publicado
                vale para ele. Todas as ocorrências aparecem na página, com o link do original e da cópia arquivada.
              </p>
            </li>
            <li>
              <h3>Primeira checagem assistida por IA</h3>
              <p>
                A IA pesquisa fontes, divide a afirmação em fatos menores e propõe um rascunho. O rascunho nunca é publicado sozinho.
              </p>
            </li>
            <li>
              <h3>Redação, em duas etapas</h3>
              <p>
                Um editor assume a checagem, escreve o veredito, a explicação e as fontes, e a envia para revisão. Outro editor, sempre uma
                pessoa diferente, aprova e publica ou devolve com observações. Todas as etapas ficam registradas.
              </p>
            </li>
            <li>
              <h3>Publicação e correções</h3>
              <p>Cada checagem tem uma página própria, com marcação ClaimReview (schema.org), que buscadores e plataformas leem.</p>
            </li>
          </ol>
        </section>

        <section id="selecao" className="fc-section" aria-labelledby="m-selecao">
          <h2 id="m-selecao">O que escolhemos checar</h2>
          <p>A fila de checagens é ordenada por três critérios, aplicados a todos os candidatos da mesma forma:</p>
          <ul className="fc-bullets">
            <li><b>Checabilidade.</b> A afirmação precisa tratar de um fato que se possa confirmar ou desmentir com fontes públicas.</li>
            <li><b>Alcance.</b> Quanto mais gente vê o post, mais cedo ele sobe na fila.</li>
            <li><b>Dano potencial.</b> Afirmações que podem causar prejuízo (saúde, segurança, o processo eleitoral) têm prioridade.</li>
          </ul>
          <p>Opiniões, promessas e previsões não são checadas. Nem tudo o que é checável é publicado: a redação decide o que entra.</p>
        </section>

        <section id="vereditos" className="fc-section" aria-labelledby="m-vereditos">
          <h2 id="m-vereditos">Os vereditos</h2>
          <p>
            A escala é a mesma do restante do site. Na marcação ClaimReview, cada veredito vira uma nota de {RATING_WORST} a {RATING_BEST}, e o
            nome do veredito acompanha a nota.
          </p>
          <ul className="fc-verdict-list">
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

        <section id="correcoes" className="fc-section" aria-labelledby="m-correcoes">
          <h2 id="m-correcoes">Política de correções</h2>
          <p>
            Errar faz parte do trabalho; esconder o erro, não. Depois de publicada, toda mudança de veredito ou de texto gera uma correção
            pública, com data e explicação, mostrada na própria página da checagem. A data de atualização também fica visível.
          </p>
          <p>Se encontrar um erro, ou tiver uma fonte que contradiga uma checagem, avise a redação. Toda contestação com fonte é analisada.</p>
        </section>

        <section id="imparcialidade" className="fc-section" aria-labelledby="m-imparcialidade">
          <h2 id="m-imparcialidade">Imparcialidade</h2>
          <p>
            Os mesmos critérios valem para todos os candidatos: a mesma triagem, a mesma escala e o mesmo rito de revisão. A contagem de
            vereditos na página de cada candidato mostra apenas o que foi checado e publicado. Ela não é um placar nem uma nota, porque a
            seleção do que checar depende de alcance e dano, não de equilíbrio entre candidatos.
          </p>
        </section>

        <section id="fontes" className="fc-section" aria-labelledby="m-fontes">
          <h2 id="m-fontes">Compromisso com as fontes</h2>
          <p>
            Cada checagem lista as fontes consultadas, sempre públicas, para que qualquer pessoa possa conferir o raciocínio por conta
            própria. Quando não encontramos fonte confiável para confirmar ou negar uma afirmação, dizemos isso com todas as letras, em vez
            de arriscar um veredito.
          </p>
          <p className="fc-actions">
            <Link href="/checagens" className="fc-btn is-primary">Ver as checagens</Link>
          </p>
        </section>
      </div>
    </FactCheckShell>
  );
}
