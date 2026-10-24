/**
 * Lives de terceiros no YouTube para a segunda tela: quando o vídeo oficial não pode ir no site, o leitor
 * escolhe uma cobertura comentada para assistir aqui. Só companhia: a checagem segue o áudio da fonte do
 * debate, não a live escolhida. Por slug; a lista mistura imprensa e comentário de lados diferentes.
 */
export type SideChannel = { name: string; channelId: string };
export type SideLive = { name: string; videoId: string; title: string | null };

export const SIDE_CHANNELS: Record<string, SideChannel[]> = {
  "globo-2turno-2026": [
    { name: "UOL", channelId: "UCVFbXI6Gu8U2f9Gjtxw4A-Q" },
    { name: "CNN Brasil", channelId: "UCvdwhh_fDyWccR42-rReZLw" },
    { name: "Terra", channelId: "UCWeXgaH6wwyTRAkA3n6sRxg" },
    { name: "SBT News", channelId: "UC376n347Ob5Lwzq2WGzF1AA" },
    { name: "Record News", channelId: "UCuiLR4p6wQ3xLEm15pEn1Xw" },
    { name: "ICL Notícias", channelId: "UCTnRtQ9IkBGmCKcLB31BcyA" },
    { name: "Jovem Pan News", channelId: "UCP391YRAjSOdM_bwievgaZA" },
    { name: "TV 247", channelId: "UCRuy5PigeeBuecKnwqhM4yg" },
    { name: "Revista Oeste", channelId: "UCBQAI1ZhurW3nbtJR-gBBZg" },
  ],
};

const VIDEO_ID_RE = /^[A-Za-z0-9_-]{11}$/;

/** ID do vídeo ao vivo na página /channel/<id>/live do YouTube, ou null se o canal não está no ar. */
export function liveVideoIdFromPage(html: string): string | null {
  const m = html.match(/<link rel="canonical" href="https:\/\/www\.youtube\.com\/watch\?v=([A-Za-z0-9_-]{11})"/);
  if (!m || !VIDEO_ID_RE.test(m[1])) return null;
  return html.includes('"isLive":true') ? m[1] : null;
}

const ENTITIES: Record<string, string> = { "&amp;": "&", "&quot;": '"', "&#39;": "'", "&lt;": "<", "&gt;": ">" };

/** Título do vídeo (meta name="title") na mesma página, ou null. */
export function liveTitleFromPage(html: string): string | null {
  const m = html.match(/<meta name="title" content="([^"]{1,200})"/);
  return m ? m[1].replace(/&(?:amp|quot|#39|lt|gt);/g, (e) => ENTITIES[e] ?? e).trim() || null : null;
}
