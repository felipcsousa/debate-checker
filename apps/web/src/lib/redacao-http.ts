import { requireEditorIdentity, type Identity } from "./editors";
import { fail, readBody } from "./http";

/** Autentica e devolve a identidade, ou a Response de erro. Use: `const g = await guard(req); if (g instanceof Response) return g;` */
export async function guard(req: Request): Promise<Identity | Response> {
  return requireEditorIdentity(req);
}

export function parseId(raw: string): number | null {
  return /^\d{1,9}$/.test(raw) ? Number(raw) : null;
}

export const badId = () => fail(400, "id inválido.");

export async function jsonBody(req: Request): Promise<Record<string, unknown> | Response> {
  const body = await readBody(req, 256 * 1024);
  return body ?? fail(400, "Corpo JSON inválido.");
}
