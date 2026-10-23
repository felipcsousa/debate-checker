// Adapter em memória do FactCheckStore, para os testes. Uma exclusão mútua serializa as unidades de trabalho inteiras (no Postgres
// o FOR UPDATE faz o papel); o estado é copiado no começo e restaurado se a unidade lança (rollback). O slug único é imposto
// lançando um erro com code "23505", como o Postgres. Sem rev: nada no ciclo da checagem depende dele.
import type { FactCheck, FactCheckEvent } from "@debate/shared";
import { SET_COLS, editorialHash, type DeskOccurrence, type Detail, type EditorialUpdate, type EventInput, type FactCheckRow, type FactCheckStore, type FactCheckTx } from "./factcheck-store";

interface OccurrenceRow {
  id: number;
  fact_check_id: number;
  quote: string;
}

interface PersonRow {
  id: string;
  name: string;
  party: string | null;
  color: string | null;
  photo_url: string | null;
}

interface State {
  checks: Map<number, FactCheckRow>;
  occurrences: OccurrenceRow[];
  events: (FactCheckEvent & { fact_check_id: number })[];
  people: Map<string, PersonRow>;
  next: { check: number; occurrence: number; event: number };
}

/** Colunas que o teste pode escolher ao semear uma checagem; o resto tem o padrão do schema. */
export type SeedCheck = Partial<Pick<FactCheck, "claim" | "status" | "assignee" | "reviewer" | "headline" | "explanation" | "verdict" | "sources" | "priority" | "slug" | "person_id" | "topic" | "discard_reason" | "published_at" | "ai_status" | "ai_verdict" | "ai_explanation" | "ai_sources" | "ai_confidence" | "ai_headline">>;

export interface MemoryFactCheckStore extends FactCheckStore {
  seed(s?: SeedCheck): number;
  addOccurrence(factCheckId: number, quote?: string): number;
  addPerson(id: string, name: string): void;
  get(id: number): FactCheckRow | undefined;
  events(id: number): FactCheckEvent[];
  occurrenceCount(id: number): number;
  /** O que o worker faz por fora do ciclo (ai_*, priority, harm): grava sem passar pela unidade de trabalho. */
  patch(id: number, cols: Record<string, unknown>): void;
}

const clone = <T>(v: T): T => structuredClone(v);

function duplicateSlug(slug: string): Error {
  return Object.assign(new Error(`duplicate key value violates unique constraint "fact_checks_slug_key" (${slug})`), { code: "23505" });
}

export function createMemoryFactCheckStore(): MemoryFactCheckStore {
  let s: State = {
    checks: new Map(),
    occurrences: [],
    events: [],
    people: new Map(),
    next: { check: 1, occurrence: 1, event: 1 },
  };
  let tail: Promise<unknown> = Promise.resolve();

  function detailOf(id: number): Detail | null {
    const row = s.checks.get(id);
    if (!row) return null;
    const person = row.person_id ? (s.people.get(row.person_id as string) ?? null) : null;
    return clone({
      fact_check: row as unknown as FactCheck,
      editorial_hash: editorialHash(row),
      person,
      occurrences: s.occurrences
        .filter((o) => o.fact_check_id === id)
        .map(
          (o): DeskOccurrence => ({
            id: o.id,
            quote: o.quote,
            said_at: null,
            match_score: null,
            platform: null,
            url: null,
            text: null,
            transcript: null,
            archive_url: null,
            metrics: null,
            media: null,
            posted_at: null,
            deleted_at: null,
            edited_at: null,
            debate_slug: null,
            debate_title: null,
            debate_claim_id: null,
            debate_seconds: null,
          }),
        ),
      events: s.events.filter((e) => e.fact_check_id === id).sort((a, b) => b.id - a.id),
    });
  }

  const tx: FactCheckTx = {
    async lock(ids) {
      return [...new Set(ids)]
        .sort((a, b) => a - b)
        .flatMap((id) => (s.checks.has(id) ? [clone(s.checks.get(id)!)] : []));
    },

    async countOccurrences(id) {
      return s.occurrences.filter((o) => o.fact_check_id === id).length;
    },

    async takenSlugs(base) {
      return [...s.checks.values()].map((r) => r.slug as string | null).filter((slug): slug is string => slug != null && (slug === base || slug.startsWith(`${base}-`)));
    },

    async update(id, { set, slug, stampPublishedAt }: EditorialUpdate) {
      const row = s.checks.get(id);
      if (!row) return;
      const cols = set as Record<string, unknown>;
      let touched = false;
      for (const col of [...SET_COLS, "sources"]) {
        if (col in cols) {
          row[col] = clone(cols[col]);
          touched = true;
        }
      }
      if (slug !== undefined) {
        for (const other of s.checks.values()) if (other !== row && other.slug === slug) throw duplicateSlug(slug);
        row.slug = slug;
        touched = true;
      }
      if (stampPublishedAt) {
        row.published_at ??= new Date();
        touched = true;
      }
      if (touched) row.updated_at = new Date();
    },

    async insertEvent(id, actor, ev: EventInput) {
      s.events.push({
        id: s.next.event++,
        fact_check_id: id,
        actor,
        kind: ev.kind as FactCheckEvent["kind"],
        note: ev.note,
        diff: ev.diff == null ? null : clone(ev.diff as Record<string, unknown>),
        public: ev.public,
        created_at: new Date().toISOString(),
      });
    },

    async moveOccurrences(from, to) {
      let n = 0;
      for (const o of s.occurrences) {
        if (o.fact_check_id === from) {
          o.fact_check_id = to;
          n++;
        }
      }
      return n;
    },

    async raisePriority(id, atLeast) {
      const row = s.checks.get(id);
      if (row) row.priority = Math.max(Number(row.priority), atLeast);
    },

    async detail(id) {
      return detailOf(id);
    },
  };

  return {
    run(fn) {
      const turn = tail.then(async () => {
        const snapshot = clone(s);
        try {
          return await fn(tx);
        } catch (e) {
          s = snapshot;
          throw e;
        }
      });
      tail = turn.catch(() => {});
      return turn;
    },

    async detail(id) {
      return detailOf(id);
    },

    seed(c = {}) {
      const id = s.next.check++;
      const now = new Date();
      s.checks.set(id, {
        id,
        slug: null,
        claim: "O PIB cresceu 10% em 2024.",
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
        ai_headline: null,
        ai_error: null,
        verdict: null,
        headline: null,
        explanation: null,
        sources: [],
        assignee: null,
        reviewer: null,
        discard_reason: null,
        published_at: null,
        created_at: now,
        updated_at: now,
        ...clone(c),
      });
      return id;
    },

    addOccurrence(factCheckId, quote = "trecho literal") {
      const id = s.next.occurrence++;
      s.occurrences.push({ id, fact_check_id: factCheckId, quote });
      return id;
    },

    addPerson(id, name) {
      s.people.set(id, { id, name, party: null, color: null, photo_url: null });
    },

    get: (id) => (s.checks.has(id) ? clone(s.checks.get(id)!) : undefined),
    events: (id) => clone(s.events.filter((e) => e.fact_check_id === id).sort((a, b) => a.id - b.id)),
    occurrenceCount: (id) => s.occurrences.filter((o) => o.fact_check_id === id).length,
    patch(id, cols) {
      Object.assign(s.checks.get(id)!, clone(cols));
    },
  };
}
