/**
 * Entende o link de um post enviado pela redação: plataforma, id estável e URL limpa.
 * Plataforma, `external_id` e `url` vêm de `canonicalizePostUrl` (@debate/shared), igual ao worker. Aqui só se valida.
 * Pura e sem rede. O coletor genérico do worker é quem busca o conteúdo; aqui só se evita lixo e endereço interno.
 */
import { isIP } from "node:net";
import { canonicalizePostUrl, type Platform } from "@debate/shared";

export interface ParsedPostUrl {
  platform: Platform;
  external_id: string;
  url: string;
}

/** Recusa o que o worker não deveria buscar: IP literal, localhost e nomes sem domínio público. */
export function isPublicHost(host: string): boolean {
  const h = host.replace(/^\[|\]$/g, "").toLowerCase().replace(/\.+$/, "");
  if (isIP(h)) return false;
  if (!h.includes(".")) return false;
  return !/(^|\.)(localhost|local|internal|lan|home|corp|test|invalid|example)$/.test(h);
}

export function parsePostUrl(input: string): ParsedPostUrl | { error: string } {
  let u: URL;
  try {
    u = new URL(input.trim());
  } catch {
    return { error: "Link inválido." };
  }
  if (u.protocol !== "https:" && u.protocol !== "http:") return { error: "Use um link http(s)." };
  if (u.username || u.password) return { error: "O link não pode ter usuário e senha." };
  if (!isPublicHost(u.hostname.toLowerCase().replace(/\.+$/, ""))) return { error: "O link precisa apontar para um site público." };
  const c = canonicalizePostUrl(input);
  if (!c) return { error: "Link inválido." };
  const path = new URL(c.url).pathname;
  const parts = path.split("/").filter(Boolean);

  switch (c.platform) {
    case "youtube":
      if (!/^\/watch$/.test(path) || !/^[A-Za-z0-9_-]{11}$/.test(new URL(c.url).searchParams.get("v") ?? "")) return { error: "Link do YouTube sem o id do vídeo." };
      break;
    case "telegram":
      if (!(parts.length >= 2 && /^\d+$/.test(parts[1]!))) return { error: "Link do Telegram sem o número da mensagem." };
      break;
    case "x":
      if (!(parts[1] === "status" && /^\d+$/.test(parts[2] ?? ""))) return { error: "Link do X sem o id do post (…/status/123)." };
      break;
    case "instagram":
      if (!(["p", "reel", "reels", "tv"].includes(parts[0] ?? "") && parts[1])) return { error: "Link do Instagram sem o código do post." };
      break;
    case "threads":
      if (!(parts.findIndex((p) => p === "post") >= 1 && parts[parts.indexOf("post") + 1])) return { error: "Link do Threads sem o código do post." };
      break;
  }
  return c;
}
