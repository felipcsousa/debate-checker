// ClaimLedger: o seam entre a memória de checagens (memory.ts) e o banco. Operações finas, cada uma com a sua transação: a
// chamada ao modelo fica fora, no lock de memory.ts, e nunca dentro de uma transação (o pool do worker tem 2 conexões).
// Dois adapters, presos ao mesmo teste de contrato (claimLedger.test.ts): o Postgres daqui (produção) e o em memória de
// claimLedger.memory.ts (testes).
import type pg from "pg";
import { buildSpeakerMaps, resolveSpeaker, type Harm, type PostMetrics, type Source, type Verdict } from "@debate/shared";
import { MATCH_WINDOW_DAYS, poolItem, type PoolItem } from "./match.ts";
import { computePriority, maxHarm, maxReach, postReach } from "./priority.ts";
import { q, tx } from "./sql.ts";
import type { PostRow } from "./types.ts";

export interface OccurrenceInput {
  /** `metrics` e `followers` dão o alcance do post, que entra na prioridade */
  post: Pick<PostRow, "id" | "person_id" | "posted_at" | "url" | "metrics" | "followers">;
  quote: string;
  matchScore: number;
}

export interface ClaimMeta {
  checkworthiness: number;
  harm: Harm;
}

export interface DebateCopy {
  claimId: number;
  quote: string;
  personId: string | null;
  verdict: Verdict;
  explanation: string;
  sources: Source[];
  confidence: number | null;
  parts: { fact: string; verdict: Verdict }[];
}

export interface NewFactCheck extends ClaimMeta {
  claim: string;
  personId: string;
  topic: string | null;
  /** quando a afirmação casou só com uma afirmação de debate: ai_* copiados dela */
  fromDebate?: { copy: DebateCopy; matchScore: number };
}

export interface ClaimLedger {
  /**
   * As checagens (de qualquer status, as descartadas incluídas: uma afirmação repetida reabre a checagem) e as afirmações de debate
   * concluídas e ainda sem checagem editorial, criadas nos últimos `MATCH_WINDOW_DAYS` dias.
   */
  loadPool(): Promise<PoolItem[]>;
  /** O post já tem uma ocorrência com essa citação? */
  occurrenceExists(postId: number, quote: string): Promise<boolean>;
  /**
   * O post repete uma checagem existente: nova ocorrência + evento `matched`.
   * Só a triagem (ou uma checagem descartada que é reaberta) tem checabilidade, dano e prioridade (com o alcance do post) atualizados,
   * na mesma transação, e só se algo muda: em `checking`, `review` ou `published` nada de `fact_checks` é tocado, para não bumpar o
   * `rev` à toa. Checagem descartada volta a `triage`, sem responsável, revisor nem motivo (eventos `reopened` e `matched`).
   * `exists`: a citação já estava no post; `gone`: a checagem não existe mais.
   */
  attach(fcId: number, o: OccurrenceInput, meta: ClaimMeta): Promise<"attached" | "exists" | "gone">;
  /**
   * Cria a checagem em triagem com a ocorrência do post (e a do debate, se houver) e o evento `created`. A prioridade já sai com o
   * alcance do post (a ocorrência do debate não tem alcance).
   * Se a afirmação de debate já é de outra checagem, nada é criado e devolve `existing`: o chamador anexa o post a essa checagem.
   */
  create(n: NewFactCheck, o: OccurrenceInput): Promise<{ id: number; existing: boolean }>;
  /** Dados da afirmação de debate (e da revisão v2, se houver) para copiar à checagem nova; null se não está concluída. */
  loadDebateCopy(claimId: number): Promise<DebateCopy | null>;
}

/** Evento de auditoria da checagem, na transação do chamador. */
export async function addEvent(c: pg.PoolClient, fcId: number, actor: "ia" | "coletor", kind: string, note: string | null, diff?: unknown): Promise<void> {
  await c.query(`INSERT INTO fact_check_events (fact_check_id, actor, kind, note, diff) VALUES ($1,$2,$3,$4,$5::jsonb)`, [
    fcId,
    actor,
    kind,
    note,
    diff === undefined ? null : JSON.stringify(diff),
  ]);
}

/** Maior alcance entre as ocorrências gravadas da checagem (vistas pela transação) e o post que entra. */
async function reachOf(c: pg.PoolClient, fcId: number, o: OccurrenceInput): Promise<number> {
  const r = await c.query<{ metrics: PostMetrics | null; followers: number | null }>(
    `SELECT p.metrics, a.followers FROM claim_occurrences o
       LEFT JOIN social_posts p ON p.id = o.post_id
       LEFT JOIN social_accounts a ON a.id = p.account_id WHERE o.fact_check_id = $1`,
    [fcId],
  );
  return maxReach([...r.rows.map((x) => postReach(x.metrics, x.followers)), postReach(o.post.metrics, o.post.followers)]);
}

async function insertOccurrence(c: pg.PoolClient, fcId: number, o: OccurrenceInput): Promise<boolean> {
  const r = await c.query(
    `INSERT INTO claim_occurrences (fact_check_id, person_id, post_id, quote, said_at, match_score)
     VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (post_id, quote) DO NOTHING`,
    [fcId, o.post.person_id, o.post.id, o.quote, o.post.posted_at, o.matchScore],
  );
  return (r.rowCount ?? 0) > 0;
}

/** A afirmação de debate já pertence a outra checagem (outro processo foi mais rápido). */
class DebateClaimTaken extends Error {
  constructor(public factCheckId: number) {
    super("a afirmação de debate já está ligada a outra checagem");
  }
}

async function attachToFactCheck(fcId: number, o: OccurrenceInput, meta: ClaimMeta): Promise<"attached" | "exists" | "gone"> {
  return tx(async (c) => {
    const fc = (
      await c.query<{ status: string; checkworthiness: number | null; harm: Harm | null; priority: number }>(
        "SELECT status, checkworthiness, harm, priority FROM fact_checks WHERE id = $1 FOR UPDATE",
        [fcId],
      )
    ).rows[0];
    if (!fc) return "gone" as const;
    if (!(await insertOccurrence(c, fcId, o))) return "exists" as const;
    const revived = fc.status === "discarded";
    const triage = revived || fc.status === "triage";
    const sets: string[] = [];
    const params: unknown[] = [fcId];
    const set = (col: string, v: unknown, cast = "") => {
      params.push(v);
      sets.push(`${col} = $${params.length}${cast}`);
    };
    if (revived) sets.push("status = 'triage'", "assignee = NULL", "reviewer = NULL", "discard_reason = NULL");
    if (triage) {
      const cw = Math.max(fc.checkworthiness ?? 0, meta.checkworthiness);
      const harm = maxHarm(fc.harm, meta.harm);
      if (cw !== fc.checkworthiness) set("checkworthiness", cw, "::real");
      if (harm !== fc.harm) set("harm", harm, "::text");
      // `priority` é real: compara com folga para não regravar o mesmo valor
      const priority = computePriority(cw, harm ?? "medio", await reachOf(c, fcId, o));
      if (Math.abs(priority - fc.priority) > 0.005) set("priority", priority, "::real");
    }
    if (sets.length) await c.query(`UPDATE fact_checks SET ${sets.join(", ")} WHERE id = $1`, params);
    if (revived) {
      await addEvent(c, fcId, "ia", "reopened", "A checagem estava descartada, mas a afirmação voltou a aparecer; reaberta na triagem.", {
        from: "discarded",
        post_id: o.post.id,
        url: o.post.url,
      });
    }
    await addEvent(c, fcId, "ia", "matched", "Afirmação repetida em novo post.", { post_id: o.post.id, url: o.post.url, quote: o.quote, match_score: o.matchScore });
    return "attached" as const;
  });
}

async function createFactCheck(n: NewFactCheck, o: OccurrenceInput): Promise<{ id: number; existing: boolean }> {
  try {
    return { id: await createInTx(n, o), existing: false };
  } catch (e) {
    if (e instanceof DebateClaimTaken) return { id: e.factCheckId, existing: true };
    throw e;
  }
}

async function createInTx(n: NewFactCheck, o: OccurrenceInput): Promise<number> {
  const priority = computePriority(n.checkworthiness, n.harm, postReach(o.post.metrics, o.post.followers));
  return tx(async (c) => {
    const d = n.fromDebate?.copy;
    const r = await c.query<{ id: number }>(
      `INSERT INTO fact_checks (claim, person_id, topic, status, priority, checkworthiness, harm, ai_status, ai_verdict, ai_explanation, ai_sources, ai_confidence, ai_parts)
       VALUES ($1,$2,$3,'triage',$4,$5,$6,$7,$8,$9,$10::jsonb,$11,$12::jsonb) RETURNING id`,
      [n.claim, n.personId, n.topic, priority, n.checkworthiness, n.harm, d ? "done" : "pending", d?.verdict ?? null, d?.explanation ?? null, JSON.stringify(d?.sources ?? []), d?.confidence ?? null, JSON.stringify(d?.parts ?? [])],
    );
    const fcId = r.rows[0]!.id;
    await addEvent(c, fcId, "coletor", "created", d ? "Criada a partir de um post que repete uma afirmação de debate já checada." : "Criada a partir de um post.", {
      post_id: o.post.id,
      url: o.post.url,
      debate_claim_id: d?.claimId ?? null,
    });
    if (d) {
      const occ = await c.query(
        `INSERT INTO claim_occurrences (fact_check_id, person_id, debate_claim_id, quote, match_score) VALUES ($1,$2,$3,$4,1) ON CONFLICT (debate_claim_id) DO NOTHING`,
        [fcId, d.personId, d.claimId, d.quote],
      );
      if (!occ.rowCount) {
        const owner = (await c.query<{ fact_check_id: number }>("SELECT fact_check_id FROM claim_occurrences WHERE debate_claim_id = $1", [d.claimId])).rows[0];
        if (owner) throw new DebateClaimTaken(owner.fact_check_id);
      }
      await addEvent(c, fcId, "ia", "ai_checked", "Veredito da IA copiado da checagem do debate.", { debate_claim_id: d.claimId, verdict: d.verdict });
    }
    const score = n.fromDebate ? Math.min(0.99, n.fromDebate.matchScore) : 1;
    if (!(await insertOccurrence(c, fcId, { ...o, matchScore: score }))) throw new Error("ocorrência do post já existia");
    return fcId;
  });
}

/** Adapter Postgres (o banco de DATABASE_URL, pelo pool de ../db.ts). */
export function createPgClaimLedger(): ClaimLedger {
  return {
    async loadPool() {
      const fcs = await q<{ id: number; claim: string }>(`SELECT id, claim FROM fact_checks WHERE created_at > now() - make_interval(days => $1)`, [MATCH_WINDOW_DAYS]);
      // afirmações de debate concluídas e ainda sem checagem editorial (as já ligadas a uma entram pelo texto da checagem)
      const claims = await q<{ id: number; claim: string }>(
        `SELECT c.id, c.claim FROM claims c
          WHERE c.status = 'done' AND c.verdict IS NOT NULL AND c.duplicate_of IS NULL AND c.created_at > now() - make_interval(days => $1)
            AND NOT EXISTS (SELECT 1 FROM claim_occurrences o WHERE o.debate_claim_id = c.id)`,
        [MATCH_WINDOW_DAYS],
      );
      return [...fcs.rows.map((r) => poolItem("fact_check", r.id, r.claim)), ...claims.rows.map((r) => poolItem("debate_claim", r.id, r.claim))];
    },

    async occurrenceExists(postId, quote) {
      const r = await q("SELECT 1 FROM claim_occurrences WHERE post_id = $1 AND quote = $2", [postId, quote]);
      return r.rows.length > 0;
    },

    attach: attachToFactCheck,
    create: createFactCheck,

    async loadDebateCopy(claimId) {
      const r = await q<any>(
        `SELECT c.id, c.debate_id, c.quote, c.verdict, c.explanation, c.sources, c.confidence,
                r.verdict AS r_verdict, r.explanation AS r_explanation, r.sources AS r_sources, r.confidence AS r_confidence, r.parts AS r_parts,
                s.speaker_label, s.speaker_override, s.speaker_ai
           FROM claims c JOIN segments s ON s.id = c.segment_id LEFT JOIN claim_reviews r ON r.claim_id = c.id
          WHERE c.id = $1 AND c.status = 'done' AND c.verdict IS NOT NULL`,
        [claimId],
      );
      const c = r.rows[0];
      if (!c) return null;
      const maps = buildSpeakerMaps((await q<{ label: string; person: string; source: string }>("SELECT label, person, source FROM speaker_map WHERE debate_id = $1", [c.debate_id])).rows);
      const who = resolveSpeaker({ speaker_label: c.speaker_label, speaker_override: c.speaker_override, speaker_ai: c.speaker_ai }, maps);
      const known = who ? (await q("SELECT 1 FROM people WHERE id = $1", [who])).rows.length > 0 : false;
      const rev = c.r_verdict !== null;
      return {
        claimId: c.id,
        quote: c.quote,
        personId: known ? who : null,
        verdict: rev ? c.r_verdict : c.verdict,
        explanation: (rev ? c.r_explanation : c.explanation) ?? "",
        sources: (rev ? c.r_sources : c.sources) ?? [],
        confidence: (rev ? c.r_confidence : c.confidence) ?? null,
        parts: rev ? c.r_parts ?? [] : [],
      };
    },
  };
}
