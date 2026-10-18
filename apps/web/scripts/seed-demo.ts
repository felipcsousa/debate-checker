/**
 * Cria/recria o debate de demonstração "demo" com dados FICTÍCIOS, para ver o
 * front sem worker nem chaves de API.   Uso: pnpm --filter web seed:demo
 *
 * Gera ~40 minutos de debate (vídeo público que permite embed), com checagens e
 * falas avaliadas dos dois candidatos espalhadas ao longo do tempo, para o placar
 * e a linha do tempo ficarem representativos.
 *
 * Segurança: o script apaga e recria o debate "demo". Por isso recusa rodar contra um
 * banco que não seja local, a menos que SEED_ALLOW_REMOTE=1.
 */
import path from "node:path";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";
import pg from "pg";

const here = path.dirname(fileURLToPath(import.meta.url));
// Não sobrescreve variáveis já definidas no ambiente (passe DATABASE_URL explicitamente).
dotenv.config({ path: path.resolve(here, "../../../.env"), quiet: true });

const DATABASE_URL = process.env.DATABASE_URL ?? "postgres://localhost:5432/debate";
const isLocal = /^postgres(ql)?:\/\/([^@/]*@)?(localhost|127\.0\.0\.1|\[::1\])(:\d+)?\//.test(DATABASE_URL);
if (!isLocal && process.env.SEED_ALLOW_REMOTE !== "1") {
  console.error("Recusado: DATABASE_URL não aponta para um banco local. Defina SEED_ALLOW_REMOTE=1 se for mesmo isso.");
  process.exit(1);
}

const pool = new pg.Pool({ connectionString: DATABASE_URL });

/** Vídeo público (Harvard CS50 2023, longo e com embed liberado): serve para navegar por ~40 min. */
const YOUTUBE_ID = "LfaMVlDaQ24";

const A = "candidato-a";
const B = "candidato-b";

type Verdict = "verdadeiro" | "falso" | "impreciso" | "enganoso" | "sem_dados";
type ClaimStatus = "pending" | "checking" | "done" | "error" | "hidden";

interface ClaimSpec {
  key?: string; // para duplicatas apontarem para ela
  s: number; // índice da frase da fala
  claim: string;
  status: ClaimStatus;
  verdict?: Verdict;
  explanation?: string;
  sources?: { title: string; url: string }[];
  confidence?: number;
  dupOf?: string;
  edited?: boolean;
  checkMs?: number; // tempo da fala ao veredito; se omitido, sai de CHECK_SECONDS
}

/** Tempos (s) da fala ao veredito das checagens prontas do demo: ~50–150 s, com dois outliers. */
const CHECK_SECONDS = [92, 118, 75, 64, 140, 183, 101, 88, 52, 110, 96, 130, 71, 148, 38, 105];

interface Quality {
  score: number;
  answered_question: boolean;
  clarity: number;
  evasion: number;
  substance: number;
  personal_attack: boolean;
  summary: string;
  question: string | null;
}

interface SegSpec {
  label: "A" | "B" | "C";
  override?: string;
  startS: number;
  sentences: string[]; // cada frase dura ~ 6 a 11 s
  status: "pending" | "done" | "skipped" | "error";
  quality?: Quality;
  claims?: ClaimSpec[];
}

const src = (title: string, slug: string) => ({ title: `${title} (exemplo)`, url: `https://example.org/${slug}` });

const segs: SegSpec[] = [
  {
    label: "C",
    startS: 10,
    sentences: [
      "Boa noite a todos e bem-vindos a este debate de demonstração, com dados e candidatos fictícios.",
      "Cada candidato terá dois minutos por resposta e um minuto para a réplica.",
      "Candidato A, o senhor abre: o que seu governo fará pela saúde pública?",
    ],
    status: "skipped",
  },
  {
    label: "A",
    startS: 40,
    sentences: [
      "Obrigado, mediador.",
      "Nos últimos quatro anos, o número de leitos de UTI no estado aumentou de 2 mil para 5 mil.",
      "A fila de espera por cirurgias eletivas caiu pela metade.",
      "Meu adversário votou contra o orçamento da saúde em 2019, e isso mostra o que ele pensa sobre o tema.",
      "O que eu proponho é ampliar o atendimento básico em todos os municípios, com médico de família em cada bairro.",
    ],
    status: "done",
    quality: {
      score: 7.8, answered_question: true, clarity: 8, evasion: 2, substance: 8, personal_attack: false,
      summary: "Respondeu diretamente à pergunta sobre saúde, apresentou dados e uma proposta concreta; a menção ao adversário foi pontual.",
      question: "O que seu governo fará pela saúde pública?",
    },
    claims: [
      {
        key: "uti", s: 1, claim: "O número de leitos de UTI no estado do Candidato A subiu de 2 mil para 5 mil em quatro anos.",
        status: "done", verdict: "verdadeiro", confidence: 0.9,
        explanation: "O cadastro de estabelecimentos de saúde (dados fictícios) indica 2.040 leitos de UTI no início do período e 5.012 ao final, o que confirma a afirmação.",
        sources: [src("Cadastro Nacional de Estabelecimentos de Saúde", "cnes"), src("Boletim estadual de saúde", "boletim-saude")],
      },
      {
        s: 2, claim: "A fila de espera por cirurgias eletivas no estado do Candidato A caiu pela metade em quatro anos.",
        status: "done", verdict: "impreciso", confidence: 0.7,
        explanation: "A fila caiu 31% no período, segundo a secretaria estadual (dados fictícios). A redução é real, mas menor do que a metade citada.",
        sources: [src("Painel de regulação da secretaria estadual", "painel-fila")],
      },
      {
        s: 3, claim: "O Candidato B votou contra o orçamento da saúde em 2019.",
        status: "done", verdict: "enganoso", confidence: 0.75,
        explanation: "O Candidato B votou contra a lei orçamentária de 2019 como um todo, mas a favor da emenda que destinava recursos à saúde. O voto contrário não foi específico à saúde.",
        sources: [src("Registro de votações da Câmara", "votacoes-2019")],
      },
    ],
  },
  {
    label: "B",
    startS: 150,
    sentences: [
      "O Candidato A fala em saúde, mas esquece de falar em emprego.",
      "O desemprego é o maior da história do país, nunca foi tão alto.",
      "Hoje, cem milhões de pessoas têm plano de saúde privado no Brasil.",
      "Eu não vou entrar em números, o povo sabe o que sente no dia a dia.",
      "E o senhor sabe muito bem por que não gosta de ouvir isso.",
    ],
    status: "done",
    quality: {
      score: 4.4, answered_question: false, clarity: 6, evasion: 7, substance: 3, personal_attack: true,
      summary: "Desviou do tema da saúde para o emprego, recorreu a ironias pessoais e não apresentou proposta para a área perguntada.",
      question: "Qual é a sua resposta à proposta do adversário para a saúde?",
    },
    claims: [
      {
        key: "desemprego", s: 1, claim: "O desemprego no país é o maior da série histórica.",
        status: "done", verdict: "falso", confidence: 0.92,
        explanation: "Pela série de taxa de desocupação (dados fictícios), o pico foi de 14,9% em 2021. A taxa mais recente é de 7,8%, bem abaixo disso.",
        sources: [src("Série histórica de desocupação", "desocupacao"), src("Painel de indicadores do trabalho", "trabalho")],
      },
      {
        s: 2, claim: "Cem milhões de pessoas têm plano de saúde privado no Brasil.",
        status: "done", verdict: "sem_dados", confidence: 0.3,
        explanation: "Não foi encontrada fonte confiável e atualizada que permita confirmar ou negar o número citado; os dados disponíveis não são diretamente comparáveis.",
        sources: [],
      },
    ],
  },
  {
    label: "C",
    startS: 255,
    sentences: ["Candidato A, o senhor tem um minuto para a réplica, sobre emprego e renda."],
    status: "skipped",
  },
  {
    label: "A",
    startS: 280,
    sentences: [
      "Vou ser direto: o desemprego no estado caiu para 6,9%, o menor da série.",
      "Foram gerados 1,2 milhão de empregos formais nos últimos quatro anos.",
      "Os programas de qualificação já formaram 300 mil trabalhadores.",
      "E o Candidato B não explicou uma única proposta para renda.",
    ],
    status: "done",
    quality: {
      score: 7.1, answered_question: true, clarity: 8, evasion: 2, substance: 7, personal_attack: false,
      summary: "Respondeu à réplica com números e programas concretos; fechou com uma crítica ao adversário sem tom pessoal.",
      question: "Réplica sobre emprego e renda.",
    },
    claims: [
      {
        s: 0, claim: "A taxa de desemprego no estado do Candidato A caiu para 6,9%, a menor da série histórica.",
        status: "done", verdict: "verdadeiro", confidence: 0.85,
        explanation: "A série estadual (dados fictícios) registra 6,9% no último trimestre, o menor valor desde o início da medição.",
        sources: [src("Pesquisa estadual de emprego", "emprego-estadual")],
      },
      {
        s: 1, claim: "Foram gerados 1,2 milhão de empregos formais no estado em quatro anos.",
        status: "done", verdict: "impreciso", confidence: 0.65,
        explanation: "O saldo de empregos formais no período foi de cerca de 870 mil vagas (dados fictícios); o valor de 1,2 milhão corresponde às admissões brutas, sem descontar demissões.",
        sources: [src("Cadastro de empregados e desempregados", "caged")],
      },
    ],
  },
  {
    label: "B",
    startS: 385,
    sentences: [
      "A inflação acumulada em doze meses ficou abaixo de 5 por cento.",
      "Isso é fruto de uma política que não pode ser interrompida.",
      "O que o povo quer é preço baixo no mercado e salário que dê para viver.",
      "Meu plano é segurar os juros e proteger o poder de compra das famílias.",
    ],
    status: "done",
    quality: {
      score: 6.0, answered_question: true, clarity: 7, evasion: 4, substance: 5, personal_attack: false,
      summary: "Respondeu com um dado correto e um objetivo geral, mas detalhou pouco como o plano seria executado.",
      question: "Como o senhor protegerá o poder de compra das famílias?",
    },
    claims: [
      {
        s: 0, claim: "A inflação acumulada em doze meses no Brasil ficou abaixo de 5%.",
        status: "done", verdict: "verdadeiro", confidence: 0.9,
        explanation: "O índice oficial de preços acumulado em doze meses foi de 4,6% (dados fictícios), abaixo do patamar citado.",
        sources: [src("Índice nacional de preços ao consumidor", "inflacao")],
      },
    ],
  },
  {
    label: "C",
    startS: 485,
    sentences: ["Passamos à educação. Candidato B, o que o senhor fará para melhorar a aprendizagem nas escolas públicas?"],
    status: "skipped",
  },
  {
    label: "B",
    startS: 510,
    sentences: [
      "O orçamento federal destina mais de 30 por cento do total à educação.",
      "Vou tornar o ensino em tempo integral realidade em todas as escolas até o fim do mandato.",
      "Vamos pagar um piso nacional de professores e reformar mil escolas por ano.",
      "O financiamento virá da revisão de gastos e do crescimento da economia.",
    ],
    status: "done",
    quality: {
      score: 8.1, answered_question: true, clarity: 9, evasion: 1, substance: 8, personal_attack: false,
      summary: "Respondeu com clareza, vinculou a resposta ao financiamento e apresentou metas objetivas.",
      question: "O que fará para melhorar a aprendizagem nas escolas públicas?",
    },
    claims: [
      {
        s: 0, claim: "O orçamento federal destina mais de 30% do total à educação.",
        status: "done", verdict: "enganoso", confidence: 0.7,
        explanation: "A educação recebe cerca de 6% do orçamento federal (dados fictícios). O número de 30% se refere à soma de todas as esferas sobre a arrecadação vinculada, o que muda o sentido da comparação.",
        sources: [src("Execução orçamentária federal", "orcamento-educacao")],
      },
    ],
  },
  {
    label: "A",
    startS: 615,
    sentences: [
      "Na educação, nós já fizemos: o ensino integral está em 40% das nossas escolas.",
      "O salário mínimo cresceu acima da inflação todos os anos do meu governo.",
      "Meu adversário promete muito, mas nunca mostrou de onde vem o dinheiro.",
      "Vamos ampliar a creche e alfabetizar toda criança até os sete anos.",
    ],
    status: "done",
    quality: {
      score: 6.9, answered_question: true, clarity: 7, evasion: 3, substance: 7, personal_attack: false,
      summary: "Respondeu com resultados e metas de alfabetização; a parte sobre o salário mínimo saiu do tema da pergunta.",
      question: "O que fará para melhorar a aprendizagem nas escolas públicas?",
    },
    claims: [
      {
        s: 1, claim: "O salário mínimo cresceu acima da inflação em todos os anos do governo do Candidato A.",
        status: "done", verdict: "falso", confidence: 0.8,
        explanation: "Em dois dos quatro anos o reajuste ficou abaixo da inflação do período (dados fictícios), então a afirmação de que cresceu acima em todos os anos não se sustenta.",
        sources: [src("Série do salário mínimo real", "salario-minimo")],
      },
    ],
  },
  {
    label: "C",
    startS: 715,
    sentences: ["Agora, segurança pública. Candidato A, a palavra é sua."],
    status: "skipped",
  },
  {
    label: "A",
    startS: 745,
    sentences: [
      "A taxa de homicídios no estado caiu 40 por cento desde o início do meu governo.",
      "Essa é a maior queda registrada desde que há estatísticas.",
      "Investimos em inteligência policial e em iluminação nos bairros mais violentos.",
      "A próxima etapa é integrar as polícias e os dados de todos os estados.",
    ],
    status: "done",
    quality: {
      score: 7.4, answered_question: true, clarity: 8, evasion: 2, substance: 7, personal_attack: false,
      summary: "Respondeu com dados de resultado e duas ações concretas; poderia ter explicado como medirá a integração.",
      question: "Qual é a sua política de segurança pública?",
    },
    claims: [
      {
        s: 0, claim: "A taxa de homicídios no estado do Candidato A caiu 40% desde o início do governo.",
        status: "done", verdict: "verdadeiro", confidence: 0.8,
        explanation: "O anuário de segurança (dados fictícios) mostra queda de 41% na taxa de homicídios por 100 mil habitantes no período.",
        sources: [src("Anuário de segurança pública", "anuario-seguranca")],
      },
    ],
  },
  {
    label: "B",
    startS: 850,
    sentences: [
      "O gasto com juros da dívida cresceu mais de dez vezes em uma década.",
      "Segurança se faz com emprego e com presença do Estado, não só com viatura.",
      "Vou criar uma força nacional contra o crime organizado e reforçar as fronteiras.",
      "E vou cobrar resultado de cada governador, sem desculpas.",
    ],
    status: "done",
    quality: {
      score: 5.6, answered_question: true, clarity: 6, evasion: 5, substance: 5, personal_attack: false,
      summary: "Apresentou duas propostas genéricas e desviou parte do tempo para a dívida pública, assunto que não era o da pergunta.",
      question: "Qual é a sua política de segurança pública?",
    },
    claims: [
      {
        s: 0, claim: "O gasto com juros da dívida pública cresceu mais de dez vezes em uma década.",
        status: "done", verdict: "falso", confidence: 0.8,
        explanation: "Os dados do Tesouro (fictícios) mostram crescimento nominal de 2,3 vezes no período, bem abaixo das dez vezes citadas.",
        sources: [src("Relatório do Tesouro Nacional", "tesouro-juros")],
      },
    ],
  },
  {
    label: "C",
    startS: 950,
    sentences: ["Vamos à economia. Candidato B, como o senhor equilibrará as contas públicas?"],
    status: "skipped",
  },
  {
    label: "B",
    startS: 975,
    sentences: [
      "A dívida pública bruta já passou de 90 por cento do PIB.",
      "A carga tributária atingiu o maior nível da história no governo do meu adversário.",
      "Se nada for feito, o país perderá o grau de investimento.",
      "Vou apresentar uma regra fiscal clara e cortar privilégios antes de pensar em imposto.",
    ],
    status: "done",
    quality: {
      score: 7.2, answered_question: true, clarity: 8, evasion: 2, substance: 7, personal_attack: false,
      summary: "Respondeu à pergunta com diagnóstico e um princípio de solução; faltaram números sobre os cortes anunciados.",
      question: "Como equilibrará as contas públicas?",
    },
    claims: [
      {
        s: 0, claim: "A dívida pública bruta do Brasil ultrapassou 90% do PIB.",
        status: "done", verdict: "impreciso", confidence: 0.65,
        explanation: "A dívida bruta está em 84,6% do PIB (dados fictícios): é alta, mas não passou de 90%.",
        sources: [src("Estatísticas fiscais do Banco Central", "divida-bruta")],
      },
      {
        s: 1, claim: "A carga tributária atingiu o maior nível da história durante o governo do Candidato A.",
        status: "done", verdict: "verdadeiro", confidence: 0.75,
        explanation: "A carga tributária de 33,5% do PIB (dados fictícios) é o maior valor da série iniciada em 2002.",
        sources: [src("Carga tributária no Brasil", "carga-tributaria")],
      },
    ],
  },
  {
    label: "A",
    startS: 1085,
    sentences: [
      "Meu adversário diz que o imposto dobrou, e isso não é verdade.",
      "O imposto de renda do trabalhador que ganha até cinco mil reais foi zerado.",
      "Vamos manter o equilíbrio fiscal sem cortar saúde nem educação.",
      "Quem paga a conta deve ser quem tem mais, e não o trabalhador.",
    ],
    status: "done",
    quality: {
      score: 6.5, answered_question: true, clarity: 7, evasion: 4, substance: 6, personal_attack: false,
      summary: "Respondeu à acusação do adversário com um fato e um princípio; as medidas para fechar as contas ficaram pouco detalhadas.",
      question: "Réplica ao Candidato B sobre as contas públicas.",
    },
    claims: [
      {
        s: 1, claim: "O imposto de renda de quem ganha até cinco mil reais por mês foi zerado.",
        status: "done", verdict: "impreciso", confidence: 0.6,
        explanation: "A isenção vale até 3 mil reais por mês (dados fictícios); acima disso há desconto parcial, mas não isenção total até cinco mil.",
        sources: [src("Tabela do imposto de renda", "tabela-ir")],
      },
    ],
  },
  {
    label: "A",
    startS: 1190,
    sentences: [
      "Sobre energia, nossa matriz já é 85 por cento renovável.",
      "Isso reduz custos e atrai investimento para a indústria.",
      "Vamos expandir a energia solar e eólica sem aumentar a conta de luz.",
    ],
    status: "done",
    quality: {
      score: 6.2, answered_question: true, clarity: 7, evasion: 3, substance: 5, personal_attack: false,
      summary: "Respondeu de forma objetiva e com um dado verificável; as metas de expansão ficaram genéricas.",
      question: "Qual é a sua política de energia?",
    },
    claims: [
      {
        s: 0, claim: "A matriz elétrica brasileira é 85% renovável.",
        status: "done", verdict: "verdadeiro", confidence: 0.8,
        explanation: "A fatia renovável da geração elétrica foi de 85,2% no último balanço energético (dados fictícios).",
        sources: [src("Balanço energético nacional", "balanco-energetico")],
      },
    ],
  },
  {
    label: "C",
    startS: 1295,
    sentences: ["Sobre habitação e custo de vida, Candidato B, o senhor tem dois minutos."],
    status: "skipped",
  },
  {
    label: "B",
    startS: 1320,
    sentences: [
      "A economia cresceu 3 por cento no último ano e a renda média subiu.",
      "Mas o candidato A trata o brasileiro como se vivesse em outro país.",
      "Quem quer comprar a casa própria enfrenta juros altos e burocracia.",
      "Vou ampliar o crédito habitacional e destravar o licenciamento de obras.",
      "E vou acabar com a mentira de quem diz que está tudo resolvido.",
    ],
    status: "done",
    quality: {
      score: 5.9, answered_question: true, clarity: 7, evasion: 4, substance: 6, personal_attack: true,
      summary: "Apontou o problema e duas medidas, mas gastou parte do tempo em ataques ao adversário.",
      question: "O que fará para facilitar o acesso à moradia?",
    },
    claims: [
      {
        s: 0, claim: "A economia brasileira cresceu 3% no último ano.",
        status: "done", verdict: "verdadeiro", confidence: 0.85,
        explanation: "O PIB cresceu 3,1% nos últimos doze meses, segundo as contas nacionais (dados fictícios).",
        sources: [src("Contas nacionais trimestrais", "pib")],
      },
    ],
  },
  {
    label: "A",
    startS: 1425,
    sentences: [
      "O candidato B repete que o desemprego é o maior da história.",
      "Os números mostram o contrário, e o povo sente isso no bolso.",
      "Em habitação, entregamos 400 mil moradias e vamos chegar a um milhão.",
      "A escolas públicas do meu estado têm 90 por cento de conexão com a internet.",
    ],
    status: "done",
    quality: {
      score: 6.6, answered_question: true, clarity: 7, evasion: 3, substance: 6, personal_attack: false,
      summary: "Respondeu com meta de moradia e rebateu o ponto do adversário; juntou dois temas no mesmo minuto.",
      question: "Réplica ao Candidato B sobre habitação.",
    },
    claims: [
      {
        s: 0, claim: "O desemprego no país é o maior da série histórica.",
        status: "done", verdict: "falso", confidence: 0.9, dupOf: "desemprego",
        explanation: "Equivalente a uma afirmação já checada: a taxa de desocupação atual está abaixo do pico de 2021.",
        sources: [src("Série histórica de desocupação", "desocupacao")],
      },
      {
        s: 3, claim: "90% das escolas públicas do estado do Candidato A têm conexão com a internet.",
        status: "done", verdict: "impreciso", confidence: 0.6,
        explanation: "O censo escolar (dados fictícios) indica 78% das escolas com internet; a conexão de banda larga em sala de aula é ainda menor.",
        sources: [src("Censo escolar", "censo-escolar")],
      },
    ],
  },
  {
    label: "B",
    startS: 1535,
    sentences: [
      "A energia no Brasil é a mais cara do mundo para a indústria.",
      "Isso destrói empregos e afasta a fábrica que poderia estar aqui.",
      "Meu plano é reduzir encargos e abrir o mercado de geração.",
      "Com isso, a conta de luz cai e o emprego volta.",
    ],
    status: "done",
    quality: {
      score: 5.8, answered_question: true, clarity: 6, evasion: 4, substance: 5, personal_attack: false,
      summary: "Apresentou uma tese e uma medida, mas com afirmação exagerada e sem estimar o efeito sobre a conta de luz.",
      question: "Qual é a sua política de energia?",
    },
    claims: [
      {
        s: 0, claim: "A energia elétrica no Brasil é a mais cara do mundo para a indústria.",
        status: "done", verdict: "enganoso", confidence: 0.65,
        explanation: "A tarifa industrial brasileira (dados fictícios) está acima da média, mas países de renda semelhante cobram valores próximos; não é a mais cara do mundo.",
        sources: [src("Comparativo internacional de tarifas", "tarifas-energia")],
      },
    ],
  },
  {
    label: "C",
    startS: 1640,
    sentences: ["Passamos às perguntas do público. A primeira é sobre o salário mínimo."],
    status: "skipped",
  },
  {
    label: "B",
    override: "outro",
    startS: 1665,
    sentences: ["Pergunta da plateia: como será financiado o aumento do salário mínimo nos próximos anos?"],
    status: "skipped",
  },
  {
    label: "A",
    startS: 1700,
    sentences: [
      "O aumento será financiado pelo crescimento da arrecadação e pelo combate à sonegação.",
      "Já recuperamos 20 bilhões em impostos devidos no estado.",
      "Não vamos aumentar imposto de quem trabalha para pagar o salário mínimo.",
    ],
    status: "done",
    quality: {
      score: 6.3, answered_question: true, clarity: 7, evasion: 3, substance: 6, personal_attack: false,
      summary: "Apontou duas fontes de financiamento e um resultado já alcançado; faltou estimar o impacto da medida.",
      question: "Como será financiado o aumento do salário mínimo?",
    },
    claims: [
      {
        s: 1, claim: "O estado do Candidato A recuperou 20 bilhões de reais em impostos devidos.",
        status: "done", verdict: "sem_dados", confidence: 0.35,
        explanation: "Não há relatório público e independente que permita confirmar o valor de 20 bilhões de reais citado.",
        sources: [],
      },
    ],
  },
  {
    label: "B",
    startS: 1810,
    sentences: [
      "O salário mínimo precisa crescer com a produtividade, e não com promessa de palanque.",
      "Vou garantir a regra de reajuste e combater a informalidade.",
      "Cada real a mais no salário precisa vir de uma economia que cresce.",
      "Isso é diferente de quem promete e deixa a conta para o próximo governo.",
    ],
    status: "done",
    quality: {
      score: 6.1, answered_question: true, clarity: 7, evasion: 4, substance: 5, personal_attack: false,
      summary: "Respondeu com um princípio e uma regra, mas não explicou o valor nem a origem dos recursos.",
      question: "Como será financiado o aumento do salário mínimo?",
    },
    claims: [
      {
        s: 3, claim: "O governo do Candidato A deixa a conta do salário mínimo para o próximo governo.",
        status: "error",
      },
    ],
  },
  {
    label: "C",
    startS: 1920,
    sentences: ["Chegamos às considerações finais. Cada candidato tem um minuto. Candidato A, por favor."],
    status: "skipped",
  },
  {
    label: "A",
    startS: 1950,
    sentences: [
      "Quero agradecer a quem acompanhou este debate até o fim.",
      "Meu compromisso é continuar os leitos, os empregos e as escolas em tempo integral.",
      "O país não pode voltar atrás, e eu peço o seu voto para seguir adiante.",
    ],
    status: "done",
    quality: {
      score: 5.4, answered_question: true, clarity: 7, evasion: 4, substance: 4, personal_attack: false,
      summary: "Retomou os temas centrais de forma clara, com pouca informação nova.",
      question: "Considerações finais.",
    },
    claims: [
      {
        s: 1, claim: "O governo do Candidato A entregou escolas em tempo integral em todo o estado.",
        status: "pending",
      },
    ],
  },
  {
    label: "B",
    startS: 2070,
    sentences: [
      "Boa noite. O Brasil precisa de um governo que resolva, e não de um que explique.",
      "Eu me comprometo com a escola integral, com juros menores e com segurança de verdade.",
      "Peço a você que acredite que dá para fazer melhor, com responsabilidade.",
    ],
    status: "done",
    quality: {
      score: 5.7, answered_question: true, clarity: 7, evasion: 3, substance: 4, personal_attack: false,
      summary: "Fechou com compromissos claros e pouca evidência nova; o tom foi propositivo.",
      question: "Considerações finais.",
    },
    claims: [
      {
        s: 1, claim: "Os juros caem quando o governo adota uma regra fiscal clara.",
        status: "checking",
      },
    ],
  },
  {
    label: "B",
    startS: 2190,
    sentences: [
      "E eu quero lembrar, ainda, que o endividamento do país precisa ser enfrentado com responsabilidade.",
      "Porque cada real de juros é um real que falta na saúde e na escola.",
    ],
    status: "pending",
  },
];

async function main() {
  let nDone = 0;
  const c = await pool.connect();
  try {
    await c.query("BEGIN");
    await c.query("DELETE FROM debates WHERE slug = 'demo'");
    const candidates = [
      { id: A, name: "Candidato A", color: "#e5383b", party: "PAR 13" },
      { id: B, name: "Candidato B", color: "#3a6df0", party: "UNI 22" },
    ];
    const lastSeg = segs[segs.length - 1];
    const d = await c.query(
      `INSERT INTO debates (slug, title, youtube_id, source_url, source_start_s, offset_s, candidates,
         status, live_text, live_speaker, live_audio_ms, worker_heartbeat)
       VALUES ('demo', $1, $2, $3, 0, 0, $4::jsonb,
         'live', $5, 'B', $6, now())
       RETURNING id`,
      [
        "Debate de demonstração (dados fictícios)",
        YOUTUBE_ID,
        `https://www.youtube.com/watch?v=${YOUTUBE_ID}`,
        JSON.stringify(candidates),
        "E quando eu falo de dívida, não é para assustar ninguém, é porque cada família sabe o que é pagar juros e",
        (lastSeg.startS + 24) * 1000,
      ],
    );
    const debateId: number = d.rows[0].id;

    await c.query(
      `INSERT INTO speaker_map (debate_id, label, person, source) VALUES
         ($1, 'A', $2, 'editor'), ($1, 'B', $3, 'ai'), ($1, 'C', 'mediador', 'ai')`,
      [debateId, A, B],
    );

    const claimIdByKey = new Map<string, number>();
    let nSegs = 0;
    let nClaims = 0;
    for (const s of segs) {
      let t = s.startS * 1000;
      const sentences = s.sentences.map((text, i) => {
        const start = t;
        t += 6000 + Math.min(text.length, 90) * 60;
        return { i, start_ms: start, end_ms: t - 400, text };
      });
      const r = await c.query(
        `INSERT INTO segments (debate_id, speaker_label, speaker_override, start_ms, end_ms, text, sentences, quality, analysis_status)
         VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8::jsonb, $9) RETURNING id`,
        [
          debateId,
          s.label,
          s.override ?? null,
          s.startS * 1000,
          t,
          s.sentences.join(" "),
          JSON.stringify(sentences),
          s.quality ? JSON.stringify(s.quality) : null,
          s.status,
        ],
      );
      const segId: number = r.rows[0].id;
      nSegs++;

      for (const cl of s.claims ?? []) {
        const cr = await c.query(
          `INSERT INTO claims (debate_id, segment_id, start_ms, quote, claim, duplicate_of, status, verdict,
             explanation, sources, confidence, edited_by_editor, check_ms)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::jsonb, $11, $12, $13) RETURNING id`,
          [
            debateId,
            segId,
            sentences[cl.s].start_ms,
            s.sentences[cl.s],
            cl.claim,
            cl.dupOf ? (claimIdByKey.get(cl.dupOf) ?? null) : null,
            cl.status,
            cl.verdict ?? null,
            cl.explanation ?? null,
            JSON.stringify(cl.sources ?? []),
            cl.confidence ?? null,
            cl.edited ?? false,
            cl.status === "done" && !cl.edited ? (cl.checkMs ?? CHECK_SECONDS[nDone++ % CHECK_SECONDS.length] * 1000) : null,
          ],
        );
        if (cl.key) claimIdByKey.set(cl.key, cr.rows[0].id);
        nClaims++;
      }
    }

    await c.query("COMMIT");
    console.log(`Debate "demo" criado (id ${debateId}): ${nSegs} segmentos, ${nClaims} checagens.`);
    console.log("Público: /d/demo   Editor: /editor/demo");
  } catch (e) {
    await c.query("ROLLBACK");
    throw e;
  } finally {
    c.release();
    await pool.end();
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
