/** Pessoas, contas e posts da coleta de redes (docs/redes.md, 2.2 e 2.3), para a área do editor. */
import { AUTO_PLATFORMS, PLATFORMS, type Platform } from "@debate/shared";
import { query } from "./db";
import { isHttpUrl } from "./factcheck-flow";
import { parsePostUrl } from "./social-url";
import { validPhotoUrl } from "./photo";
import type { Identity } from "./editors";

type Row = Record<string, unknown>;
export type Result<T> = { ok: true; value: T } | { ok: false; status: number; error: string };
const bad = (error: string, status = 400): { ok: false; status: number; error: string } => ({ ok: false, status, error });
const isUnique = (e: unknown) => (e as { code?: string }).code === "23505";

const PERSON_ID_RE = /^[a-z0-9][a-z0-9-]{0,31}$/;
const COLOR_RE = /^#[0-9a-fA-F]{6}$/;

function str(v: unknown, max: number, label: string, required = false): Result<string | null> {
  if (v === undefined || v === null || v === "") return required ? bad(`${label} é obrigatório.`) : { ok: true, value: null };
  if (typeof v !== "string") return bad(`${label} deve ser texto.`);
  const t = v.trim();
  if (!t) return required ? bad(`${label} é obrigatório.`) : { ok: true, value: null };
  if (t.length > max) return bad(`${label} passa de ${max} caracteres.`);
  return { ok: true, value: t };
}

// ---------------------------------------------------------------------------
// Pessoas
// ---------------------------------------------------------------------------

const ACCOUNT_COLS = `id, person_id, platform, handle, url, external_id, mode, active, followers, last_polled_at, last_error`;

export async function listPeople() {
  const people = await query<Row>(`SELECT id, name, party, role, color, photo_url, active, created_at FROM people ORDER BY active DESC, name`);
  const accounts = await query<Row>(`SELECT ${ACCOUNT_COLS} FROM social_accounts ORDER BY platform, handle`);
  return people.map((p) => ({ ...p, accounts: accounts.filter((a) => a.person_id === p.id) }));
}

interface PersonFields {
  name?: string;
  party?: string | null;
  role?: string | null;
  color?: string | null;
  photo_url?: string | null;
  active?: boolean;
}

function parsePerson(body: Record<string, unknown>, creating: boolean): Result<PersonFields> {
  const out: PersonFields = {};
  if (body.name !== undefined || creating) {
    const v = str(body.name, 80, "O nome", true);
    if (!v.ok) return v;
    out.name = v.value!;
  }
  for (const [k, max, label] of [["party", 20, "O partido"], ["role", 80, "O cargo"]] as const) {
    if (body[k] === undefined) continue;
    const v = str(body[k], max, label);
    if (!v.ok) return v;
    out[k] = v.value;
  }
  if (body.color !== undefined) {
    if (body.color !== null && body.color !== "" && !(typeof body.color === "string" && COLOR_RE.test(body.color))) return bad("Cor inválida (use #rrggbb).");
    out.color = (body.color as string) || null;
  }
  if (body.photo_url !== undefined) {
    if (body.photo_url !== null && body.photo_url !== "" && !(typeof body.photo_url === "string" && validPhotoUrl(body.photo_url))) {
      return bad("A foto deve ser um endereço https:// (ou caminho local do site).");
    }
    out.photo_url = (body.photo_url as string) || null;
  }
  if (body.active !== undefined) {
    if (typeof body.active !== "boolean") return bad("active deve ser true ou false.");
    out.active = body.active;
  }
  return { ok: true, value: out };
}

export async function createPerson(body: Record<string, unknown>): Promise<Result<Row>> {
  const id = typeof body.id === "string" ? body.id.trim() : "";
  if (!PERSON_ID_RE.test(id)) return bad("id inválido (minúsculas, números, hífen; até 32).");
  const f = parsePerson(body, true);
  if (!f.ok) return f;
  try {
    const rows = await query<Row>(
      `INSERT INTO people (id, name, party, role, color, photo_url) VALUES ($1,$2,$3,$4,$5,$6)
       RETURNING id, name, party, role, color, photo_url, active, created_at`,
      [id, f.value.name, f.value.party ?? null, f.value.role ?? null, f.value.color ?? null, f.value.photo_url ?? null],
    );
    return { ok: true, value: { ...rows[0], accounts: [] } };
  } catch (e) {
    if (isUnique(e)) return bad("Já existe uma pessoa com esse id.", 409);
    throw e;
  }
}

async function patchRow(table: "people" | "social_accounts", idCol: string, id: string | number, fields: Record<string, unknown>, returning: string): Promise<Result<Row>> {
  const keys = Object.keys(fields);
  if (keys.length === 0) return bad("Nada para alterar.");
  const sets = keys.map((k, i) => `${k} = $${i + 1}`);
  const rows = await query<Row>(`UPDATE ${table} SET ${sets.join(", ")} WHERE ${idCol} = $${keys.length + 1} RETURNING ${returning}`, [...Object.values(fields), id]);
  return rows[0] ? { ok: true, value: rows[0] } : bad("Não encontrado.", 404);
}

export async function updatePerson(id: string, body: Record<string, unknown>): Promise<Result<Row>> {
  const f = parsePerson(body, false);
  if (!f.ok) return f;
  return patchRow("people", "id", id, f.value as Record<string, unknown>, "id, name, party, role, color, photo_url, active, created_at");
}

// ---------------------------------------------------------------------------
// Contas
// ---------------------------------------------------------------------------

export async function listAccounts() {
  return query<Row>(`SELECT ${ACCOUNT_COLS} FROM social_accounts ORDER BY person_id, platform, handle`);
}

function parseAccount(body: Record<string, unknown>, creating: boolean, platform?: Platform): Result<Record<string, unknown>> {
  const out: Record<string, unknown> = {};
  if (body.handle !== undefined || creating) {
    const v = str(body.handle, 100, "O identificador da conta", true);
    if (!v.ok) return v;
    out.handle = v.value!.replace(/^@/, "");
  }
  if (body.url !== undefined) {
    const v = str(body.url, 500, "A URL");
    if (!v.ok) return v;
    if (v.value && !isHttpUrl(v.value)) return bad("URL inválida.");
    out.url = v.value;
  }
  if (body.external_id !== undefined) {
    const v = str(body.external_id, 200, "O external_id");
    if (!v.ok) return v;
    out.external_id = v.value;
  }
  if (body.mode !== undefined) {
    if (body.mode !== "auto" && body.mode !== "manual") return bad('mode deve ser "auto" ou "manual".');
    if (body.mode === "auto" && platform && !AUTO_PLATFORMS.includes(platform)) return bad(`${platform} não tem coletor automático; use o modo manual.`);
    out.mode = body.mode;
  }
  if (body.active !== undefined) {
    if (typeof body.active !== "boolean") return bad("active deve ser true ou false.");
    out.active = body.active;
  }
  if (body.followers !== undefined) {
    if (body.followers !== null && !(Number.isSafeInteger(body.followers) && (body.followers as number) >= 0)) return bad("followers inválido.");
    out.followers = body.followers;
  }
  return { ok: true, value: out };
}

export async function createAccount(body: Record<string, unknown>): Promise<Result<Row>> {
  const personId = typeof body.person_id === "string" ? body.person_id : "";
  const platform = body.platform as Platform;
  if (!(PLATFORMS as readonly string[]).includes(platform)) return bad("Plataforma inválida.");
  const f = parseAccount({ mode: "manual", ...body }, true, platform);
  if (!f.ok) return f;
  const mode = AUTO_PLATFORMS.includes(platform) && body.mode === undefined ? "auto" : (f.value.mode as string);
  try {
    const rows = await query<Row>(
      `INSERT INTO social_accounts (person_id, platform, handle, url, external_id, mode, followers)
       VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING ${ACCOUNT_COLS}`,
      [personId, platform, f.value.handle, f.value.url ?? null, f.value.external_id ?? null, mode, f.value.followers ?? null],
    );
    return { ok: true, value: rows[0] };
  } catch (e) {
    if (isUnique(e)) return bad("Essa conta já está cadastrada.", 409);
    if ((e as { code?: string }).code === "23503") return bad("Pessoa não encontrada.", 404);
    throw e;
  }
}

export async function updateAccount(id: number, body: Record<string, unknown>): Promise<Result<Row>> {
  const cur = await query<{ platform: Platform }>(`SELECT platform FROM social_accounts WHERE id = $1`, [id]);
  if (!cur[0]) return bad("Conta não encontrada.", 404);
  const f = parseAccount(body, false, cur[0].platform);
  if (!f.ok) return f;
  try {
    return await patchRow("social_accounts", "id", id, f.value, ACCOUNT_COLS);
  } catch (e) {
    if (isUnique(e)) return bad("Essa conta já está cadastrada.", 409);
    throw e;
  }
}

// ---------------------------------------------------------------------------
// Posts
// ---------------------------------------------------------------------------

export async function listPosts(opts: { status?: string; limit?: number }) {
  const params: unknown[] = [];
  let where = "";
  if (opts.status) {
    params.push(opts.status);
    where = `WHERE sp.status = $1`;
  }
  params.push(Math.min(Math.max(opts.limit ?? 40, 1), 200));
  return query<Row>(
    `SELECT sp.id, sp.person_id, p.name AS person_name, sp.platform, sp.url, sp.posted_at, left(sp.text, 280) AS text,
            sp.status, sp.error, sp.attempts, sp.source, sp.submitted_by, sp.deleted_at, sp.created_at,
            (SELECT count(*) FROM claim_occurrences o WHERE o.post_id = sp.id) AS occurrences
     FROM social_posts sp JOIN people p ON p.id = sp.person_id
     ${where}
     ORDER BY sp.created_at DESC, sp.id DESC LIMIT $${params.length}`,
    params,
  );
}

/** Envio de post por link: entra como 'new' e o worker busca, transcreve e extrai. Link repetido devolve o post existente. */
export async function submitPost(body: Record<string, unknown>, who: Identity): Promise<Result<{ post: Row; existing: boolean }>> {
  if (typeof body.url !== "string" || !body.url.trim()) return bad("Informe o link do post.");
  const personId = typeof body.person_id === "string" ? body.person_id : "";
  const person = await query<{ id: string }>(`SELECT id FROM people WHERE id = $1 AND active`, [personId]);
  if (!person[0]) return bad("Escolha uma pessoa ativa.");
  const text = str(body.text, 20000, "O texto");
  if (!text.ok) return text;
  const parsed = parsePostUrl(body.url);
  if ("error" in parsed) return bad(parsed.error);

  const account = await query<{ id: number }>(
    `SELECT id FROM social_accounts WHERE person_id = $1 AND platform = $2 AND active ORDER BY id LIMIT 1`,
    [personId, parsed.platform],
  );
  const rows = await query<Row>(
    `INSERT INTO social_posts (account_id, person_id, platform, external_id, url, text, source, submitted_by, status)
     VALUES ($1,$2,$3,$4,$5,$6,'editor',$7,'new')
     ON CONFLICT (platform, external_id) DO NOTHING
     RETURNING id, person_id, platform, url, status, created_at`,
    [account[0]?.id ?? null, personId, parsed.platform, parsed.external_id, parsed.url, text.value ?? "", who.name],
  );
  if (rows[0]) return { ok: true, value: { post: rows[0], existing: false } };
  const ex = await query<Row>(
    `SELECT id, person_id, platform, url, status, created_at FROM social_posts WHERE platform = $1 AND external_id = $2`,
    [parsed.platform, parsed.external_id],
  );
  return { ok: true, value: { post: ex[0], existing: true } };
}

/** Pede de novo o processamento de um post que falhou (ou foi ignorado). */
export async function retryPost(id: number): Promise<Result<Row>> {
  const rows = await query<Row>(
    `UPDATE social_posts SET status = 'new', error = NULL, attempts = 0
     WHERE id = $1 AND status IN ('error', 'ignored') RETURNING id, status`,
    [id],
  );
  if (rows[0]) return { ok: true, value: rows[0] };
  const ex = await query(`SELECT 1 FROM social_posts WHERE id = $1`, [id]);
  return ex[0] ? bad("Só posts com erro ou ignorados podem ser reenviados.", 409) : bad("Post não encontrado.", 404);
}
