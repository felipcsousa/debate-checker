// Adapter em memória do ClaimLedger, só para testes. Segue o mesmo contrato do Postgres (claimLedger.test.ts). Cada operação é
// síncrona por dentro, então é atômica como a transação do Postgres.
import type { Harm, Source, Verdict } from "@debate/shared";
import { type ClaimLedger, type DebateCopy, type OccurrenceInput } from "./claimLedger.ts";
import { MATCH_WINDOW_DAYS, poolItem } from "./match.ts";
import { computePriority, maxHarm, maxReach, postReach } from "./priority.ts";

export interface FactCheckRow {
  id: number;
  claim: string;
  person_id: string | null;
  topic: string | null;
  status: string;
  priority: number;
  checkworthiness: number | null;
  harm: Harm | null;
  ai_status: string;
  ai_verdict: Verdict | null;
  ai_explanation: string | null;
  ai_sources: Source[];
  ai_confidence: number | null;
  ai_parts: { fact: string; verdict: Verdict }[];
  assignee: string | null;
  reviewer: string | null;
  discard_reason: string | null;
  /** sobe a cada gravação na linha, como o gatilho bump_rev do Postgres */
  rev: number;
}

export interface OccurrenceRow {
  fact_check_id: number;
  person_id: string | null;
  post_id: number | null;
  debate_claim_id: number | null;
  quote: string;
  said_at: Date | null;
  match_score: number;
}

export interface EventRow {
  fact_check_id: number;
  actor: "ia" | "coletor";
  kind: string;
  note: string | null;
  diff: unknown;
}

type PostRef = OccurrenceInput["post"];

export interface SeedFactCheck {
  claim: string;
  status?: string;
  personId?: string | null;
  checkworthiness?: number | null;
  harm?: Harm | null;
  priority?: number;
  assignee?: string | null;
  reviewer?: string | null;
  discardReason?: string | null;
  /** criada há tantos dias (fora da janela da memória a partir de MATCH_WINDOW_DAYS) */
  ageDays?: number;
  /** ocorrências de posts já gravadas (o alcance delas entra na prioridade) */
  occurrences?: { post: PostRef; quote: string }[];
}

export interface SeedDebateClaim {
  /** a afirmação como entra no conjunto de candidatas */
  claim: string;
  /** o que `loadDebateCopy` devolve (`claimId` é ignorado: vale o id sorteado) */
  copy: Omit<DebateCopy, "claimId">;
  /** `done` por padrão; outro status deixa a afirmação de fora do conjunto e da cópia */
  status?: string;
  duplicateOf?: number | null;
  ageDays?: number;
}

export interface MemoryClaimLedger extends ClaimLedger {
  /** Põe uma checagem na tabela e devolve o id. */
  seedFactCheck(o: SeedFactCheck): number;
  /** Põe uma afirmação de debate na tabela e devolve o id. */
  seedDebateClaim(o: SeedDebateClaim): number;
  /** A checagem como está agora (cópia), ou undefined. */
  factCheck(id: number): FactCheckRow | undefined;
  factChecks(): FactCheckRow[];
  /** Os eventos da checagem, na ordem em que foram gravados. */
  events(fcId: number): EventRow[];
  occurrences(fcId: number): OccurrenceRow[];
}

interface StoredFc {
  row: FactCheckRow;
  createdAt: number;
}

interface StoredClaim {
  claim: string;
  copy: DebateCopy;
  status: string;
  duplicateOf: number | null;
  createdAt: number;
}

const DAY_MS = 86_400_000;

export function createMemoryClaimLedger(o: { now?: () => number } = {}): MemoryClaimLedger {
  const now = o.now ?? Date.now;
  const fcs = new Map<number, StoredFc>();
  const claims = new Map<number, StoredClaim>();
  const occs: OccurrenceRow[] = [];
  const evts: EventRow[] = [];
  // o alcance de uma ocorrência vem do post como está agora; aqui, do último que o ledger viu
  const posts = new Map<number, Pick<PostRef, "metrics" | "followers">>();
  let nextFc = 1;
  let nextClaim = 1;
  let rev = 0;

  const event = (fcId: number, actor: EventRow["actor"], kind: string, note: string | null, diff?: unknown) =>
    void evts.push({ fact_check_id: fcId, actor, kind, note, diff: diff === undefined ? null : structuredClone(diff) });

  /** false = a citação já estava no post (ON CONFLICT DO NOTHING) */
  function insertOccurrence(fcId: number, i: OccurrenceInput): boolean {
    if (occs.some((x) => x.post_id === i.post.id && x.quote === i.quote)) return false;
    posts.set(i.post.id, { metrics: structuredClone(i.post.metrics), followers: i.post.followers });
    occs.push({ fact_check_id: fcId, person_id: i.post.person_id, post_id: i.post.id, debate_claim_id: null, quote: i.quote, said_at: i.post.posted_at, match_score: i.matchScore });
    return true;
  }

  const reachOf = (fcId: number, i: OccurrenceInput): number =>
    maxReach([
      ...occs.filter((x) => x.fact_check_id === fcId).map((x) => (x.post_id === null ? 0 : postReach(posts.get(x.post_id)?.metrics, posts.get(x.post_id)?.followers))),
      postReach(i.post.metrics, i.post.followers),
    ]);

  function addFactCheck(fields: Partial<FactCheckRow> & Pick<FactCheckRow, "claim">, createdAt = now()): StoredFc {
    const id = nextFc++;
    const row: FactCheckRow = {
      person_id: null,
      topic: null,
      status: "triage",
      priority: 0,
      checkworthiness: null,
      harm: null,
      ai_status: "pending",
      ai_verdict: null,
      ai_explanation: null,
      ai_sources: [],
      ai_confidence: null,
      ai_parts: [],
      assignee: null,
      reviewer: null,
      discard_reason: null,
      ...fields,
      id,
      rev: ++rev,
    };
    const s = { row, createdAt };
    fcs.set(id, s);
    return s;
  }

  return {
    seedFactCheck(s) {
      const fc = addFactCheck(
        {
          claim: s.claim,
          status: s.status ?? "triage",
          person_id: s.personId ?? null,
          checkworthiness: s.checkworthiness ?? null,
          harm: s.harm ?? null,
          priority: s.priority ?? 0,
          assignee: s.assignee ?? null,
          reviewer: s.reviewer ?? null,
          discard_reason: s.discardReason ?? null,
        },
        now() - (s.ageDays ?? 0) * DAY_MS,
      );
      for (const x of s.occurrences ?? []) insertOccurrence(fc.row.id, { post: x.post, quote: x.quote, matchScore: 1 });
      return fc.row.id;
    },

    seedDebateClaim(s) {
      const id = nextClaim++;
      claims.set(id, { claim: s.claim, copy: { ...structuredClone(s.copy), claimId: id }, status: s.status ?? "done", duplicateOf: s.duplicateOf ?? null, createdAt: now() - (s.ageDays ?? 0) * DAY_MS });
      return id;
    },

    factCheck(id) {
      const s = fcs.get(id);
      return s && structuredClone(s.row);
    },

    factChecks() {
      return [...fcs.values()].map((s) => structuredClone(s.row));
    },

    events(fcId) {
      return structuredClone(evts.filter((e) => e.fact_check_id === fcId));
    },

    occurrences(fcId) {
      return structuredClone(occs.filter((x) => x.fact_check_id === fcId));
    },

    async loadPool() {
      const since = now() - MATCH_WINDOW_DAYS * DAY_MS;
      return [
        ...[...fcs.values()].filter((s) => s.createdAt > since).map((s) => poolItem("fact_check", s.row.id, s.row.claim)),
        ...[...claims.entries()]
          .filter(([id, c]) => c.status === "done" && c.duplicateOf === null && c.createdAt > since && !occs.some((x) => x.debate_claim_id === id))
          .map(([id, c]) => poolItem("debate_claim", id, c.claim)),
      ];
    },

    async occurrenceExists(postId, quote) {
      return occs.some((x) => x.post_id === postId && x.quote === quote);
    },

    async attach(fcId, i, meta) {
      const fc = fcs.get(fcId)?.row;
      if (!fc) return "gone";
      if (!insertOccurrence(fcId, i)) return "exists";
      const revived = fc.status === "discarded";
      const triage = revived || fc.status === "triage";
      let changed = revived;
      if (revived) Object.assign(fc, { status: "triage", assignee: null, reviewer: null, discard_reason: null });
      if (triage) {
        const cw = Math.max(fc.checkworthiness ?? 0, meta.checkworthiness);
        const harm = maxHarm(fc.harm, meta.harm);
        if (cw !== fc.checkworthiness || harm !== fc.harm) changed = true;
        fc.checkworthiness = cw;
        fc.harm = harm;
        // `priority` é real: compara com folga para não regravar o mesmo valor
        const priority = computePriority(cw, harm ?? "medio", reachOf(fcId, i));
        if (Math.abs(priority - fc.priority) > 0.005) {
          fc.priority = priority;
          changed = true;
        }
      }
      if (changed) fc.rev = ++rev;
      if (revived) {
        event(fcId, "ia", "reopened", "A checagem estava descartada, mas a afirmação voltou a aparecer; reaberta na triagem.", { from: "discarded", post_id: i.post.id, url: i.post.url });
      }
      event(fcId, "ia", "matched", "Afirmação repetida em novo post.", { post_id: i.post.id, url: i.post.url, quote: i.quote, match_score: i.matchScore });
      return "attached";
    },

    async create(n, i) {
      const d = n.fromDebate?.copy;
      // o Postgres desfaz a transação inteira nos dois casos: aqui nada é gravado antes de conferir
      if (d) {
        const owner = occs.find((x) => x.debate_claim_id === d.claimId);
        if (owner) return { id: owner.fact_check_id, existing: true };
      }
      if (occs.some((x) => x.post_id === i.post.id && x.quote === i.quote)) throw new Error("ocorrência do post já existia");
      const fc = addFactCheck({
        claim: n.claim,
        person_id: n.personId,
        topic: n.topic,
        priority: computePriority(n.checkworthiness, n.harm, postReach(i.post.metrics, i.post.followers)),
        checkworthiness: n.checkworthiness,
        harm: n.harm,
        ai_status: d ? "done" : "pending",
        ai_verdict: d?.verdict ?? null,
        ai_explanation: d?.explanation ?? null,
        ai_sources: structuredClone(d?.sources ?? []),
        ai_confidence: d?.confidence ?? null,
        ai_parts: structuredClone(d?.parts ?? []),
      }).row;
      event(fc.id, "coletor", "created", d ? "Criada a partir de um post que repete uma afirmação de debate já checada." : "Criada a partir de um post.", {
        post_id: i.post.id,
        url: i.post.url,
        debate_claim_id: d?.claimId ?? null,
      });
      if (d) {
        occs.push({ fact_check_id: fc.id, person_id: d.personId, post_id: null, debate_claim_id: d.claimId, quote: d.quote, said_at: null, match_score: 1 });
        event(fc.id, "ia", "ai_checked", "Veredito da IA copiado da checagem do debate.", { debate_claim_id: d.claimId, verdict: d.verdict });
      }
      insertOccurrence(fc.id, { ...i, matchScore: n.fromDebate ? Math.min(0.99, n.fromDebate.matchScore) : 1 });
      return { id: fc.id, existing: false };
    },

    async loadDebateCopy(claimId) {
      const c = claims.get(claimId);
      return c && c.status === "done" ? structuredClone(c.copy) : null;
    },
  };
}
