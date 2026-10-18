import { isIP } from "node:net";
import { createHash, timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";

export function json(data: unknown, status = 200, headers: Record<string, string> = {}) {
  return NextResponse.json(data, {
    status,
    headers: { "Cache-Control": "no-store", ...headers },
  });
}

export function fail(status: number, message: string) {
  return json({ error: message }, status);
}

function digest(s: string) {
  return createHash("sha256").update(s).digest();
}

/** Retorna uma Response de erro se o token do editor estiver ausente/errado; null se ok. */
export function requireEditor(req: Request): Response | null {
  const expected = process.env.EDITOR_TOKEN;
  if (!expected) return fail(503, "EDITOR_TOKEN não está configurado no servidor.");
  const given = req.headers.get("x-editor-token") ?? "";
  if (!timingSafeEqual(digest(given), digest(expected))) return fail(401, "Token do editor inválido.");
  return null;
}

/** Lê o corpo como JSON, parando em `maxBytes` (vale também sem content-length, em corpo chunked). */
export async function readBody(req: Request, maxBytes = 1024 * 1024): Promise<Record<string, unknown> | null> {
  if (Number(req.headers.get("content-length")) > maxBytes) return null;
  try {
    const reader = req.body?.getReader();
    if (!reader) return null;
    const chunks: Uint8Array[] = [];
    let size = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) {
        await reader.cancel().catch(() => {});
        return null;
      }
      chunks.push(value);
    }
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    return body && typeof body === "object" && !Array.isArray(body) ? (body as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

// ------------------------------------------------------------------------
// Respostas cacheáveis por CDN (/live, /snapshot)
// ------------------------------------------------------------------------

export interface CachePolicy {
  /** Cache do navegador (Cache-Control: max-age). */
  maxAge: number;
  /** Cache compartilhado/CDN (s-maxage e CDN-Cache-Control). */
  sMaxAge: number;
  staleWhileRevalidate: number;
}

function cacheHeaders(p: CachePolicy): Record<string, string> {
  const swr = p.staleWhileRevalidate > 0 ? `, stale-while-revalidate=${p.staleWhileRevalidate}` : "";
  // CDN-Cache-Control (RFC 9213) e Cloudflare-CDN-Cache-Control miram só o cache da CDN
  // e têm precedência sobre Cache-Control nela; ali o TTL da CDN é max-age.
  const cdn = `max-age=${p.sMaxAge}${swr}`;
  return {
    "Cache-Control": `public, max-age=${p.maxAge}, s-maxage=${p.sMaxAge}${swr}`,
    "CDN-Cache-Control": cdn,
    "Cloudflare-CDN-Cache-Control": cdn,
  };
}

/** Confere If-None-Match (lista, `*` e validadores fracos W/ incluídos) com a ETag atual. */
function etagMatches(header: string | null, etag: string): boolean {
  if (!header) return false;
  if (header.trim() === "*") return true;
  return header.split(",").some((t) => t.trim().replace(/^W\//, "") === etag);
}

/**
 * Responde com um corpo JSON já serializado, ETag e headers de cache; 304 se o cliente
 * já tem a versão atual. `packed === null` vira 404 (também cacheável por poucos segundos,
 * para que um slug inexistente não chegue ao Node a cada requisição).
 */
export function cachedJson(
  req: Request,
  packed: { body: string; etag: string } | null,
  policy: CachePolicy,
  contentType = "application/json",
): Response {
  if (!packed) {
    return new Response(JSON.stringify({ error: "Debate não encontrado." }), {
      status: 404,
      headers: {
        "Content-Type": contentType,
        ...cacheHeaders({ maxAge: 0, sMaxAge: 5, staleWhileRevalidate: 0 }),
      },
    });
  }
  const headers = { ...cacheHeaders(policy), ETag: packed.etag };
  if (etagMatches(req.headers.get("if-none-match"), packed.etag)) {
    return new Response(null, { status: 304, headers });
  }
  return new Response(packed.body, { status: 200, headers: { ...headers, "Content-Type": contentType } });
}

/**
 * A Cloudflare da Guará não cacheia respostas dinâmicas nem a extensão .txt (cf-cache-status:
 * DYNAMIC), mas cacheia extensões estáticas como .js respeitando o Cache-Control da origem.
 * Por isso o feed público também sai em /f/<slug>/live.js e /snapshot.js: corpo JSON com
 * Content-Type de JavaScript (extensão e tipo batem, para o "Cache Deception Armor").
 */
export const STATIC_CONTENT_TYPE = "application/javascript; charset=utf-8";

/** /live: URL fixa para todos; sobrevive ~2 s na CDN e serve velho por mais 4 s enquanto revalida. */
export const LIVE_CACHE: CachePolicy = { maxAge: 1, sMaxAge: 2, staleWhileRevalidate: 4 };
/** /snapshot: estado completo, pesado; cliente só o usa na montagem ou ao ficar para trás. */
export const SNAPSHOT_CACHE: CachePolicy = { maxAge: 5, sMaxAge: 10, staleWhileRevalidate: 30 };

/** Atrás da Cloudflare o IP real vem em cf-connecting-ip; senão, o primeiro do x-forwarded-for. */
export function clientIp(req: Request): string | null {
  const raw = req.headers.get("cf-connecting-ip")?.trim() || req.headers.get("x-forwarded-for")?.split(",")[0].trim() || null;
  return raw && isIP(raw) ? raw : null;
}
