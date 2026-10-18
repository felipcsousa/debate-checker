/**
 * Cria/recria o debate de demonstração "demo" com dados FICTÍCIOS, para ver o
 * front sem worker nem chaves de API.   Uso: pnpm --filter web seed:demo
 */
import path from "node:path";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";
import pg from "pg";

const here = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(here, "../../../.env"), quiet: true });

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL ?? "postgres://localhost:5432/debate" });

const A = "candidato-a";
const B = "candidato-b";

interface SegSpec {
  label: string;
  override?: string;
  startS: number;
  sentences: string[]; // cada frase dura ~ 6 s
  status: "pending" | "done" | "skipped" | "error";
  quality?: {
    score: number;
    answered_question: boolean;
    clarity: number;
    evasion: number;
    personal_attack: boolean;
    summary: string;
    question: string | null;
  };
}

const segs: SegSpec[] = [
  {
    label: "C",
    startS: 5,
    sentences: [
      "Boa noite a todos e bem-vindos a este debate de demonstração.",
      "Candidato A, o senhor tem dois minutos para responder: o que seu governo fará pela saúde pública?",
    ],
    status: "skipped",
  },
  {
    label: "A",
    startS: 32,
    sentences: [
      "Obrigado, mediador.",
      "Nos últimos quatro anos, o número de leitos de UTI no estado aumentou de 2 mil para 5 mil.",
      "A fila de espera por cirurgias eletivas caiu pela metade.",
      "Meu adversário votou contra o orçamento da saúde em 2019, e isso mostra o que ele pensa sobre o tema.",
      "O que eu proponho é ampliar o atendimento básico em todos os municípios.",
    ],
    status: "done",
    quality: {
      score: 7.8,
      answered_question: true,
      clarity: 8,
      evasion: 2,
      personal_attack: false,
      summary: "Respondeu diretamente à pergunta sobre saúde pública, apresentou dados e uma proposta concreta; a menção ao adversário foi pontual.",
      question: "O que seu governo fará pela saúde pública?",
    },
  },
  {
    label: "B",
    startS: 85,
    sentences: [
      "Candidato A fala em saúde, mas esquece de falar em emprego.",
      "O desemprego é o maior da história do país, nunca foi tão alto.",
      "Hoje, cem milhões de pessoas têm plano de saúde privado no país.",
      "Eu não vou entrar em números, o povo sabe o que sente no dia a dia.",
    ],
    status: "done",
    quality: {
      score: 4.6,
      answered_question: false,
      clarity: 6,
      evasion: 7,
      personal_attack: true,
      summary: "Desviou do tema da saúde para o emprego e recorreu a críticas pessoais sem apresentar proposta para a área perguntada.",
      question: "Qual é a sua resposta à proposta do adversário para a saúde?",
    },
  },
  {
    label: "C",
    startS: 142,
    sentences: ["Candidato A, o senhor tem um minuto para a réplica."],
    status: "skipped",
  },
  {
    label: "A",
    startS: 160,
    sentences: [
      "Mais uma vez reforço: foram 3 mil novos leitos de UTI em quatro anos.",
      "Esses leitos já atendem milhares de pacientes por mês.",
      "O candidato B não apresentou nenhuma proposta para a saúde nesta noite.",
    ],
    status: "done",
    quality: {
      score: 6.4,
      answered_question: true,
      clarity: 7,
      evasion: 3,
      personal_attack: false,
      summary: "Retomou o ponto central da réplica com clareza; repetiu dados já apresentados e acrescentou pouca informação nova.",
      question: "Réplica ao candidato B.",
    },
  },
  {
    label: "B",
    override: "outro",
    startS: 215,
    sentences: ["Uma pergunta da plateia: como será financiado o aumento do salário mínimo?"],
    status: "skipped",
  },
  {
    label: "D",
    startS: 232,
    sentences: [
      "A inflação acumulada em doze meses ficou abaixo de 5 por cento.",
      "Isso é fruto de uma política que não pode ser interrompida.",
    ],
    status: "done",
    quality: {
      score: 5.5,
      answered_question: true,
      clarity: 6,
      evasion: 4,
      personal_attack: false,
      summary: "Respondeu de forma genérica, sem detalhar como o financiamento seria feito. (Falante ainda não identificado.)",
      question: "Como será financiado o aumento do salário mínimo?",
    },
  },
  {
    label: "B",
    startS: 250,
    sentences: [
      "O orçamento federal destina mais de 30 por cento do total à educação.",
      "Vou tornar o ensino em tempo integral realidade em todas as escolas até o fim do mandato.",
      "O gasto com juros da dívida cresceu mais de dez vezes em uma década.",
    ],
    status: "done",
    quality: {
      score: 8.2,
      answered_question: true,
      clarity: 9,
      evasion: 1,
      personal_attack: false,
      summary: "Respondeu com clareza, vinculou a resposta ao financiamento e apresentou metas objetivas.",
      question: "Como será financiado o aumento do salário mínimo?",
    },
  },
  {
    label: "A",
    startS: 360,
    sentences: [
      "A taxa de homicídios no estado caiu 40 por cento desde o início do meu governo.",
      "Essa é a maior queda registrada desde que há estatísticas.",
    ],
    status: "error",
  },
  {
    label: "B",
    startS: 450,
    sentences: [
      "A dívida pública bruta já passou de 90 por cento do PIB.",
      "Se nada for feito, o país perderá o grau de investimento.",
    ],
    status: "pending",
  },
];

type ClaimStatus = "pending" | "checking" | "done" | "error" | "hidden";
interface ClaimSpec {
  seg: number; // índice em segs
  sentence: number; // índice da frase
  claim: string;
  status: ClaimStatus;
  verdict?: "verdadeiro" | "falso" | "impreciso" | "enganoso" | "sem_dados";
  explanation?: string;
  sources?: { title: string; url: string }[];
  confidence?: number;
  duplicateOf?: number; // índice em claims
  edited?: boolean;
}

const claimsSpec: ClaimSpec[] = [
  {
    seg: 1, sentence: 1,
    claim: "O número de leitos de UTI no estado do Candidato A aumentou de 2 mil para 5 mil nos últimos quatro anos.",
    status: "done", verdict: "verdadeiro", confidence: 0.9,
    explanation: "Os registros do cadastro de estabelecimentos de saúde (dados fictícios desta demonstração) indicam 2.040 leitos de UTI no início do período e 5.012 ao final, o que confirma a afirmação.",
    sources: [{ title: "Cadastro Nacional de Estabelecimentos de Saúde (exemplo)", url: "https://example.org/cnes" }, { title: "Boletim estadual de saúde (exemplo)", url: "https://example.org/boletim-saude" }],
  },
  {
    seg: 1, sentence: 2,
    claim: "A fila de espera por cirurgias eletivas no estado do Candidato A caiu pela metade nos últimos quatro anos.",
    status: "done", verdict: "impreciso", confidence: 0.7,
    explanation: "A fila caiu 31% no período, segundo os dados da secretaria estadual (fictícios). A redução é real, mas menor do que a metade citada.",
    sources: [{ title: "Painel de regulação da secretaria estadual (exemplo)", url: "https://example.org/painel-fila" }],
  },
  {
    seg: 1, sentence: 3,
    claim: "O Candidato B votou contra o orçamento da saúde em 2019.",
    status: "done", verdict: "enganoso", confidence: 0.75,
    explanation: "O Candidato B votou contra o projeto de lei orçamentária de 2019 como um todo, mas votou a favor da emenda que destinava recursos à saúde. O voto contrário não foi específico ao orçamento da saúde.",
    sources: [{ title: "Registro de votações da Câmara (exemplo)", url: "https://example.org/votacoes-2019" }],
  },
  {
    seg: 2, sentence: 1,
    claim: "O desemprego no país é o maior da série histórica.",
    status: "done", verdict: "falso", confidence: 0.92,
    explanation: "Segundo a série de taxa de desocupação (dados fictícios), o pico foi de 14,9% em 2021. A taxa mais recente é de 7,8%, bem abaixo do pico.",
    sources: [{ title: "Série histórica de desocupação (exemplo)", url: "https://example.org/pnad-desocupacao" }, { title: "Painel de indicadores do trabalho (exemplo)", url: "https://example.org/trabalho" }],
  },
  {
    seg: 2, sentence: 2,
    claim: "Cem milhões de pessoas têm plano de saúde privado no Brasil.",
    status: "done", verdict: "sem_dados", confidence: 0.3,
    explanation: "Não foi encontrada fonte confiável e atualizada que permita confirmar ou negar o número citado. Os dados disponíveis não são diretamente comparáveis.",
    sources: [],
  },
  {
    seg: 4, sentence: 0,
    claim: "Foram criados 3 mil novos leitos de UTI no estado do Candidato A em quatro anos.",
    status: "done", verdict: "verdadeiro", confidence: 0.9, duplicateOf: 0,
    explanation: "Equivalente a uma afirmação já checada: o número de leitos subiu de cerca de 2 mil para cerca de 5 mil.",
    sources: [{ title: "Cadastro Nacional de Estabelecimentos de Saúde (exemplo)", url: "https://example.org/cnes" }],
  },
  {
    seg: 6, sentence: 0,
    claim: "A inflação acumulada em doze meses no Brasil ficou abaixo de 5%.",
    status: "checking",
  },
  {
    seg: 7, sentence: 0,
    claim: "O orçamento federal destina mais de 30% do total à educação.",
    status: "error",
  },
  {
    seg: 7, sentence: 2,
    claim: "O gasto com juros da dívida pública cresceu mais de dez vezes em uma década.",
    status: "done", verdict: "falso", confidence: 0.8,
    explanation: "Os dados do Tesouro (fictícios) mostram crescimento nominal de 2,3 vezes no período, bem abaixo das dez vezes citadas.",
    sources: [{ title: "Relatório do Tesouro (exemplo)", url: "https://example.org/tesouro-juros" }],
  },
  {
    seg: 8, sentence: 0,
    claim: "A taxa de homicídios no estado do Candidato A caiu 40% desde o início do mandato.",
    status: "hidden", verdict: "falso", edited: true, confidence: 0.4,
    explanation: "Oculta pelo editor por falta de revisão (exemplo).",
    sources: [],
  },
  {
    seg: 9, sentence: 0,
    claim: "A dívida pública bruta do Brasil ultrapassou 90% do PIB.",
    status: "pending",
  },
];

async function main() {
  const c = await pool.connect();
  try {
    await c.query("BEGIN");
    await c.query("DELETE FROM debates WHERE slug = 'demo'");
    const candidates = [
      { id: A, name: "Candidato A", color: "#2b6cb0" },
      { id: B, name: "Candidato B", color: "#7b3fa0" },
    ];
    const lastSeg = segs[segs.length - 1];
    const d = await c.query(
      `INSERT INTO debates (slug, title, youtube_id, source_url, source_start_s, offset_s, candidates,
         status, live_text, live_speaker, live_audio_ms, worker_heartbeat)
       VALUES ('demo', $1, 'aqz-KE-bpKQ', 'https://www.youtube.com/watch?v=aqz-KE-bpKQ', 0, 0, $2::jsonb,
         'live', $3, 'B', $4, now())
       RETURNING id`,
      [
        "Debate de demonstração (dados fictícios)",
        JSON.stringify(candidates),
        "E eu quero lembrar que o endividamento do país precisa ser enfrentado com responsabilidade, porque",
        (lastSeg.startS + 80) * 1000,
      ],
    );
    const debateId: number = d.rows[0].id;

    await c.query(
      `INSERT INTO speaker_map (debate_id, label, person, source) VALUES
         ($1, 'A', $2, 'editor'), ($1, 'B', $3, 'ai'), ($1, 'C', 'mediador', 'ai')`,
      [debateId, A, B],
    );

    const segIds: number[] = [];
    const sentenceStarts: number[][] = [];
    for (const s of segs) {
      let t = s.startS * 1000;
      const sentences = s.sentences.map((text, i) => {
        const start = t;
        t += 6000 + Math.min(text.length, 90) * 60;
        return { i, start_ms: start, end_ms: t - 400, text };
      });
      sentenceStarts.push(sentences.map((x) => x.start_ms));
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
      segIds.push(r.rows[0].id);
    }

    const claimIds: number[] = [];
    for (const cl of claimsSpec) {
      const seg = segs[cl.seg];
      const r = await c.query(
        `INSERT INTO claims (debate_id, segment_id, start_ms, quote, claim, duplicate_of, status, verdict,
           explanation, sources, confidence, edited_by_editor)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::jsonb, $11, $12) RETURNING id`,
        [
          debateId,
          segIds[cl.seg],
          sentenceStarts[cl.seg][cl.sentence],
          seg.sentences[cl.sentence],
          cl.claim,
          cl.duplicateOf != null ? claimIds[cl.duplicateOf] : null,
          cl.status,
          cl.verdict ?? null,
          cl.explanation ?? null,
          JSON.stringify(cl.sources ?? []),
          cl.confidence ?? null,
          cl.edited ?? false,
        ],
      );
      claimIds.push(r.rows[0].id);
    }

    await c.query("COMMIT");
    console.log(`Debate "demo" criado (id ${debateId}): ${segs.length} segmentos, ${claimsSpec.length} checagens.`);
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
