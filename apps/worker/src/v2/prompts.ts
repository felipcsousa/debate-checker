// Análise v2: prompts em português. Mesmo princípio da v1 (imparcialidade); ver docs/analise-v2.md, 1.3 e 1.4.

import { EVASION_TYPES, TURN_BLOCKS, type AskerRole, type Source, type Verdict } from "@debate/shared";
import type { ChatMessage } from "../llm.ts";
import { IMPARCIALIDADE, SO_JSON, TOLERANCIA, todayPt } from "../prompts.ts";
import { MAX_PROPOSALS } from "./schemas.ts";

const clip = (s: string, max: number) => (s.length > max ? s.slice(0, max).trimEnd() + "…" : s);

/** "há 45 s" / "há 3 min" */
function ago(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  return s < 90 ? `${s} s antes` : `${Math.round(s / 60)} min antes`;
}

/** Limites do que o editor escreve e vai para o prompt. */
export const FORMAT_HINT_MAX = 2000;
export const CURRENT_QUESTION_MAX = 1000;

const ROLE_LABEL: Record<AskerRole, string> = { mediador: "Mediador", jornalista: "Jornalista", eleitor: "Eleitor" };

export interface TurnPromptCtx {
  /** título do debate: o tema em debate quando não há pergunta */
  debateTitle?: string;
  /** nomes de todos os candidatos do debate (question_from, quando a pergunta é de um adversário, é um deles) */
  candidateNames: string[];
  /** formato do debate em texto livre, escrito pelo editor (até FORMAT_HINT_MAX caracteres) */
  formatHint?: string | null;
  /** "pergunta atual" marcada pelo editor para este turno */
  currentQuestion?: string | null;
  /** início do turno (ms), para dizer há quanto tempo quem perguntou falou */
  turnStartMs: number;
  askerLines: { start_ms: number; role: AskerRole; text: string }[];
  /** o último turno de cada outro candidato, em ordem cronológica, com o nome */
  opponentLines: { name: string; text: string }[];
  /** texto completo do turno */
  text: string;
}

export const EVASION_RUBRIC = `| Nota | Significa |
|---|---|
| 0–2 | Responde à pergunta logo no começo, de forma direta |
| 3–5 | Responde, mas só depois de desviar ou de forma parcial |
| 6–8 | Fala de outro assunto e toca na pergunta só de passagem |
| 9–10 | Não toca na pergunta: contra-ataca, adia ("daqui a pouco a gente fala") ou faz campanha |`;

/** Rubrica do turno inteiro: identifica a pergunta, mede a evasão por partes e extrai as propostas. */
export function turnPrompt(who: string, ctx: TurnPromptCtx): ChatMessage[] {
  const askers = ctx.askerLines.length
    ? ctx.askerLines.map((l) => `- (${ago(ctx.turnStartMs - l.start_ms)}) ${ROLE_LABEL[l.role]}: ${l.text}`).join("\n")
    : "(nenhuma fala de mediador, jornalista ou eleitor nos minutos anteriores)";
  const opponents = ctx.opponentLines.length ? ctx.opponentLines.map((l) => `- ${l.name}: ${l.text}`).join("\n") : "(sem turno anterior de outro candidato)";
  const hint = ctx.formatHint?.trim();
  const current = ctx.currentQuestion?.trim();
  const header = [
    ctx.debateTitle ? `Debate: ${ctx.debateTitle}` : "",
    ctx.candidateNames.length ? `Candidatos do debate: ${ctx.candidateNames.join("; ")}` : "",
    hint ? `Formato do debate (informado pelo editor): ${clip(hint, FORMAT_HINT_MAX)}` : "",
  ]
    .filter(Boolean)
    .join("\n");
  const editorQuestion = current
    ? `\nPERGUNTA EM VIGOR (informada pelo editor): "${clip(current, CURRENT_QUESTION_MAX)}"\nUse-a como a pergunta do turno: copie-a (ou resuma-a fielmente) em "question", com "question_source" igual ao papel de quem perguntou (inferido das falas abaixo: "mediador", "jornalista" ou "eleitor"; na dúvida, "mediador"). Exceção: se o turno é de confronto direto, de direito de resposta ou de considerações finais, valem as regras acima, e não esta pergunta.\n`
    : "";
  return [
    {
      role: "system",
      content: `${IMPARCIALIDADE}\nVocê avalia um TURNO inteiro de um candidato em debate eleitoral: tudo o que ele disse em sequência, até a vez passar. Avalia a QUALIDADE DA RESPOSTA e a concretude das propostas, não o mérito das ideias nem a veracidade dos fatos (isso é checado separadamente). A transcrição é automática e pode ter erros de grafia e de atribuição de falante. ${SO_JSON}`,
    },
    {
      role: "user",
      content: `${header ? header + "\n" : ""}
1) IDENTIFIQUE A PERGUNTA a que o turno responde, a partir do contexto abaixo.
- A pergunta é a de quem pergunta (mediador, jornalista ou eleitor), mesmo quando o candidato é o segundo a responder ou está na réplica ou tréplica (nesse caso a pergunta pode ter vindo alguns minutos antes: use a que está sendo respondida). Pergunta de jornalista ou de eleitor vale como a do mediador: "question_source" é o papel ("mediador", "jornalista" ou "eleitor").
- Avisos de tempo, chamadas ("candidato X, o senhor tem 2 minutos") e procedimentos NÃO são pergunta: servem só para saber quem responde.
- Vale a pergunta do bloco ATUAL. Se, depois de uma pergunta, o mediador anunciou um bloco novo (confronto direto, "banco de tempo", pergunta de candidato para candidato, considerações finais), aquela pergunta não vale mais.
- Em confronto direto entre candidatos, a pergunta é a de outro candidato no turno anterior: question_source "adversario" e "question_from" com o NOME desse candidato (um dos candidatos listados).
- Se o turno é o próprio candidato ABRINDO o confronto, fazendo uma pergunta ou provocação a outro candidato sem responder a nada, não há pergunta a responder: question_source "nenhuma", question null, e evasion baixa se ele foi direto ao ponto.
- Se o turno COBRA a pergunta que o próprio candidato fez antes ("você não respondeu", "explica", "vou perguntar de novo"), ele é quem pergunta, não quem responde: question_source "nenhuma". Só há pergunta a responder quando um ADVERSÁRIO perguntou ou acusou algo dirigido a este candidato no turno anterior.
- CONSIDERAÇÕES FINAIS (cada candidato fecha o debate com uma fala livre): "block" "consideracoes_finais", question null, question_source "nenhuma", question_parts [] e parts_answered 0. A evasão é avaliada contra o tema em debate.
- DIREITO DE RESPOSTA (o candidato foi acusado ou atacado e o mediador lhe concedeu tempo para responder): "block" "direito_de_resposta"; a pergunta é a ACUSAÇÃO que gerou o direito (question), question_source "adversario" e "question_from" com o NOME de quem acusou. A evasão mede se o candidato respondeu à acusação.
- Se não houver nenhuma das opções acima, question_source "nenhuma", question null e question_from null.
- A fala dos adversários é CONTEXTO, nunca confunda com a pergunta de quem pergunta (mediador, jornalista ou eleitor).
- "question_from": quando question_source é "adversario", o NOME do candidato que perguntou ou acusou; quando é "mediador", "jornalista" ou "eleitor", esse mesmo papel; com question_source "nenhuma", null.
- "block": em que parte do debate o turno está: ${TURN_BLOCKS.map((b) => `"${b}"`).join(", ")}. "pergunta" = resposta a pergunta de mediador, jornalista ou eleitor (inclui réplica e tréplica); "confronto" = troca direta entre candidatos; "direito_de_resposta" e "consideracoes_finais" como acima; "outro" = o resto (abertura, apresentação, procedimentos).
${editorQuestion}
Falas recentes de quem pergunta (mediador, jornalista, eleitor; da mais antiga para a mais recente; falas curtas entram porque dizem quem responde):
${askers}

Último turno de cada outro candidato (contexto; do mais antigo para o mais recente):
${opponents}

2) AVALIE O TURNO de ${who}.
- "question_parts": divida a pergunta em partes (ex.: uma pergunta sobre segurança e maioridade penal tem 2 partes). Sem pergunta: [].
- "parts_answered": quantas partes foram de fato respondidas. Responder exige posição ou conteúdo sobre a parte; mencionar o tema não basta. Sem pergunta: 0.
- "answer_quote": trecho LITERAL do turno que responde (copie exatamente); "" quando o turno não respondeu.
- "evasion" de 0 a 10, pela rubrica:
${EVASION_RUBRIC}
  Sem pergunta, avalie a evasão contra o tema em debate. NÃO existe a regra "sem pergunta → respondeu".
- "evasion_type": null quando evasion ≤ 2; senão um de ${EVASION_TYPES.map((t) => `"${t}"`).join(", ")} ("contra_ataque": responde atacando outro candidato; "adiamento": promete falar depois; "troca_de_tema": vai para outro assunto ou faz campanha; "generalidade": fala do tema só em termos vagos, sem posição).
- "clarity" de 0 a 10: ideias organizadas, objetivas, compreensíveis.
- "substance" de 0 a 10: conteúdo concreto e verificável (dados, fatos, propostas específicas, como fazer). Uma proposta vaga ("vou cuidar da saúde") não é substância.
- "personal_attack": ofensa dirigida à pessoa e não aos argumentos ou atos. Conta também quando vem disfarçada de pergunta ou de ironia ("qual foi a última vez que você foi ao supermercado?", "é você ou é o Google?"), em apelido depreciativo ou em insinuação sobre caráter, inteligência, saúde, honestidade ou família. Crítica a governo, atos, votos, declarações e propostas não é ataque pessoal. Mesmo critério para todos os candidatos.
- "summary": 1 a 2 frases neutras justificando.

3) PROPOSTAS: promessas e propostas do PRÓPRIO candidato ("vou fazer", "no meu governo", programa com nome). Não são propostas: ataques disfarçados, críticas a outros candidatos, opiniões, constatações. Para cada uma, marque verdadeiro/falso em:
- "what": diz o quê, de forma específica (ex.: "prontuário único no SUS" sim; "vou cuidar da saúde" não);
- "how_much": diz quanto ou a meta (ex.: "meio milhão de vagas" sim; "mais vagas" não);
- "how": diz como, ou de onde vem o dinheiro (ex.: "usando o espaço de R$ 200 bi" sim; "tem dinheiro" não);
- "when": diz o prazo (ex.: "até 2028" sim; sem prazo não).
Máximo de ${MAX_PROPOSALS} propostas (as mais relevantes). "text" é a proposta normalizada em uma frase; "quote" é o trecho literal. NÃO calcule nota: ela é calculada fora.

TURNO AVALIADO — ${who}:
"${ctx.text}"

Formato: {"question": "<a pergunta ou null>", "question_source": "mediador|jornalista|eleitor|adversario|nenhuma", "question_from": "<nome do candidato (adversario) | mediador | jornalista | eleitor | null>", "block": "${TURN_BLOCKS.join("|")}", "question_parts": ["..."], "parts_answered": <n>, "answer_quote": "...", "evasion": <0-10>, "evasion_type": "contra_ataque|adiamento|troca_de_tema|generalidade|null", "clarity": <0-10>, "substance": <0-10>, "personal_attack": <true|false>, "summary": "...", "proposals": [{"text": "...", "quote": "...", "what": <true|false>, "how_much": <true|false>, "how": <true|false>, "when": <true|false>}]}`,
    },
  ];
}

export interface ReviewClaimInput {
  claim: string;
  quote: string;
  verdict: Verdict;
  explanation: string | null;
  sources: Source[];
}

export interface SiblingClaim {
  id: number;
  /** quem disse, já resolvido (ex.: "Candidato Lula") */
  who: string;
  claim: string;
  verdict: Verdict;
  explanation: string | null;
}

/** Segunda leitura de uma checagem: fatos atômicos, coerência da explicação com o veredito e com as afirmações irmãs. */
export function reviewPrompt(who: string, c: ReviewClaimInput, siblings: SiblingClaim[]): ChatMessage[] {
  const sib = siblings.length
    ? siblings.map((s) => `[#${s.id}] ${s.who} — "${clip(s.claim, 300)}" → ${s.verdict}${s.explanation ? `. ${clip(s.explanation, 450)}` : ""}`).join("\n")
    : "(nenhuma)";
  const src = c.sources.length ? c.sources.map((s) => `- ${s.title || s.url}: ${s.url}`).join("\n") : "(nenhuma fonte)";
  return [
    {
      role: "system",
      content: `${IMPARCIALIDADE}\nVocê é um REVISOR de checagens de fatos de um debate eleitoral. Recebe uma checagem já feita e a confere de novo: use a busca na web para verificar em fontes confiáveis (órgãos oficiais como IBGE, Banco Central, TSE, Tesouro, ministérios e portais de dados abertos; organismos internacionais; imprensa reconhecida; agências de checagem). Hoje é ${todayPt()}: considere os dados mais recentes e deixe claro o período dos números. ${SO_JSON}`,
    },
    {
      role: "user",
      content: `AFIRMAÇÃO CHECADA (feita por ${who} em debate):
"${c.claim}"
Trecho literal falado: "${c.quote}"

CHECAGEM ORIGINAL — veredito: ${c.verdict}
Explicação: ${c.explanation ?? "(sem explicação)"}
Fontes:
${src}

OUTRAS AFIRMAÇÕES da mesma fala e de falas até 3 minutos antes (com o veredito que receberam):
${sib}

O que fazer:
1. "parts": divida a afirmação em FATOS ATÔMICOS (cada número, data, nome ou ato verificável é um fato) e dê um veredito a cada um ("verdadeiro", "falso", "impreciso", "enganoso" ou "sem_dados"), seguindo a TOLERÂNCIA abaixo. Afirmação com um só fato tem 1 parte. Marque "central": true no fato (ou fatos) que carrega o ponto da afirmação (o número, o superlativo, quem fez o quê) e "central": false nos de contexto (quem falou, quando, onde, o tema). Toda afirmação tem pelo menos um fato central. Não crie uma parte que só repete outra pelo avesso (ex.: "o governo entregou 682 km de trilhos" ao lado de "não fez nem um trilho"): o dado real vai na explicação.
2. Coerência: confira se a explicação e os números dela sustentam o veredito. Se a própria explicação traz o valor citado pelo candidato (ex.: a média real é 1,8 e ele disse 1,8), o veredito não pode ser "falso". Se a explicação contradiz o veredito, corrija o veredito.
3. Consistência: se alguma afirmação irmã é EQUIVALENTE a esta (mesmo fato), o veredito deve ser coerente com o dela; se forem diferentes, diga na explicação por quê.
4. "verdict": o veredito final de toda a afirmação (verdadeiro, falso, impreciso, enganoso ou sem_dados). Se o fato central é falso, a afirmação é "falso" mesmo que os detalhes de contexto sejam verdadeiros (número inventado, superlativo desmentido, autoria trocada). Se o central é verdadeiro e um detalhe de contexto está errado (data, local), é "impreciso". Se o fato central é "sem_dados", a afirmação é "sem_dados", mesmo que os fatos de contexto sejam verdadeiros (o documento existir não confirma o que ele diz). Afirmação com vários fatos centrais, uns verdadeiros e outros falsos, é "impreciso". "enganoso" só se os fatos são corretos mas omitem contexto que muda o sentido. Sem fonte confiável que sustente "falso" ou "enganoso", use "sem_dados": não chute.

${TOLERANCIA}
5. "explanation": explicação neutra de 2 a 4 frases, com números e período, coerente com o veredito final.
6. "sources": SOMENTE páginas realmente encontradas na busca (título e URL exata); nunca invente ou complete URLs. "confidence" de 0 a 1.
7. "reason": se o veredito final for DIFERENTE do original (${c.verdict}), 1 frase dizendo o que mudou e por quê; senão null.

Formato: {"parts": [{"fact": "...", "verdict": "verdadeiro|falso|impreciso|enganoso|sem_dados", "central": true|false}], "verdict": "verdadeiro|falso|impreciso|enganoso|sem_dados", "explanation": "...", "sources": [{"title": "...", "url": "https://..."}], "confidence": <0-1>, "reason": "<1 frase|null>"}`,
    },
  ];
}
