// Prompts em português. Princípio comum: imparcialidade, nenhum candidato é favorecido;
// os mesmos critérios valem para todos, independentemente de partido, ideologia ou nome.

import type { Candidate } from "@debate/shared";
import type { ChatMessage } from "./llm.ts";

const IMPARCIALIDADE = `Você é imparcial e apartidário. Aplique exatamente os mesmos critérios a todos os participantes, sem considerar partido, ideologia, popularidade ou o nome de quem fala. Não emita opinião política, não faça juízo de valor sobre propostas e não use adjetivos carregados. Seja factual, sóbrio e conciso.`;

const SO_JSON = `Responda APENAS com um objeto JSON válido, sem texto antes ou depois e sem cercas de código.`;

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

export function speakerPrompt(candidates: Candidate[], label: string, context: ContextLine[], target: string): ChatMessage[] {
  const list = candidates.map((c) => `- id "${c.id}": ${c.name}`).join("\n");
  return [
    {
      role: "system",
      content: `${IMPARCIALIDADE}\nVocê identifica quem está falando num debate presidencial transcrito automaticamente. O sistema de transcrição separa as vozes em rótulos genéricos ("A", "B"...) sem saber os nomes. ${SO_JSON}`,
    },
    {
      role: "user",
      content: `Candidatos do debate:\n${list}\n- "mediador": quem conduz o debate, faz perguntas e controla o tempo\n- "outro": qualquer outra pessoa (jornalista de bancada, plateia, vídeo gravado etc.)\n\nPistas úteis: o mediador costuma anunciar nomes ("candidato X, o senhor tem dois minutos"), fazer perguntas e dar a palavra; um candidato costuma ser chamado pelo nome pelo mediador logo antes de falar, ou citar o adversário em terceira pessoa. Quem responde a uma pergunta direcionada a um candidato é provavelmente esse candidato.\n\nÚltimos trechos (em ordem; os rótulos entre colchetes são os do transcritor, os nomes já resolvidos aparecem quando conhecidos):\n${ctxBlock(context, 400)}\n\nTRECHO ALVO — rótulo [${label}]:\n"${target.length > 1200 ? target.slice(0, 1200) + "…" : target}"\n\nQuem é o rótulo [${label}]? Se as pistas não bastarem, responda "incerto" — não chute.\nFormato: {"person": "<id de um candidato | mediador | outro | incerto>", "reason": "<1 frase>"}`,
    },
  ];
}

export function qualityPrompt(who: string, previous: ContextLine[], lastQuestion: string | null, segmentText: string): ChatMessage[] {
  return [
    {
      role: "system",
      content: `${IMPARCIALIDADE}\nVocê avalia a QUALIDADE DA RESPOSTA de um participante de debate presidencial, não o mérito de suas ideias nem a veracidade dos fatos (isso é checado separadamente). ${SO_JSON}`,
    },
    {
      role: "user",
      content: `Critérios (aplicados a todos igualmente):
- Respondeu ao que foi perguntado ou ao ponto em discussão? (answered_question)
- Clareza: ideias organizadas, objetivas, compreensíveis (clarity, 0 a 10).
- Evasão: desvia do tema, muda de assunto, responde outra pergunta (evasion, 0 = enfrentou o tema, 10 = fugiu totalmente).
- Ataque pessoal: ofensa ou ataque dirigido à pessoa e não aos argumentos/atos (personal_attack).
- Nota geral (score, 0 a 10), levando em conta os critérios acima; não premie nem puna posições políticas. Quando não houver pergunta clara, avalie clareza e objetividade do argumento e deixe answered_question como true se a fala for coerente com o debate em curso.

Pergunta ou fala anterior a que esta fala reage:
${lastQuestion ? `"${lastQuestion.slice(0, 700)}"` : "(não identificada)"}

Contexto recente:
${ctxBlock(previous, 350)}

FALA AVALIADA — ${who}:
"${segmentText}"

Formato: {"score": <0-10>, "answered_question": <true|false>, "clarity": <0-10>, "evasion": <0-10>, "personal_attack": <true|false>, "summary": "<1 a 2 frases neutras justificando a nota>", "question": "<a pergunta ou ponto a que a fala respondia, ou null>"}`,
    },
  ];
}

export function extractionPrompt(who: string, numberedSentences: string, known: { id: number; claim: string }[]): ChatMessage[] {
  const knownBlock = known.length ? known.map((k) => `[#${k.id}] ${k.claim}`).join("\n") : "(nenhuma ainda)";
  return [
    {
      role: "system",
      content: `${IMPARCIALIDADE}\nVocê extrai de falas de debate apenas as AFIRMAÇÕES VERIFICÁVEIS com dados públicos. ${SO_JSON}`,
    },
    {
      role: "user",
      content: `Extraia somente afirmações checáveis com dados públicos: números e estatísticas, fatos históricos, atos de governo, votações, leis, citações atribuídas a pessoas ou instituições.
NÃO extraia: opiniões, promessas, previsões, juízos de valor, ataques genéricos, retórica, frases incompletas ou ambíguas, nem afirmações cuja checagem dependa de adivinhar o que o falante quis dizer.
Máximo de 4 afirmações; prefira as mais relevantes e mais claramente verificáveis. Se não houver nenhuma, devolva a lista vazia.

Para cada afirmação:
- "sentence_index": número da frase indicado entre colchetes;
- "quote": trecho LITERAL da frase (copie exatamente, sem alterar);
- "claim": a afirmação reescrita de forma AUTOCONTIDA — diga quem, o quê, quando e onde, sem pronomes soltos ("ele", "isso", "nosso governo": substitua por quem de fato se refere, com base em quem fala e no contexto);
- "duplicate_of": o id (número, sem '#') de uma afirmação já registrada que seja EQUIVALENTE (mesmo fato e mesmos números), ou null.

Afirmações já registradas neste debate:
${knownBlock}

Quem fala: ${who}
Frases:
${numberedSentences}

Formato: {"claims": [{"sentence_index": <n>, "quote": "...", "claim": "...", "duplicate_of": <id|null>}]}`,
    },
  ];
}

export function factcheckPrompt(who: string, claim: string, quote: string): ChatMessage[] {
  return [
    {
      role: "system",
      content: `${IMPARCIALIDADE}\nVocê é um checador de fatos. Use a busca na web para verificar a afirmação em fontes confiáveis (órgãos oficiais como IBGE, Banco Central, TSE, Tesouro, ministérios e portais de dados abertos; organismos internacionais; veículos de imprensa reconhecidos; checagens de agências de fact-checking). Hoje é ${todayPt()}: considere os dados mais recentes disponíveis e deixe claro o período a que os números se referem. ${SO_JSON}`,
    },
    {
      role: "user",
      content: `AFIRMAÇÃO A CHECAR (feita por ${who} em debate):
"${claim}"
Trecho literal falado: "${quote}"

Veredito (escolha exatamente um):
- "verdadeiro": confirmado pelas fontes;
- "falso": contradito pelas fontes;
- "impreciso": parcialmente correto, números ou termos diferentes dos reais, mas o essencial se sustenta;
- "enganoso": tecnicamente correto ou parcial, mas omite contexto que muda o sentido;
- "sem_dados": não encontrou fonte confiável que permita decidir. Não chute: sem fonte confiável, use "sem_dados".

Regras: explicação neutra de 2 a 4 frases, com os números e o período; não opine sobre política; não ataque nem elogie o falante. Em "sources" liste SOMENTE páginas realmente encontradas na busca (título e URL exata); nunca invente ou complete URLs. "confidence" de 0 a 1 = sua confiança no veredito.

Formato: {"verdict": "verdadeiro|falso|impreciso|enganoso|sem_dados", "explanation": "...", "sources": [{"title": "...", "url": "https://..."}], "confidence": <0-1>}`,
    },
  ];
}
