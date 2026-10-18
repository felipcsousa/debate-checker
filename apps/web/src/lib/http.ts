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

/** true se o x-editor-token é válido (sem gerar resposta de erro). */
export function isEditor(req: Request): boolean {
  const expected = process.env.EDITOR_TOKEN;
  if (!expected) return false;
  return timingSafeEqual(digest(req.headers.get("x-editor-token") ?? ""), digest(expected));
}

export async function readBody(req: Request): Promise<Record<string, unknown> | null> {
  try {
    const body = await req.json();
    return body && typeof body === "object" && !Array.isArray(body) ? (body as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}
