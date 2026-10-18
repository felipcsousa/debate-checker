import { VERDICT_LABEL, type Candidate, type Claim } from "@debate/shared";

/** Mensagens curtas para o aviso flutuante da página pública (ver components/public/Toast). */
export const TOAST_EVENT = "pv-toast";

export function toast(message: string) {
  try {
    window.dispatchEvent(new CustomEvent<string>(TOAST_EVENT, { detail: message }));
  } catch {
    /* sem aviso: não é essencial */
  }
}

/** Copia texto: Clipboard API e, se falhar (permissão, http, navegador antigo), textarea + execCommand. */
export async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    /* cai no método antigo */
  }
  try {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.setAttribute("readonly", "");
    ta.style.cssText = "position:fixed;top:0;left:0;width:1px;height:1px;opacity:0;pointer-events:none";
    document.body.appendChild(ta);
    ta.select();
    ta.setSelectionRange(0, text.length);
    const ok = document.execCommand("copy");
    ta.remove();
    return ok;
  } catch {
    return false;
  }
}

/** Celular/tablet: aparelho de toque, onde a planilha nativa de compartilhamento faz sentido. */
export function isTouch(): boolean {
  try {
    return window.matchMedia("(pointer: coarse)").matches;
  } catch {
    return false;
  }
}

/** Celular com a planilha nativa de compartilhamento disponível. */
export function canNativeShare(): boolean {
  try {
    return isTouch() && typeof navigator.share === "function";
  } catch {
    return false;
  }
}

/**
 * Compartilha pela planilha nativa no celular; no desktop (ou sem Web Share) copia
 * "texto + link" e mostra "Link copiado". `text` já termina pronto para receber o link.
 */
export async function shareOrCopy({ title, text, url }: { title: string; text: string; url: string }): Promise<void> {
  if (isTouch() && typeof navigator.share === "function") {
    try {
      await navigator.share({ title, text, url });
      return;
    } catch (e) {
      // Cancelado pelo visitante: não insiste. Outro erro: tenta copiar.
      if (e instanceof DOMException && e.name === "AbortError") return;
    }
  }
  const ok = await copyText(`${text} ${url}`);
  toast(ok ? "Link copiado" : "Não foi possível copiar o link");
}

/** Endereço da página do debate (sem query/hash, sem um /c/<id> de onde o visitante veio). */
export function pageUrl(): string {
  const path = window.location.pathname.replace(/\/c\/\d+\/?$/, "").replace(/\/+$/, "");
  return `${window.location.origin}${path}`;
}

/** Corta em fim de palavra, com reticências. */
export function clip(text: string, max: number): string {
  const t = text.replace(/\s+/g, " ").trim();
  if (t.length <= max) return t;
  const cut = t.slice(0, max - 1);
  const sp = cut.lastIndexOf(" ");
  return `${(sp > max * 0.6 ? cut.slice(0, sp) : cut).replace(/[\s,;:.–—-]+$/, "")}…`;
}

/** Primeira frase da explicação, curta. */
function shortExplanation(text: string | null | undefined): string {
  if (!text) return "";
  const t = text.replace(/\s+/g, " ").trim();
  const m = t.match(/^(.{40,}?[.!?])(\s|$)/);
  const first = m ? m[1] : t;
  const s = clip(first, 170);
  return /[.!?…]$/.test(s) ? s : `${s}.`;
}

/* --------------------------- conteúdo a compartilhar --------------------------- */

/** O que se compartilha: `text` já termina pronto para receber o link; `imageUrl` é a imagem vertical (stories). */
export interface SharePayload {
  title: string;
  text: string;
  url: string;
  /** Versão curta para o X (o link conta ~23 caracteres de 280). */
  shortText?: string;
  imageUrl?: string;
  imageName?: string;
}

export function debatePayload(title: string, candidates: Candidate[]): SharePayload {
  const names = candidates.map((c) => c.name).join(" × ");
  const text = names
    ? `Acompanhe o debate ${names} com checagem de fatos em tempo real:`
    : `Acompanhe o debate "${title}" com checagem de fatos em tempo real:`;
  return { title, text, url: pageUrl() };
}

export function claimPayload(claim: Claim, cand: Candidate): SharePayload {
  const verdict = claim.verdict ? VERDICT_LABEL[claim.verdict].toUpperCase() : "";
  const quote = clip(claim.quote.replace(/^["“”]+|["“”]+$/g, ""), 180);
  const expl = shortExplanation(claim.explanation);
  const end = /[.!?…]$/.test(quote) ? "" : ".";
  const text = `${cand.name} disse: “${quote}”${end} Checagem: ${verdict}.${expl ? ` ${expl}` : ""} Veja:`;
  // X: nome + citação curta + veredito, até ~200 caracteres.
  const head = ` — ${verdict}. Veja:`;
  const prefix = `${cand.name}: “`;
  const budget = Math.max(40, 200 - prefix.length - 1 - head.length);
  const shortText = `${prefix}${clip(claim.quote.replace(/^["“”]+|["“”]+$/g, ""), budget)}”${head}`;
  const base = pageUrl();
  return {
    title: `Checagem: ${verdict}`,
    text,
    shortText,
    url: `${base}/c/${claim.id}`,
    imageUrl: `${base}/c/${claim.id}/story`,
    imageName: `checagem-${claim.id}.png`,
  };
}

/** Placar final: manchete + uma linha por candidato ("Nome: nota 7,2 · 12 checagens"). */
export function resultPayload(title: string, headline: string, lines: string[]): SharePayload {
  return { title, text: [headline, ...lines, "Veja a checagem completa:"].join("\n"), shortText: `${clip(headline, 190)} Veja:`, url: pageUrl() };
}

/* ------------------------------- redes sociais ------------------------------- */

export type ShareNetwork = "whatsapp" | "x" | "telegram" | "facebook";

export const NETWORK_LABEL: Record<ShareNetwork, string> = {
  whatsapp: "WhatsApp",
  x: "X (Twitter)",
  telegram: "Telegram",
  facebook: "Facebook",
};

/** Endereço de compartilhamento de cada rede (texto e link já codificados). */
export function networkUrl(network: ShareNetwork, { text, shortText, url }: Pick<SharePayload, "text" | "shortText" | "url">): string {
  const t = encodeURIComponent(text);
  const u = encodeURIComponent(url);
  switch (network) {
    case "whatsapp":
      return `https://wa.me/?text=${encodeURIComponent(`${text} ${url}`)}`;
    case "x":
      return `https://twitter.com/intent/tweet?text=${encodeURIComponent(shortText ?? clip(text, 220))}&url=${u}`;
    case "telegram":
      return `https://t.me/share/url?url=${u}&text=${t}`;
    case "facebook":
      return `https://www.facebook.com/sharer/sharer.php?u=${u}`;
  }
}

/** Abre a rede em outra aba. Deve ser chamada direto do clique (senão o navegador bloqueia). */
export function shareToNetwork(network: ShareNetwork, payload: SharePayload): void {
  try {
    window.open(networkUrl(network, payload), "_blank", "noopener,noreferrer");
  } catch {
    void copyShare(payload);
  }
}

/** Copia "texto + link". */
export async function copyShare(payload: SharePayload): Promise<void> {
  const ok = await copyText(`${payload.text} ${payload.url}`);
  toast(ok ? "Link copiado" : "Não foi possível copiar o link");
}

/* ------------------------------ imagem (stories) ------------------------------ */

interface ImageEntry {
  promise: Promise<Blob>;
  blob?: Blob;
  at: number;
}
const IMAGE_TTL_MS = 5 * 60_000;
const imageCache = new Map<string, ImageEntry>();

/**
 * Baixa (e guarda por alguns minutos) o PNG da checagem. No iOS o toque perde a "ativação" se o
 * clique espera o download, então chamamos isto antes (pointerenter/touchstart/foco/abrir menu).
 */
export function prefetchImage(url: string): Promise<Blob> {
  const hit = imageCache.get(url);
  if (hit && Date.now() - hit.at < IMAGE_TTL_MS) return hit.promise;
  const entry: ImageEntry = {
    at: Date.now(),
    promise: fetch(url).then(async (res) => {
      if (!res.ok) throw new Error(String(res.status));
      const blob = await res.blob();
      if (!blob.type.startsWith("image/")) throw new Error("não é imagem");
      entry.blob = blob;
      return blob;
    }),
  };
  entry.promise.catch(() => {
    if (imageCache.get(url) === entry) imageCache.delete(url);
  });
  imageCache.set(url, entry);
  return entry.promise;
}

/** Pré-aquece a imagem do conteúdo (sem erro, sem espera). */
export function warmImage(payload: SharePayload): void {
  if (!payload.imageUrl) return;
  try {
    void prefetchImage(payload.imageUrl).catch(() => {});
  } catch {
    /* sem fetch: o clique tenta de novo */
  }
}

/**
 * Imagem vertical (stories/status): abre a planilha nativa com o PNG; sem suporte a arquivos
 * (ou se o navegador recusar), salva a imagem no aparelho. Com a imagem já aquecida não há
 * nenhuma espera antes do navigator.share, que precisa ser chamado dentro do toque.
 */
export async function shareImage(payload: SharePayload): Promise<void> {
  const imageUrl = payload.imageUrl;
  if (!imageUrl) return;
  let blob: Blob | undefined;
  try {
    blob = imageCache.get(imageUrl)?.blob;
  } catch {
    blob = undefined;
  }
  if (!blob) {
    toast("Gerando imagem…");
    try {
      blob = await prefetchImage(imageUrl);
    } catch {
      toast("Não foi possível gerar a imagem");
      return;
    }
  }
  let file: File;
  try {
    file = new File([blob], payload.imageName ?? "checagem.png", { type: blob.type });
  } catch {
    toast("Não foi possível gerar a imagem");
    return;
  }
  try {
    if (typeof navigator.share === "function" && typeof navigator.canShare === "function" && navigator.canShare({ files: [file] })) {
      await navigator.share({ files: [file], text: `${payload.text} ${payload.url}` });
      return;
    }
  } catch (e) {
    if (e instanceof DOMException && e.name === "AbortError") return;
    // NotAllowedError (ativação perdida) ou outro erro: cai no download
  }
  try {
    const href = URL.createObjectURL(file);
    const a = document.createElement("a");
    a.href = href;
    a.download = file.name;
    a.rel = "noopener";
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(href), 10_000);
    toast("Imagem salva");
  } catch {
    toast("Não foi possível salvar a imagem");
  }
}
