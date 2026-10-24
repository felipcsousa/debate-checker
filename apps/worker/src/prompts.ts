// Prompts em português. Princípio comum: imparcialidade, nenhum candidato é favorecido;
// os mesmos critérios valem para todos, independentemente de partido, ideologia ou nome.

import type { Candidate } from "@debate/shared";
import type { ChatMessage } from "./llm.ts";
import type { DecisionQuestions } from "./decision.ts";

export const IMPARCIALIDADE = `Você é imparcial e apartidário. Aplique exatamente os mesmos critérios a todos os participantes, sem considerar partido, ideologia, popularidade ou o nome de quem fala. Não emita opinião política, não faça juízo de valor sobre propostas e não use adjetivos carregados. Seja factual, sóbrio e conciso.`;

export const SO_JSON = `Responda APENAS com um objeto JSON válido, sem texto antes ou depois e sem cercas de código.`;

/** Quanto erro cabe em cada veredito: arredondar não é "impreciso", e errar a escala não é só "impreciso". */
export const TOLERANCIA = `TOLERÂNCIA (aplique antes de escolher o veredito):
- Números: compare o valor dito com o dado oficial. Desvio de até 10%, ou até 15% quando é o arredondamento natural do número que o falante usou ("R$ 12 mil" para R$ 11.865; "1 milhão" para 1,1 milhão), é "verdadeiro": cite o valor exato na explicação. Desvio entre 10% e 30% é "impreciso". Desvio acima de 30%, ordem de grandeza errada ou unidade que muda a escala (caixas × comprimidos, horas × dias) é "falso".
- Taxas e percentuais (crescimento do PIB, desemprego, inflação, juros): quando o valor real é menor que 10%, esta regra vale no lugar da anterior e se usa a diferença em pontos percentuais. Até 0,5 p.p. é "verdadeiro" ("3%" para 2,6%); até 1,5 p.p. é "impreciso"; acima disso é "falso".
- "Mais de X" ou "acima de X" é verdadeiro se o valor real for pelo menos X. "Quase X" é verdadeiro se o real estiver entre 85% de X e X. "Cerca de" e "por volta de" têm tolerância de 10%.
- Tendência invertida (diz que cresceu e caiu, ou o contrário) é "falso", mesmo com números próximos. "Nunca", "nenhum", "sempre" ou "único" desmentidos por um contraexemplo relevante é "falso".
- Período ou autoria trocados de um jeito que muda o sentido (dado de outro governo ou de outro ano, mérito de outra pessoa ou órgão) é "falso". Data errada em poucos meses, sem mudar a conclusão, é detalhe.
- Nome próprio mal transcrito e palavra coloquial que não muda o fato não rebaixam o veredito.
- Não encontrou o dado que decide a afirmação: é "sem_dados", nunca "impreciso".`;

export interface ContextLine {
  who: string; // nome já resolvido (ex.: "Candidato Lula", "Mediador", "Falante B (não identificado)")
  text: string;
}

function ctxBlock(lines: ContextLine[], maxChars = 500): string {
  if (!lines.length) return "(sem contexto anterior)";
  return lines.map((l) => `- ${l.who}: ${l.text.length > maxChars ? l.text.slice(0, maxChars) + "…" : l.text}`).join("\n");
}

export function todayPt(): string {
  return new Date().toLocaleDateString("pt-BR", { timeZone: "America/Sao_Paulo", day: "numeric", month: "long", year: "numeric" });
}

export interface SpeakerContextLine {
  label: string | null; // rótulo do diarizador desse trecho
  who: string; // falante já resolvido ("Candidato Lula", "Mediador", "Falante C (não identificado)")
  text: string;
}

export interface SpeakerPromptInput {
  /** rótulo do diarizador do trecho alvo */
  label: string;
  /** a quem esse rótulo foi atribuído nas falas anteriores, ex.: "Lula (4 falas), Bolsonaro (1 fala)"; vazio se nada ainda */
  labelHistory: string;
  /** últimos trechos, em ordem cronológica, com o falante já resolvido */
  context: SpeakerContextLine[];
  target: string;
  /** título do debate, quando conhecido (contexto: qual debate é) */
  debateTitle?: string;
}

/** Atribuição do falante de UMA fala (o rótulo do diarizador é só uma pista fraca). */
export function speakerPrompt(candidates: Candidate[], input: SpeakerPromptInput): ChatMessage[] {
  const list = candidates.map((c) => `- id "${c.id}": ${c.name}${c.party ? ` (${c.party})` : ""}`).join("\n");
  const ctx = input.context.length
    ? input.context
        .map((l) => `- [rótulo ${l.label ?? "?"}] ${l.who}: ${l.text.length > 300 ? l.text.slice(0, 300) + "…" : l.text}`)
        .join("\n")
    : "(sem trechos anteriores)";
  const target = input.target.length > 1200 ? input.target.slice(0, 1200) + "…" : input.target;
  return [
    {
      role: "system",
      content: `${IMPARCIALIDADE}\nVocê identifica QUEM DISSE cada fala de um debate eleitoral${input.debateTitle ? ` (${input.debateTitle})` : ""} transcrito automaticamente. O transcritor separa as vozes em rótulos genéricos ("A", "B"...) sem saber os nomes, e erra com frequência: às vezes junta vozes diferentes (por exemplo, dois candidatos) sob o mesmo rótulo. Por isso o rótulo é só uma pista fraca; decida pelo conteúdo e pelo fluxo do debate. ${SO_JSON}`,
    },
    {
      role: "user",
      content: `Participantes:\n${list}\n- "mediador": quem conduz o debate, faz perguntas, passa a palavra e controla o tempo\n- "jornalista": jornalista convidado que faz perguntas aos candidatos (não conduz o debate)\n- "eleitor": eleitor que faz uma pergunta (na plateia, ao vivo ou em vídeo gravado)\n- "outro": qualquer outra pessoa que participa do debate e não se encaixa nas anteriores (jornalista de bancada comentando, plateia)\n- "intervalo": NÃO é debate — intervalo comercial, anúncio, jingle, chamada/promo da emissora, vinheta, mensagem de patrocinador, música, enchimento de abertura ou encerramento do programa. Pistas: comercial ou propaganda de produto, marca, loja, banco, governo ou serviço (preços, ofertas, "ligue já", "baixe o app", "acesse o site", "compre"); "oferecimento", "patrocínio", "apoio", "publicidade"; chamadas e vinhetas da emissora ("assista", "não perca", "a seguir", "logo mais", "fique ligado", grade de programação, outros programas, telejornal, novela); jingle, música, letra de música, locução institucional; "voltamos já", "estamos em intervalo", "retornamos em instantes"; encerramento ou abertura de programa sem relação com o debate. Se a fala tem esse perfil, responda "intervalo" mesmo que o rótulo do transcritor seja o de um candidato ou do mediador. Não confunda com o mediador anunciando o intervalo do debate ("vamos a um breve intervalo"): isso ainda é do mediador.\n\nPistas fortes (use o conteúdo da fala):\n- O mediador passa a palavra ("candidato Fulano, o senhor tem dois minutos", "sua vez, candidato X", "direito de resposta ao candidato Y"): a PRÓXIMA fala de candidato é dessa pessoa.\n- Fala em primeira pessoa sobre o próprio governo, partido, biografia, propostas ("no meu governo", "o nosso partido", "quando fui presidente/ministro/governador").\n- Outro candidato é citado em segunda ou terceira pessoa ("o senhor", "o candidato fulano", "o governo dele"): quem fala NÃO é a pessoa citada.\n- Em réplica e tréplica os candidatos se alternam; depois de uma fala longa de um candidato, a resposta costuma ser de outro candidato.\n- Perguntas, avisos de tempo e transições ("vamos ao próximo bloco") são do mediador. Só use "jornalista" ou "eleitor" quando a pessoa é apresentada ou se apresenta assim (ex.: "a pergunta agora é da jornalista Fulana", "sou eleitor de Recife"); candidato que pergunta a outro candidato continua sendo o candidato.\n\nPista fraca: o rótulo do transcritor. O rótulo [${input.label}] foi atribuído até agora a: ${input.labelHistory || "(ninguém ainda)"}. Lembre que ele pode ter juntado vozes diferentes; só confie nele quando o conteúdo não indicar o contrário.\n\nÚltimos trechos, em ordem (com o falante já identificado):\n${ctx}\n\nFALA A IDENTIFICAR — rótulo [${input.label}]:\n"${target}"\n\nQuem disse esta fala? Se as pistas não bastarem, responda "incerto" (não chute). "confidence" de 0 a 1 = sua confiança.\nFormato: {"person": "<id de um candidato | mediador | jornalista | eleitor | outro | intervalo | incerto>", "confidence": <0-1>, "reason": "<1 frase curta com a pista usada>"}`,
    },
  ];
}

/** Entrada para o modelo de decisão (Jev): `state` em pt-BR + uma pergunta de escolha. */
export function speakerDecision(
  candidates: Candidate[],
  input: SpeakerPromptInput & { debateTitle?: string },
): { state: string[]; questions: DecisionQuestions } {
  const who = candidates.map((c) => `${c.name}${c.party ? ` (${c.party})` : ""} [id "${c.id}"]`).join("; ");
  const state: string[] = [
    `Debate eleitoral transcrito automaticamente${input.debateTitle ? `: ${input.debateTitle}` : ""}. Participantes: candidatos ${who}; o mediador (jornalista que conduz o debate); eventualmente jornalistas convidados e eleitores que fazem perguntas; e outras pessoas. A transmissão ao vivo também inclui intervalos comerciais, anúncios, vinhetas e chamadas da emissora, que não fazem parte do debate. O transcritor separa as vozes em rótulos genéricos ("A", "B"...) e às vezes junta vozes diferentes no mesmo rótulo.`,
  ];
  if (input.context.length) {
    state.push("Falas anteriores, em ordem, com o falante já identificado:");
    for (const l of input.context) {
      state.push(`${l.who} [rótulo ${l.label ?? "?"}]: ${l.text.length > 300 ? l.text.slice(0, 300) + "…" : l.text}`);
    }
  } else {
    state.push("(Sem falas anteriores.)");
  }
  state.push(
    input.labelHistory
      ? `Pista fraca: o rótulo [${input.label}] do transcritor foi atribuído até agora a: ${input.labelHistory}. Lembre que o transcritor às vezes junta vozes diferentes no mesmo rótulo; só confie nele se o conteúdo não indicar o contrário.`
      : `Pista fraca: o rótulo [${input.label}] do transcritor ainda não foi atribuído a ninguém. O transcritor às vezes junta vozes diferentes no mesmo rótulo.`,
  );
  state.push(`Fala a classificar (rótulo [${input.label}]): ${input.target.length > 4000 ? input.target.slice(0, 4000) + "…" : input.target}`);
  const criteria: Record<string, string> = {};
  for (const c of candidates) criteria[c.id] = `${c.name}${c.party ? `, candidato do ${c.party}` : ", candidato"}`;
  criteria["mediador"] = "jornalista que conduz o debate: faz perguntas, passa a palavra e controla o tempo";
  criteria["jornalista"] = "jornalista convidado que faz perguntas aos candidatos (não conduz o debate); só quando é apresentado ou se apresenta assim, nunca um candidato perguntando a outro candidato";
  criteria["eleitor"] = "eleitor que faz uma pergunta (na plateia, ao vivo ou em vídeo gravado); só quando se apresenta ou é apresentado assim, nunca um candidato";
  criteria["outro"] = "qualquer outra pessoa que participa do debate e não se encaixa nas anteriores (jornalista de bancada comentando, plateia)";
  criteria["intervalo"] = "NÃO é debate: intervalo comercial, anúncio, jingle, chamada ou promo da emissora, vinheta, mensagem de patrocinador, música, enchimento de abertura ou encerramento do programa. Pistas: comercial ou propaganda de produto, marca, loja, banco, governo ou serviço (preços, ofertas, \"ligue já\", \"baixe o app\", \"acesse o site\", \"compre\"); \"oferecimento\", \"patrocínio\", \"apoio\", \"publicidade\"; chamadas e vinhetas da emissora (\"assista\", \"não perca\", \"a seguir\", \"logo mais\", \"fique ligado\", grade de programação, outros programas, telejornal, novela); jingle, música, letra de música, locução institucional; \"voltamos já\", \"estamos em intervalo\", \"retornamos em instantes\"; encerramento ou abertura de programa sem relação com o debate. Escolha esta opção sempre que a fala tiver esse perfil, mesmo que o rótulo do transcritor seja de um candidato ou do mediador. O mediador anunciando o intervalo do debate continua sendo do mediador.";
  return {
    state,
    questions: {
      speaker: {
        type: "choice",
        instructions:
          "Quem disse a fala a classificar? Pistas: o mediador passa a palavra ao próximo candidato (\"candidato X, o senhor tem...\", \"sua vez, candidato Y\"), então a próxima fala de candidato é dessa pessoa; falas em primeira pessoa sobre o próprio governo, partido ou biografia são do próprio candidato; outro candidato é tratado por \"o senhor\" ou citado em terceira pessoa, então quem fala não é ele; na réplica os candidatos se alternam; perguntas, avisos de tempo e transições são do mediador (perguntas de jornalistas convidados e de eleitores têm opção própria, mas Só use \"jornalista\" ou \"eleitor\" quando a pessoa é apresentada ou se apresenta assim (ex.: \"a pergunta agora é da jornalista Fulana\", \"sou eleitor de Recife\"); candidato que pergunta a outro candidato continua sendo o candidato.); propaganda, patrocínio, chamadas da emissora, vinhetas e músicas são \"intervalo\".",
        criteria,
      },
    },
  };
}

export function qualityPrompt(who: string, previous: ContextLine[], lastQuestion: string | null, segmentText: string): ChatMessage[] {
  return [
    {
      role: "system",
      content: `${IMPARCIALIDADE}\nVocê avalia a QUALIDADE DA RESPOSTA de um participante de debate eleitoral, não o mérito de suas ideias nem a veracidade dos fatos (isso é checado separadamente). ${SO_JSON}`,
    },
    {
      role: "user",
      content: `Critérios (aplicados a todos igualmente):
- Respondeu ao que foi perguntado ou ao ponto em discussão? (answered_question)
- Clareza: ideias organizadas, objetivas, compreensíveis (clarity, 0 a 10).
- Evasão: desvia do tema, muda de assunto, responde outra pergunta (evasion, 0 = enfrentou o tema, 10 = fugiu totalmente).
- Substância: a fala traz conteúdo concreto e verificável — dados, fatos, propostas específicas, explicação de como fazer — ou é vaga, genérica, slogan, frase de efeito, "abobrinha" (substance, 0 = vazia, 10 = muito concreta).
- Ataque pessoal: ofensa ou ataque dirigido à pessoa e não aos argumentos/atos, inclusive disfarçado de pergunta, ironia, apelido depreciativo ou insinuação sobre caráter, inteligência, saúde, honestidade ou família (personal_attack).
- Nota geral (score, 0 a 10), levando em conta os critérios acima; não premie nem puna posições políticas. Quando não houver pergunta clara, avalie clareza e objetividade do argumento e deixe answered_question como true se a fala for coerente com o debate em curso.

Pergunta ou fala anterior a que esta fala reage:
${lastQuestion ? `"${lastQuestion.slice(0, 700)}"` : "(não identificada)"}

Contexto recente:
${ctxBlock(previous, 350)}

FALA AVALIADA — ${who}:
"${segmentText}"

Formato: {"score": <0-10>, "answered_question": <true|false>, "clarity": <0-10>, "evasion": <0-10>, "substance": <0-10>, "personal_attack": <true|false>, "summary": "<1 a 2 frases neutras justificando a nota>", "question": "<a pergunta ou ponto a que a fala respondia, ou null>"}`,
    },
  ];
}

/** `question` e `lines`: a fala a que o trecho reage e as últimas falas, só para entender nomes, pronomes e a pergunta. */
export function extractionPrompt(
  who: string,
  numberedSentences: string,
  known: { id: number; claim: string }[],
  maxClaims: number,
  question: string | null,
  lines: ContextLine[],
): ChatMessage[] {
  const knownBlock = known.length ? known.map((k) => `[#${k.id}] ${k.claim}`).join("\n") : "(nenhuma ainda)";
  return [
    {
      role: "system",
      content: `${IMPARCIALIDADE}\nVocê extrai de falas de debate apenas as AFIRMAÇÕES VERIFICÁVEIS com dados públicos. ${SO_JSON}`,
    },
    {
      role: "user",
      content: `Extraia somente afirmações checáveis com dados públicos: números e estatísticas, fatos históricos, atos de governo, votações, leis, citações atribuídas a pessoas ou instituições.
Extraia também:
- ACUSAÇÕES CONCRETAS contra adversários ou terceiros quando citam fato checável: valores, pessoas, casos, investigações, prisões, condenações, datas (ex.: "fulano recebeu R$ X de beltrano", "o golpe foi de X bilhões");
- COMPARAÇÕES entre governos ou períodos com número ou fato concreto (ex.: "no meu governo o desemprego caiu, no dele subiu");
- SUPERLATIVOS e RECORDES factuais ("o maior da história", "recorde", "pela primeira vez", "o único");
- FEITOS DO PRÓPRIO GOVERNO com número ou ato concreto (programas, obras, leis sancionadas, valores pagos);
- o que o ADVERSÁRIO disse, votou, propôs ou fez ("ele já falou que quer privatizar 95% das estatais" → afirmação sobre o que o adversário disse);
- PERGUNTAS RETÓRICAS e COBRANÇAS que PRESSUPÕEM um fato: extraia o fato pressuposto como afirmação do falante ("explica os R$ X milhões do empresário Fulano que você disse que não pegou" → "o candidato adversário recebeu R$ X milhões do empresário Fulano"). Só quando o falante dá o fato como certo. NÃO extraia de pergunta que só pergunta se algo aconteceu ("você recebeu dinheiro de Fulano?"), de pergunta irônica ou que devolve a acusação do adversário ("e você, quanto recebeu?"), nem de fala hipotética ou de confissão imaginada ("diga: eu peguei o dinheiro para sustentar meu irmão"): aí não há afirmação do falante.
A fala vem de transcrição automática: nomes próprios podem estar grafados errado (ex.: "Vocaro"/"Vuocar" = Vorcaro). Corrija pelo contexto no "claim" quando o nome for inequívoco; isso não torna a afirmação ambígua.
NÃO extraia: opiniões, promessas, previsões, juízos de valor, xingamentos e ataques genéricos sem fato concreto ("corrupto", "mentiroso"), retórica sem fato pressuposto, frases incompletas, fatos triviais de conhecimento geral que ninguém contesta (tamanho da população, regras básicas da eleição como "o voto é secreto"), nem afirmações cujo conteúdo dependa de adivinhar o que o falante quis dizer.
Cada afirmação tem de estar dita na frase indicada em "sentence_index", pelo próprio falante: o contexto anterior serve só para entender nomes e pronomes; nunca transforme em afirmação do falante algo que só o mediador ou o adversário disse (se o falante nega o que o outro disse, a afirmação é a negação dele, não a acusação do outro).
Liste TODAS as afirmações checáveis distintas do trecho, até o máximo de ${maxClaims}; não pare na primeira. Uma mesma frase pode conter mais de uma afirmação, e números diferentes na mesma fala são afirmações diferentes. Se não houver nenhuma, devolva a lista vazia.

Para cada afirmação:
- "sentence_index": número da frase indicado entre colchetes;
- "quote": trecho LITERAL da frase (copie exatamente, sem alterar);
- "claim": a afirmação reescrita de forma AUTOCONTIDA — diga quem, o quê, quando e onde, sem pronomes soltos ("ele", "isso", "nosso governo": substitua por quem de fato se refere, com base em quem fala e no contexto);
- "duplicate_of": o id (número, sem '#') de uma afirmação já registrada que seja EQUIVALENTE (mesmo fato e mesmos números), ou null.

Afirmações já registradas deste mesmo falante neste debate:
${knownBlock}

CONTEXTO ANTERIOR (não extraia daqui; use só para entender nomes, pronomes e a que a fala responde):
Pergunta ou fala a que o trecho reage: ${question ? `"${question.slice(0, 700)}"` : "(não identificada)"}
${ctxBlock(lines, 400)}

Quem fala: ${who}
Frases:
${numberedSentences}

Formato: {"claims": [{"sentence_index": <n>, "quote": "...", "claim": "...", "duplicate_of": <id|null>}]}`,
    },
  ];
}

/** Título público de uma checagem já concluída: resume o veredito dado, não o reavalia. */
export function headlinePrompt(who: string, claim: string, verdict: string, explanation: string): ChatMessage[] {
  return [
    {
      role: "system",
      content: `${IMPARCIALIDADE}\nVocê é um editor de checagens de fatos e escreve o título que o público vai ler. ${SO_JSON}`,
    },
    {
      role: "user",
      content: `AFIRMAÇÃO CHECADA (feita por ${who}):
"${claim}"

Veredito já decidido: "${verdict}"
Explicação da checagem: ${explanation}

Escreva o título da checagem: uma frase de conclusão neutra, como o público vai ler, com até 120 caracteres.
Regras: seja coerente com o veredito dado e com a explicação, sem reavaliar a afirmação nem buscar informação nova; sem opinião; sem adjetivos sobre o falante; em português; sem aspas nem ponto de exclamação.

Formato: {"headline": "..."}`,
    },
  ];
}

/** `where`: onde a fala aconteceu (a checagem de redes passa "em publicação nas redes sociais"). */
export function factcheckPrompt(who: string, claim: string, quote: string, where = "em debate"): ChatMessage[] {
  return [
    {
      role: "system",
      content: `${IMPARCIALIDADE}\nVocê é um checador de fatos. Use a busca na web para verificar a afirmação em fontes confiáveis (órgãos oficiais como IBGE, Banco Central, TSE, Tesouro, ministérios e portais de dados abertos; organismos internacionais; veículos de imprensa reconhecidos; checagens de agências de fact-checking). Hoje é ${todayPt()}: considere os dados mais recentes disponíveis e deixe claro o período a que os números se referem. ${SO_JSON}`,
    },
    {
      role: "user",
      content: `AFIRMAÇÃO A CHECAR (feita por ${who} ${where}):
"${claim}"
Trecho literal falado: "${quote}"

Veredito (escolha exatamente um):
- "verdadeiro": confirmado pelas fontes;
- "falso": contradito pelas fontes;
- "impreciso": o essencial se sustenta, mas o número está fora da tolerância sem mudar a conclusão, ou um detalhe que não é o ponto da afirmação está errado;
- "enganoso": tecnicamente correto ou parcial, mas omite contexto que muda o sentido;
- "sem_dados": não encontrou fonte confiável que permita decidir. Não chute: sem fonte confiável, use "sem_dados".

${TOLERANCIA}

Regras: explicação neutra de 2 a 4 frases, com os números e o período; não opine sobre política; não ataque nem elogie o falante. Em "sources" liste SOMENTE páginas realmente encontradas na busca (título e URL exata); nunca invente ou complete URLs. "confidence" de 0 a 1 = sua confiança no veredito.

Formato: {"verdict": "verdadeiro|falso|impreciso|enganoso|sem_dados", "explanation": "...", "sources": [{"title": "...", "url": "https://..."}], "confidence": <0-1>}`,
    },
  ];
}
