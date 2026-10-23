// Acesso ao banco do worker de redes: contas e checagem por IA.
// Os posts da fila ficam no PostStore (postStore.ts), o resto da vida do post no PostLifecycle (postLifecycle.ts) e a memória
// de checagens no ClaimLedger (claimLedger.ts).
import type { Source, Verdict } from "@debate/shared";
import { addEvent } from "./claimLedger.ts";
import { q, tx } from "./sql.ts";
import type { AccountRow } from "./types.ts";

// ---------- contas ----------

const ACCOUNT_COLS = "a.id, a.person_id, a.platform, a.handle, a.url, a.external_id, a.mode, a.followers, a.last_polled_at, a.last_error";

/** Contas ativas em modo automático, de pessoas ativas, as mais atrasadas primeiro. */
export async function listAutoAccounts(): Promise<AccountRow[]> {
  const r = await q<AccountRow>(
    `SELECT ${ACCOUNT_COLS} FROM social_accounts a JOIN people p ON p.id = a.person_id
      WHERE a.active AND a.mode = 'auto' AND p.active ORDER BY a.last_polled_at NULLS FIRST, a.id`,
  );
  return r.rows;
}

export async function finishPoll(id: number, o: { followers?: number | null; externalId?: string | null; error: string | null }): Promise<void> {
  await q(
    `UPDATE social_accounts SET last_polled_at = now(), last_error = $2,
            followers = COALESCE($3, followers), external_id = COALESCE($4, external_id) WHERE id = $1`,
    [id, o.error, o.followers ?? null, o.externalId ?? null],
  );
}

// ---------- checagem por IA ----------

export interface PendingCheck {
  id: number;
  claim: string;
  person_id: string | null;
}

/** A IA escreve só campos `ai_*`; por isso confere checagens em qualquer estado ativo, inclusive as publicadas. */
export async function listPendingChecks(limit: number): Promise<PendingCheck[]> {
  const r = await q<PendingCheck>(
    `SELECT id, claim, person_id FROM fact_checks WHERE status IN ('triage','checking','review','published') AND ai_status = 'pending' ORDER BY priority DESC, id LIMIT $1`,
    [limit],
  );
  return r.rows;
}

/** Quem disse e o trecho da primeira ocorrência, para o prompt da checagem. */
export async function checkContext(fcId: number): Promise<{ quote: string; who: string }> {
  const r = await q<{ quote: string; name: string | null; role: string | null }>(
    `SELECT o.quote, COALESCE(pp.name, fp.name) AS name, COALESCE(pp.role, fp.role) AS role
       FROM fact_checks f LEFT JOIN people fp ON fp.id = f.person_id
       LEFT JOIN claim_occurrences o ON o.fact_check_id = f.id LEFT JOIN people pp ON pp.id = o.person_id
      WHERE f.id = $1 ORDER BY o.id LIMIT 1`,
    [fcId],
  );
  const row = r.rows[0];
  const claim = (await q<{ claim: string }>("SELECT claim FROM fact_checks WHERE id = $1", [fcId])).rows[0]?.claim ?? "";
  return { quote: row?.quote ?? claim, who: row?.name ? `${row.role ?? "figura pública"} ${row.name}` : "figura pública não identificada" };
}

export interface AiResult {
  verdict: Verdict;
  explanation: string;
  sources: Source[];
  confidence: number | null;
  parts: { fact: string; verdict: Verdict }[];
  /** título sugerido (até 140 caracteres); null se a geração falhou */
  headline: string | null;
}

/** Grava só `ai_*` (nunca status, veredito nem manchete). false = a checagem não está mais esperando a IA. */
export async function saveCheck(id: number, r: AiResult, note: string | null): Promise<boolean> {
  return tx(async (c) => {
    const u = await c.query(
      `UPDATE fact_checks SET ai_status = 'done', ai_error = NULL, ai_verdict = $2, ai_explanation = $3, ai_sources = $4::jsonb, ai_confidence = $5, ai_parts = $6::jsonb, ai_headline = $7
        WHERE id = $1 AND ai_status = 'pending'`,
      [id, r.verdict, r.explanation, JSON.stringify(r.sources), r.confidence, JSON.stringify(r.parts), r.headline],
    );
    if (!u.rowCount) return false;
    await addEvent(c, id, "ia", "ai_checked", note, { verdict: r.verdict, sources: r.sources.length, parts: r.parts.length, headline: r.headline !== null });
    return true;
  });
}

export async function failCheck(id: number, message: string): Promise<void> {
  await tx(async (c) => {
    const u = await c.query("UPDATE fact_checks SET ai_status = 'error', ai_error = $2 WHERE id = $1 AND ai_status = 'pending'", [id, message.slice(0, 500)]);
    if (u.rowCount) await addEvent(c, id, "ia", "note", `Falha na checagem por IA: ${message}`.slice(0, 500));
  });
}
