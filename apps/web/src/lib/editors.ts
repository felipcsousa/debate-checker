/**
 * Identidade dos editores da redação (docs/redes.md, 2.1).
 * O EDITOR_TOKEN do ambiente vale como { name: "admin", role: "chefe" }; os demais tokens vivem em `editors`,
 * guardados só pelo hash sha256. O cabeçalho é o mesmo `x-editor-token` do `requireEditor`, que segue como está.
 */
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { query } from "./db";
import { clientIp, fail } from "./http";
import type { Actor, Role } from "./factcheck-flow";

export type Identity = Actor;
export const ADMIN_NAME = "admin";
/** Nomes que não podem ser de um editor: "admin" é o token do ambiente; os outros são autores automáticos na trilha. */
const RESERVED_NAMES = new Set(["admin", "ia", "coletor", "sistema"]);
const MAX_TOKEN_LEN = 200;

export const sha256Hex = (s: string) => createHash("sha256").update(s).digest("hex");
const digest = (s: string) => createHash("sha256").update(s).digest();

/** Formato do token que `newToken` gera: `ed_` + 24 bytes em base64url (32 caracteres). Evita ir ao banco com lixo. */
export const TOKEN_RE = /^ed_[A-Za-z0-9_-]{32}$/;

/** Limite simples em memória: no máximo `max` falhas de autenticação por chave (IP) a cada `windowMs`. */
export function createFailureLimiter(max: number, windowMs: number, now: () => number = Date.now) {
  const hits = new Map<string, { n: number; reset: number }>();
  const live = (key: string) => {
    const h = hits.get(key);
    if (h && h.reset > now()) return h;
    hits.delete(key);
    return undefined;
  };
  return {
    blocked: (key: string) => (live(key)?.n ?? 0) >= max,
    fail(key: string) {
      const h = live(key);
      if (h) h.n++;
      else {
        if (hits.size > 5000) for (const [k, v] of hits) if (v.reset <= now()) hits.delete(k);
        hits.set(key, { n: 1, reset: now() + windowMs });
      }
    },
  };
}
const authLimiter = createFailureLimiter(20, 60_000);

/** Token novo: 192 bits aleatórios. É mostrado uma vez; no banco fica só o hash. */
export function newToken(): string {
  return `ed_${randomBytes(24).toString("base64url")}`;
}

export function normalizeRole(v: unknown): Role {
  return v === "chefe" ? "chefe" : "editor";
}

export function validEditorName(raw: unknown): { ok: true; name: string } | { ok: false; error: string } {
  if (typeof raw !== "string") return { ok: false, error: "Informe o nome." };
  const name = raw.trim().replace(/\s+/g, " ");
  if (name.length < 2 || name.length > 40) return { ok: false, error: "O nome deve ter de 2 a 40 caracteres." };
  if (RESERVED_NAMES.has(name.toLowerCase())) return { ok: false, error: `"${name}" é um nome reservado.` };
  return { ok: true, name };
}

export type EditorLookup = (tokenHash: string) => Promise<Identity | null>;

/** Resolve um token em identidade. Separado do `Request` para poder ser testado sem banco. */
export async function resolveIdentity(
  given: string,
  envToken: string | undefined,
  lookup: EditorLookup,
): Promise<Identity | null> {
  if (!given || given.length > MAX_TOKEN_LEN) return null;
  if (envToken && timingSafeEqual(digest(given), digest(envToken))) return { name: ADMIN_NAME, role: "chefe" };
  if (!TOKEN_RE.test(given)) return null;
  return lookup(sha256Hex(given));
}

const dbLookup: EditorLookup = async (hash) => {
  const rows = await query<{ name: string; role: string }>(
    `SELECT name, role FROM editors WHERE token_hash = $1 AND active`,
    [hash],
  );
  return rows[0] ? { name: rows[0].name, role: normalizeRole(rows[0].role) } : null;
};

/** `{ name, role }` do editor autenticado, ou a Response de erro (401/503). */
export async function requireEditorIdentity(req: Request): Promise<Identity | Response> {
  const env = process.env.EDITOR_TOKEN;
  const given = req.headers.get("x-editor-token") ?? "";
  const ip = clientIp(req) ?? "desconhecido";
  if (authLimiter.blocked(ip)) return fail(429, "Muitas tentativas com token inválido. Aguarde um minuto.");
  const who = await resolveIdentity(given, env, dbLookup);
  if (who) return who;
  if (!env && !given) return fail(503, "EDITOR_TOKEN não está configurado no servidor.");
  if (given) authLimiter.fail(ip);
  return fail(401, "Token do editor inválido.");
}

export function isResponse(x: Identity | Response): x is Response {
  return x instanceof Response;
}

/** Só o chefe passa; devolve a Response de erro caso contrário. */
export function requireChief(who: Identity): Response | null {
  return who.role === "chefe" ? null : fail(403, "Só o chefe da redação pode fazer isso.");
}

// ---------------------------------------------------------------------------
// Gestão da equipe (/editor/equipe)
// ---------------------------------------------------------------------------

export interface EditorRow {
  id: number;
  name: string;
  role: Role;
  active: boolean;
  created_at: string;
}

export async function listEditors(): Promise<EditorRow[]> {
  const rows = await query<EditorRow>(`SELECT id, name, role, active, created_at FROM editors ORDER BY active DESC, name`);
  return rows.map((r) => ({ ...r, role: normalizeRole(r.role) }));
}

export async function createEditor(
  rawName: unknown,
  role: unknown,
): Promise<{ ok: true; editor: EditorRow; token: string } | { ok: false; status: number; error: string }> {
  const v = validEditorName(rawName);
  if (!v.ok) return { ok: false, status: 400, error: v.error };
  const token = newToken();
  try {
    const rows = await query<EditorRow>(
      `INSERT INTO editors (name, token_hash, role) VALUES ($1, $2, $3) RETURNING id, name, role, active, created_at`,
      [v.name, sha256Hex(token), normalizeRole(role)],
    );
    return { ok: true, editor: { ...rows[0], role: normalizeRole(rows[0].role) }, token };
  } catch (e) {
    if ((e as { code?: string }).code === "23505") return { ok: false, status: 409, error: "Já existe um editor com esse nome." };
    throw e;
  }
}

export async function updateEditor(
  id: number,
  patch: { active?: unknown; role?: unknown; rotate?: unknown },
  actorName?: string,
): Promise<{ ok: true; editor: EditorRow; token?: string } | { ok: false; status: number; error: string }> {
  // Quem está logado não se desativa nem se rebaixa: evita deixar a redação sem chefe por engano.
  if (actorName && (patch.active === false || patch.role === "editor")) {
    const self = await query<{ name: string }>(`SELECT name FROM editors WHERE id = $1`, [id]);
    if (self[0]?.name === actorName) return { ok: false, status: 403, error: "Você não pode desativar nem rebaixar a si mesmo." };
  }
  const sets: string[] = [];
  const vals: unknown[] = [];
  const add = (col: string, val: unknown) => {
    vals.push(val);
    sets.push(`${col} = $${vals.length}`);
  };
  if (patch.active !== undefined) {
    if (typeof patch.active !== "boolean") return { ok: false, status: 400, error: "active deve ser true ou false." };
    add("active", patch.active);
  }
  if (patch.role !== undefined) {
    if (patch.role !== "editor" && patch.role !== "chefe") return { ok: false, status: 400, error: "role deve ser editor ou chefe." };
    add("role", patch.role);
  }
  let token: string | undefined;
  if (patch.rotate === true) {
    token = newToken();
    add("token_hash", sha256Hex(token));
  }
  if (sets.length === 0) return { ok: false, status: 400, error: "Nada para alterar." };
  vals.push(id);
  const rows = await query<EditorRow>(
    `UPDATE editors SET ${sets.join(", ")} WHERE id = $${vals.length} RETURNING id, name, role, active, created_at`,
    vals,
  );
  if (!rows[0]) return { ok: false, status: 404, error: "Editor não encontrado." };
  return { ok: true, editor: { ...rows[0], role: normalizeRole(rows[0].role) }, token };
}
