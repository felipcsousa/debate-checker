// Prompts do worker de redes. As regras de imparcialidade e verificabilidade são as do `extractionPrompt` da v1.
import type { ChatMessage } from "../llm.ts";
import { IMPARCIALIDADE, SO_JSON, todayPt } from "../prompts.ts";

export interface PostPromptInput {
  who: string;
  platform: string;
  postedAt: string | null;
  text: string;
  transcript: string | null;
}

/** Limite de caracteres do conteúdo enviado ao modelo (≈ 25 min de fala). */
export const MAX_CONTENT_CHARS = 24_000;
export const MAX_POST_CLAIMS = 6;

export function postContent(text: string, transcript: string | null): string {
  const parts: string[] = [];
  if (text.trim()) parts.push(`TEXTO DO POST:\n${text.trim()}`);
  if (transcript?.trim()) parts.push(`TRANSCRIÇÃO DO VÍDEO/ÁUDIO:\n${transcript.trim()}`);
  const all = parts.join("\n\n");
  return all.length > MAX_CONTENT_CHARS ? all.slice(0, MAX_CONTENT_CHARS) + "…" : all;
}

export function postExtractionPrompt(i: PostPromptInput, maxClaims = MAX_POST_CLAIMS): ChatMessage[] {
  return [
    {
      role: "system",
      content: `${IMPARCIALIDADE}\nVocê extrai de publicações em redes sociais apenas as AFIRMAÇÕES VERIFICÁVEIS com dados públicos. ${SO_JSON}`,
    },
    {
      role: "user",
      content: `Hoje é ${todayPt()}. Extraia somente afirmações checáveis com dados públicos: números e estatísticas, fatos históricos, atos de governo, votações, leis, citações atribuídas a pessoas ou instituições.
Extraia também ACUSAÇÕES CONCRETAS contra adversários ou terceiros quando citam fato checável: valores, pessoas, casos, investigações, prisões, condenações, datas.
NÃO extraia: opiniões, promessas, previsões, juízos de valor, xingamentos e ataques genéricos sem fato concreto ("corrupto", "mentiroso"), retórica, convites e chamadas para eventos, nem afirmações cujo conteúdo dependa de adivinhar o que o autor quis dizer.
Máximo de ${maxClaims} afirmações; prefira as mais relevantes e mais claramente verificáveis. Se não houver nenhuma, devolva a lista vazia.

Para cada afirmação:
- "quote": trecho LITERAL do texto ou da transcrição (copie exatamente, sem alterar);
- "claim": a afirmação reescrita de forma AUTOCONTIDA — diga quem, o quê, quando e onde, sem pronomes soltos, com base em quem publicou e no contexto;
- "topic": o assunto em 1 a 3 palavras (ex.: "economia", "saúde", "segurança");
- "checkworthiness": de 0 a 10, o quanto vale checar (fato específico, número, alcance público); 0 = nada a checar;
- "harm": o dano potencial se for falsa — "baixo", "medio" ou "alto".

Quem publicou: ${i.who}
Plataforma: ${i.platform}${i.postedAt ? `\nPublicado em: ${i.postedAt}` : ""}

${postContent(i.text, i.transcript)}

Formato: {"claims": [{"quote": "...", "claim": "...", "topic": "...", "checkworthiness": <0-10>, "harm": "baixo|medio|alto"}]}`,
    },
  ];
}

export interface MatchCandidateView {
  n: number;
  text: string;
}

export function matchPrompt(claim: string, candidates: MatchCandidateView[]): ChatMessage[] {
  return [
    {
      role: "system",
      content: `${IMPARCIALIDADE}\nVocê compara afirmações para dizer se tratam do MESMO FATO. ${SO_JSON}`,
    },
    {
      role: "user",
      content: `Afirmação nova:
"${claim}"

Afirmações já checadas ou em checagem:
${candidates.map((c) => `[${c.n}] ${c.text}`).join("\n")}

Alguma delas é o MESMO FATO da afirmação nova? Só vale se o sujeito, o número e o período forem os mesmos. Paráfrase conta. Fato parecido com número, período ou sujeito diferente NÃO conta. Na dúvida, responda null.

Formato: {"match": <número entre colchetes ou null>, "reason": "<1 frase>"}`,
    },
  ];
}
