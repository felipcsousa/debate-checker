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
function isTouch(): boolean {
  try {
    return window.matchMedia("(pointer: coarse)").matches;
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

export function shareDebate(title: string, candidates: Candidate[]) {
  const names = candidates.map((c) => c.name).join(" × ");
  const text = names
    ? `Acompanhe o debate ${names} com checagem de fatos em tempo real:`
    : `Acompanhe o debate "${title}" com checagem de fatos em tempo real:`;
  return shareOrCopy({ title, text, url: pageUrl() });
}

export function shareClaim(claim: Claim, cand: Candidate) {
  const verdict = claim.verdict ? VERDICT_LABEL[claim.verdict].toUpperCase() : "";
  const quote = clip(claim.quote.replace(/^["“”]+|["“”]+$/g, ""), 180);
  const expl = shortExplanation(claim.explanation);
  const end = /[.!?…]$/.test(quote) ? "" : ".";
  const text = `${cand.name} disse: “${quote}”${end} Checagem: ${verdict}.${expl ? ` ${expl}` : ""} Veja:`;
  return shareOrCopy({ title: `Checagem: ${verdict}`, text, url: `${pageUrl()}/c/${claim.id}` });
}
