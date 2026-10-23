// Teste de contrato do ClaimLedger: o mesmo conjunto roda no adapter em memória e no Postgres (este só com TEST_DATABASE_URL).
import { after, before, beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import type { Harm, PostMetrics, Source, Verdict } from "@debate/shared";
import { closePool, getPool } from "../db.ts";
import { recreateTestDatabase, skipWithoutTestDb } from "../testDb.ts";
import type { ClaimLedger, DebateCopy, NewFactCheck, OccurrenceInput } from "./claimLedger.ts";
import { createPgClaimLedger } from "./claimLedger.ts";
import { createMemoryClaimLedger, type EventRow, type FactCheckRow, type OccurrenceRow, type SeedFactCheck } from "./claimLedger.memory.ts";
import { MATCH_WINDOW_DAYS } from "./match.ts";
import { computePriority } from "./priority.ts";

type Post = OccurrenceInput["post"];

/** Uma afirmação de debate como o banco a guarda; `review` é a revisão v2, que vence os campos da v1. */
interface DebateSpec {
  claim: string;
  quote: string;
  /** quem falou (override do segmento): uma pessoa que existe, ou null para falante desconhecido */
  speaker: string | null;
  verdict: Verdict;
  explanation: string;
  sources: Source[];
  confidence: number | null;
  review?: { verdict: Verdict; explanation: string; sources: Source[]; confidence: number | null; parts: { fact: string; verdict: Verdict }[] };
  status?: string;
  duplicateOf?: number | null;
  ageDays?: number;
}

/** O que `loadDebateCopy` deve devolver para a afirmação. */
function resolved(s: DebateSpec): Omit<DebateCopy, "claimId"> {
  const r = s.review;
  return {
    quote: s.quote,
    personId: s.speaker,
    verdict: r?.verdict ?? s.verdict,
    explanation: r?.explanation ?? s.explanation,
    sources: r?.sources ?? s.sources,
    confidence: r ? r.confidence : s.confidence,
    parts: r?.parts ?? [],
  };
}

/** O que o teste precisa além do ClaimLedger: montar as tabelas e ler o que o ledger gravou. */
interface Harness {
  ledger: ClaimLedger;
  /** Um post já gravado (no Postgres, as ocorrências dependem da linha em social_posts). */
  post(o?: { views?: number; followers?: number }): Promise<Post>;
  seedFactCheck(o: SeedFactCheck): Promise<number>;
  seedDebateClaim(s: DebateSpec): Promise<number>;
  factCheck(id: number): Promise<FactCheckRow | undefined>;
  factChecks(): Promise<FactCheckRow[]>;
  events(fcId: number): Promise<EventRow[]>;
  occurrences(fcId: number): Promise<OccurrenceRow[]>;
}

const PERSON = "fulano";

function memoryHarness(): Harness {
  const ledger = createMemoryClaimLedger();
  let posts = 0;
  return {
    ledger,
    async post(o = {}) {
      const id = ++posts;
      return { id, person_id: PERSON, posted_at: new Date("2026-10-01T12:00:00.000Z"), url: `https://exemplo.org/p/${id}`, metrics: o.views === undefined ? {} : { views: o.views }, followers: o.followers ?? null };
    },
    async seedFactCheck(o) {
      return ledger.seedFactCheck(o);
    },
    async seedDebateClaim(s) {
      return ledger.seedDebateClaim({ claim: s.claim, copy: resolved(s), status: s.status, duplicateOf: s.duplicateOf, ageDays: s.ageDays });
    },
    async factCheck(id) {
      return ledger.factCheck(id);
    },
    async factChecks() {
      return ledger.factChecks();
    },
    async events(fcId) {
      return ledger.events(fcId);
    },
    async occurrences(fcId) {
      return ledger.occurrences(fcId);
    },
  };
}

const FC_COLS =
  "id, rev, claim, person_id, topic, status, priority, checkworthiness, harm, ai_status, ai_verdict, ai_explanation, ai_sources, ai_confidence, ai_parts, assignee, reviewer, discard_reason";

async function pgHarness(): Promise<Harness> {
  // o pool usa DATABASE_URL: só segue se recreateTestDatabase já o apontou para o banco de teste
  assert.ok(process.env.TEST_DATABASE_URL && process.env.DATABASE_URL === process.env.TEST_DATABASE_URL, "DATABASE_URL não é o banco de teste");
  const db = getPool();
  await db.query("TRUNCATE social_posts, social_accounts, people, fact_checks, debates, claims RESTART IDENTITY CASCADE");
  await db.query("INSERT INTO people (id, name) VALUES ($1, 'Fulano')", [PERSON]);
  await db.query("INSERT INTO debates (slug, title) VALUES ('d', 'Debate')");
  let n = 0;
  const factChecks = async (where = "TRUE", params: unknown[] = []) => (await db.query<FactCheckRow>(`SELECT ${FC_COLS} FROM fact_checks WHERE ${where} ORDER BY id`, params)).rows;
  return {
    ledger: createPgClaimLedger(),
    async post(o = {}) {
      n++;
      let account: number | null = null;
      if (o.followers !== undefined) {
        account = (await db.query<{ id: number }>("INSERT INTO social_accounts (person_id, platform, handle, followers) VALUES ($1, 'bluesky', $2, $3) RETURNING id", [PERSON, `conta-${n}`, o.followers])).rows[0]!.id;
      }
      const metrics: PostMetrics = o.views === undefined ? {} : { views: o.views };
      const posted = new Date("2026-10-01T12:00:00.000Z");
      const r = await db.query<{ id: number; url: string }>(
        `INSERT INTO social_posts (account_id, person_id, platform, external_id, url, posted_at, metrics) VALUES ($1, $2, 'bluesky', $3, $4, $5, $6::jsonb) RETURNING id, url`,
        [account, PERSON, `ext-${n}`, `https://exemplo.org/p/${n}`, posted, JSON.stringify(metrics)],
      );
      return { id: r.rows[0]!.id, person_id: PERSON, posted_at: posted, url: r.rows[0]!.url, metrics, followers: o.followers ?? null };
    },
    async seedFactCheck(o) {
      const r = await db.query<{ id: number }>(
        `INSERT INTO fact_checks (claim, person_id, status, priority, checkworthiness, harm, assignee, reviewer, discard_reason, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, now() - make_interval(days => $10::int)) RETURNING id`,
        [o.claim, o.personId ?? null, o.status ?? "triage", o.priority ?? 0, o.checkworthiness ?? null, o.harm ?? null, o.assignee ?? null, o.reviewer ?? null, o.discardReason ?? null, o.ageDays ?? 0],
      );
      const id = r.rows[0]!.id;
      for (const x of o.occurrences ?? []) {
        await db.query("INSERT INTO claim_occurrences (fact_check_id, person_id, post_id, quote, said_at, match_score) VALUES ($1, $2, $3, $4, $5, 1)", [id, x.post.person_id, x.post.id, x.quote, x.post.posted_at]);
      }
      return id;
    },
    async seedDebateClaim(s) {
      n++;
      const seg = await db.query<{ id: number }>("INSERT INTO segments (debate_id, speaker_override, start_ms, end_ms, text) VALUES (1, $1, 0, 1000, 'fala') RETURNING id", [s.speaker]);
      const c = await db.query<{ id: number }>(
        `INSERT INTO claims (debate_id, segment_id, start_ms, quote, claim, duplicate_of, status, verdict, explanation, sources, confidence, created_at)
         VALUES (1, $1, 0, $2, $3, $4, $5, $6, $7, $8::jsonb, $9, now() - make_interval(days => $10::int)) RETURNING id`,
        [seg.rows[0]!.id, s.quote, s.claim, s.duplicateOf ?? null, s.status ?? "done", s.verdict, s.explanation, JSON.stringify(s.sources), s.confidence, s.ageDays ?? 0],
      );
      const id = c.rows[0]!.id;
      if (s.review) {
        const r = s.review;
        await db.query("INSERT INTO claim_reviews (claim_id, debate_id, verdict, explanation, sources, confidence, parts) VALUES ($1, 1, $2, $3, $4::jsonb, $5, $6::jsonb)", [
          id,
          r.verdict,
          r.explanation,
          JSON.stringify(r.sources),
          r.confidence,
          JSON.stringify(r.parts),
        ]);
      }
      return id;
    },
    async factCheck(id) {
      return (await factChecks("id = $1", [id]))[0];
    },
    factChecks,
    async events(fcId) {
      return (await db.query<EventRow>("SELECT fact_check_id, actor, kind, note, diff FROM fact_check_events WHERE fact_check_id = $1 ORDER BY id", [fcId])).rows;
    },
    async occurrences(fcId) {
      return (await db.query<OccurrenceRow>("SELECT fact_check_id, person_id, post_id, debate_claim_id, quote, said_at, match_score FROM claim_occurrences WHERE fact_check_id = $1 ORDER BY id", [fcId])).rows;
    },
  };
}

const ADAPTERS: { name: string; skip?: string; setup?: () => Promise<void>; teardown?: () => Promise<void>; fresh: () => Harness | Promise<Harness> }[] = [
  { name: "memória", fresh: memoryHarness },
  { name: "Postgres", skip: skipWithoutTestDb, setup: () => recreateTestDatabase(), teardown: closePool, fresh: pgHarness },
];

const near = (actual: number, expected: number, msg?: string) => assert.ok(Math.abs(actual - expected) < 0.01, `${msg ?? ""} esperava ${expected}, veio ${actual}`);
const kinds = (events: EventRow[]) => events.map((e) => e.kind);
const byId = <T extends { id: number }>(rows: T[]) => [...rows].sort((a, b) => a.id - b.id);

const SOURCES: Source[] = [{ title: "IBGE", url: "https://ibge.gov.br" }];
const debate = (o: Partial<DebateSpec> = {}): DebateSpec => ({
  claim: "o desemprego caiu para 6 por cento",
  quote: "o desemprego caiu para seis por cento",
  speaker: PERSON,
  verdict: "falso",
  explanation: "Dado desatualizado.",
  sources: SOURCES,
  confidence: 0.8,
  ...o,
});
const meta = (checkworthiness: number, harm: Harm) => ({ checkworthiness, harm });
const newFc = (o: Partial<NewFactCheck> = {}): NewFactCheck => ({ claim: "a inflação passou de 10 por cento", personId: PERSON, topic: "economia", ...meta(7, "alto"), ...o });

for (const a of ADAPTERS) {
  describe(`ClaimLedger (${a.name})`, { skip: a.skip }, () => {
    let h: Harness;
    before(async () => a.setup?.());
    after(async () => a.teardown?.());
    beforeEach(async () => {
      h = await a.fresh();
    });

    test("loadPool: checagens de qualquer status, as descartadas incluídas, dentro da janela", async () => {
      const triage = await h.seedFactCheck({ claim: "afirmação da triagem" });
      const discarded = await h.seedFactCheck({ claim: "afirmação descartada", status: "discarded" });
      const published = await h.seedFactCheck({ claim: "afirmação publicada", status: "published" });
      await h.seedFactCheck({ claim: "afirmação velha", ageDays: MATCH_WINDOW_DAYS + 5 });
      const pool = await h.ledger.loadPool();
      assert.deepEqual(
        pool.map((p) => [p.kind, p.id, p.text]).sort((x, y) => Number(x[1]) - Number(y[1])),
        [["fact_check", triage, "afirmação da triagem"], ["fact_check", discarded, "afirmação descartada"], ["fact_check", published, "afirmação publicada"]],
      );
      assert.ok(pool[0]!.tokens.size > 0);
    });

    test("loadPool: afirmações de debate concluídas e sem checagem, dentro da janela", async () => {
      const ok = await h.seedDebateClaim(debate({ claim: "afirmação de debate" }));
      await h.seedDebateClaim(debate({ claim: "ainda em checagem", status: "pending" }));
      await h.seedDebateClaim(debate({ claim: "afirmação de debate velha", ageDays: MATCH_WINDOW_DAYS + 5 }));
      await h.seedDebateClaim(debate({ claim: "duplicata", duplicateOf: ok }));
      const taken = await h.seedDebateClaim(debate({ claim: "já ligada a uma checagem" }));
      const copy = await h.ledger.loadDebateCopy(taken);
      assert.ok(copy);
      const made = await h.ledger.create(newFc({ fromDebate: { copy, matchScore: 1 } }), { post: await h.post(), quote: "citação", matchScore: 1 });
      assert.equal(made.existing, false);
      const pool = await h.ledger.loadPool();
      // a ligada entra pelo texto da checagem criada, não como afirmação de debate
      assert.deepEqual(pool.filter((p) => p.kind === "debate_claim").map((p) => [p.id, p.text]), [[ok, "afirmação de debate"]]);
      assert.deepEqual(pool.filter((p) => p.kind === "fact_check").map((p) => p.id), [made.id]);
    });

    test("occurrenceExists: por post e citação", async () => {
      const post = await h.post();
      const other = await h.post();
      await h.seedFactCheck({ claim: "x", occurrences: [{ post, quote: "citação" }] });
      assert.equal(await h.ledger.occurrenceExists(post.id, "citação"), true);
      assert.equal(await h.ledger.occurrenceExists(post.id, "outra"), false);
      assert.equal(await h.ledger.occurrenceExists(other.id, "citação"), false);
    });

    test("attach: checagem que não existe mais é `gone`", async () => {
      assert.equal(await h.ledger.attach(999, { post: await h.post(), quote: "q", matchScore: 0.5 }, meta(5, "medio")), "gone");
    });

    test("attach: citação já no post é `exists` e não grava nada", async () => {
      const post = await h.post();
      const id = await h.seedFactCheck({ claim: "x", checkworthiness: 3, harm: "baixo", occurrences: [{ post, quote: "q" }] });
      assert.equal(await h.ledger.attach(id, { post, quote: "q", matchScore: 0.5 }, meta(9, "alto")), "exists");
      assert.equal((await h.occurrences(id)).length, 1);
      assert.deepEqual(await h.events(id), []);
      assert.equal((await h.factCheck(id))?.checkworthiness, 3);
    });

    test("attach: na triagem sobe checabilidade e dano ao máximo e recalcula a prioridade com o alcance do post", async () => {
      const id = await h.seedFactCheck({ claim: "x", checkworthiness: 5, harm: "baixo", priority: computePriority(5, "baixo", 0) });
      const post = await h.post({ views: 2_000_000 });
      assert.equal(await h.ledger.attach(id, { post, quote: "citação do post", matchScore: 0.7 }, meta(8, "alto")), "attached");
      const fc = await h.factCheck(id);
      assert.equal(fc?.status, "triage");
      assert.equal(fc?.checkworthiness, 8);
      assert.equal(fc?.harm, "alto");
      near(fc!.priority, computePriority(8, "alto", 2_000_000));
      const occ = await h.occurrences(id);
      assert.equal(occ.length, 1);
      assert.equal(occ[0]!.post_id, post.id);
      assert.equal(occ[0]!.debate_claim_id, null);
      assert.equal(occ[0]!.quote, "citação do post");
      near(occ[0]!.match_score, 0.7);
      assert.equal(occ[0]!.said_at?.toISOString(), "2026-10-01T12:00:00.000Z");
      const events = await h.events(id);
      assert.deepEqual(kinds(events), ["matched"]);
      assert.equal(events[0]!.actor, "ia");
      assert.deepEqual(events[0]!.diff, { post_id: post.id, url: post.url, quote: "citação do post", match_score: 0.7 });
    });

    test("attach: na triagem o menor valor não rebaixa, e o maior alcance entre as ocorrências manda na prioridade", async () => {
      const big = await h.post({ views: 5_000_000 });
      const id = await h.seedFactCheck({ claim: "x", checkworthiness: 8, harm: "alto", priority: computePriority(8, "alto", 5_000_000), occurrences: [{ post: big, quote: "q0" }] });
      // post menor e meta menor: nada muda
      const rev = (await h.factCheck(id))!.rev;
      assert.equal(await h.ledger.attach(id, { post: await h.post({ followers: 100 }), quote: "q1", matchScore: 0.5 }, meta(2, "baixo")), "attached");
      let fc = await h.factCheck(id);
      assert.equal(String(fc?.rev), String(rev), "sem nada a mudar, fact_checks não é regravado");
      assert.equal(fc?.checkworthiness, 8);
      assert.equal(fc?.harm, "alto");
      near(fc!.priority, computePriority(8, "alto", 5_000_000));
      // alcance maior: a prioridade sobe
      assert.equal(await h.ledger.attach(id, { post: await h.post({ views: 9_000_000 }), quote: "q2", matchScore: 0.5 }, meta(2, "baixo")), "attached");
      fc = await h.factCheck(id);
      near(fc!.priority, computePriority(8, "alto", 9_000_000));
      assert.equal((await h.occurrences(id)).length, 3);
    });

    test("attach: checking, review e published só ganham a ocorrência e o evento, fact_checks não é tocado", async () => {
      for (const status of ["checking", "review", "published"]) {
        const id = await h.seedFactCheck({ claim: status, status, checkworthiness: 3, harm: "baixo", priority: 11, assignee: "ana", reviewer: "bia" });
        const before = await h.factCheck(id);
        assert.equal(await h.ledger.attach(id, { post: await h.post({ views: 9_000_000 }), quote: "q", matchScore: 0.5 }, meta(9, "alto")), "attached", status);
        assert.deepEqual(await h.factCheck(id), before, status); // inclui o rev: um UPDATE à toa o subiria
        assert.equal((await h.occurrences(id)).length, 1, status);
        assert.deepEqual(kinds(await h.events(id)), ["matched"], status);
      }
    });

    test("attach: descartada volta à triagem sem responsável, revisor nem motivo (reopened e matched)", async () => {
      const post = await h.post({ views: 1_000 });
      const id = await h.seedFactCheck({ claim: "x", status: "discarded", checkworthiness: 4, harm: "medio", priority: 3, assignee: "ana", reviewer: "bia", discardReason: "piada" });
      assert.equal(await h.ledger.attach(id, { post, quote: "q", matchScore: 0.6 }, meta(6, "medio")), "attached");
      const fc = await h.factCheck(id);
      assert.equal(fc?.status, "triage");
      assert.equal(fc?.assignee, null);
      assert.equal(fc?.reviewer, null);
      assert.equal(fc?.discard_reason, null);
      assert.equal(fc?.checkworthiness, 6);
      near(fc!.priority, computePriority(6, "medio", 1_000));
      const events = await h.events(id);
      assert.deepEqual(kinds(events), ["reopened", "matched"]);
      assert.deepEqual(events[0]!.diff, { from: "discarded", post_id: post.id, url: post.url });
    });

    test("create: checagem em triagem com a prioridade do alcance do post, o evento `created` e a ocorrência", async () => {
      const post = await h.post({ followers: 40_000 });
      const made = await h.ledger.create(newFc(), { post, quote: "citação", matchScore: 0.3 });
      assert.equal(made.existing, false);
      const fc = await h.factCheck(made.id);
      assert.equal(fc?.claim, "a inflação passou de 10 por cento");
      assert.equal(fc?.person_id, PERSON);
      assert.equal(fc?.topic, "economia");
      assert.equal(fc?.status, "triage");
      assert.equal(fc?.checkworthiness, 7);
      assert.equal(fc?.harm, "alto");
      near(fc!.priority, computePriority(7, "alto", 40_000));
      assert.equal(fc?.ai_status, "pending");
      assert.equal(fc?.ai_verdict, null);
      assert.deepEqual(fc?.ai_sources, []);
      const events = await h.events(made.id);
      assert.deepEqual(kinds(events), ["created"]);
      assert.equal(events[0]!.actor, "coletor");
      assert.deepEqual(events[0]!.diff, { post_id: post.id, url: post.url, debate_claim_id: null });
      const occ = await h.occurrences(made.id);
      assert.equal(occ.length, 1);
      assert.equal(occ[0]!.post_id, post.id);
      assert.equal(occ[0]!.match_score, 1);
      assert.equal(await h.ledger.occurrenceExists(post.id, "citação"), true);
    });

    test("create: casada só com uma afirmação de debate, copia os campos ai_* e liga as duas ocorrências", async () => {
      const claimId = await h.seedDebateClaim(debate({ review: { verdict: "enganoso", explanation: "Faltou contexto.", sources: SOURCES, confidence: 0.6, parts: [{ fact: "6%", verdict: "falso" }] } }));
      const copy = await h.ledger.loadDebateCopy(claimId);
      assert.ok(copy);
      const post = await h.post({ views: 500 });
      const made = await h.ledger.create(newFc({ claim: "o desemprego caiu para 6 por cento", fromDebate: { copy, matchScore: 1 } }), { post, quote: "citação do post", matchScore: 1 });
      assert.equal(made.existing, false);
      const fc = await h.factCheck(made.id);
      assert.equal(fc?.ai_status, "done");
      assert.equal(fc?.ai_verdict, "enganoso");
      assert.equal(fc?.ai_explanation, "Faltou contexto.");
      assert.deepEqual(fc?.ai_sources, SOURCES);
      near(fc!.ai_confidence!, 0.6);
      assert.deepEqual(fc?.ai_parts, [{ fact: "6%", verdict: "falso" }]);
      assert.deepEqual(kinds(await h.events(made.id)), ["created", "ai_checked"]);
      const occ = await h.occurrences(made.id);
      assert.deepEqual(
        occ.map((x) => [x.post_id, x.debate_claim_id, x.quote]),
        [[null, claimId, "o desemprego caiu para seis por cento"], [post.id, null, "citação do post"]],
      );
      assert.equal(occ[0]!.match_score, 1);
      near(occ[1]!.match_score, 0.99, "o score do post vem limitado a 0,99 quando casou com o debate");
    });

    test("create: afirmação de debate já ligada a outra checagem devolve `existing` e não cria nada", async () => {
      const claimId = await h.seedDebateClaim(debate());
      const copy = (await h.ledger.loadDebateCopy(claimId))!;
      const first = await h.ledger.create(newFc({ fromDebate: { copy, matchScore: 1 } }), { post: await h.post(), quote: "primeira", matchScore: 1 });
      const second = await h.ledger.create(newFc({ fromDebate: { copy, matchScore: 0.8 } }), { post: await h.post(), quote: "segunda", matchScore: 1 });
      assert.deepEqual(second, { id: first.id, existing: true });
      assert.equal((await h.factChecks()).length, 1);
      assert.equal((await h.occurrences(first.id)).length, 2);
    });

    test("create: se a citação já está no post, falha e não deixa checagem pela metade", async () => {
      const post = await h.post();
      const id = await h.seedFactCheck({ claim: "x", occurrences: [{ post, quote: "repetida" }] });
      await assert.rejects(h.ledger.create(newFc(), { post, quote: "repetida", matchScore: 1 }));
      assert.deepEqual((await h.factChecks()).map((f) => f.id), [id]);
      assert.deepEqual(await h.events(id), []);
    });

    test("loadDebateCopy: sem revisão usa a v1; com revisão v2 ela vence; falante desconhecido vira null", async () => {
      const plain = await h.seedDebateClaim(debate({ confidence: null }));
      const reviewed = await h.seedDebateClaim(
        debate({ speaker: null, review: { verdict: "impreciso", explanation: "Revisado.", sources: [], confidence: 0.9, parts: [{ fact: "a", verdict: "verdadeiro" }, { fact: "b", verdict: "falso" }] } }),
      );
      const a = await h.ledger.loadDebateCopy(plain);
      assert.deepEqual(a, { claimId: plain, ...resolved(debate({ confidence: null })) });
      assert.equal(a?.verdict, "falso");
      assert.equal(a?.confidence, null);
      assert.deepEqual(a?.parts, []);
      const b = await h.ledger.loadDebateCopy(reviewed);
      assert.equal(b?.claimId, reviewed);
      assert.equal(b?.personId, null);
      assert.equal(b?.verdict, "impreciso");
      assert.equal(b?.explanation, "Revisado.");
      near(b!.confidence!, 0.9);
      assert.deepEqual(b?.parts, [{ fact: "a", verdict: "verdadeiro" }, { fact: "b", verdict: "falso" }]);
    });

    test("loadDebateCopy: afirmação que não está concluída, ou que não existe, é null", async () => {
      const pending = await h.seedDebateClaim(debate({ status: "pending" }));
      assert.equal(await h.ledger.loadDebateCopy(pending), null);
      assert.equal(await h.ledger.loadDebateCopy(9999), null);
    });
  });
}
