import { test } from "node:test";
import assert from "node:assert/strict";
import { orphanTurns, planTurns, sameShape, turnNeedsEval, upToDate, type TurnRow } from "./run.ts";
import type { DraftTurn } from "./turns.ts";

const draft = (start: number, end: number, ids: number[], person = "lula"): DraftTurn => ({ person, segment_ids: ids, start_ms: start, end_ms: end });
const row = (id: number, start: number, end: number, ids: number[], status = "done", person = "lula"): TurnRow => ({ id, person, start_ms: start, end_ms: end, segment_ids: ids, status });

test("turnNeedsEval: novo, mudou de formato, obsolete ou pending precisam; done igual não", () => {
  const d = draft(1000, 5000, [1, 2]);
  assert.equal(turnNeedsEval(undefined, d), true);
  assert.equal(turnNeedsEval(row(1, 1000, 5000, [1, 2]), d), false);
  assert.equal(turnNeedsEval(row(1, 1000, 6000, [1, 2]), d), true); // end_ms mudou
  assert.equal(turnNeedsEval(row(1, 1000, 5000, [1, 2, 3]), d), true); // falas mudaram
  assert.equal(turnNeedsEval(row(1, 1000, 5000, [1, 2], "done", "flavio"), d), true); // pessoa mudou
  assert.equal(turnNeedsEval(row(1, 1000, 5000, [1, 2], "obsolete"), d), true); // reaproveita a linha
  assert.equal(turnNeedsEval(row(1, 1000, 5000, [1, 2], "pending"), d), true);
});

test("turnNeedsEval: 'error' com o mesmo formato — o script tenta de novo, o laço ao vivo não", () => {
  const d = draft(1000, 5000, [1, 2]);
  const e = row(1, 1000, 5000, [1, 2], "error");
  assert.equal(turnNeedsEval(e, d, true), true);
  assert.equal(turnNeedsEval(e, d, false), false);
  assert.equal(upToDate(e, d), false);
  assert.equal(upToDate(row(1, 1000, 5000, [1, 2]), d), true);
  assert.equal(sameShape(row(1, 1000, 5000, [1, 2]), d), true);
});

test("planTurns: needs respeita force; stale são os gravados cujo start_ms sumiu e que ainda não são obsolete", () => {
  const drafts = [draft(1000, 5000, [1, 2]), draft(6000, 9000, [3])];
  const existing = [row(1, 1000, 5000, [1, 2]), row(2, 3000, 4000, [9]), row(3, 3500, 4500, [8], "obsolete")];
  const p = planTurns(drafts, existing);
  assert.deepEqual(p.needs.map((d) => d.start_ms), [6000]);
  assert.deepEqual(p.stale.map((e) => e.id), [2]); // o 3 já é obsolete: não conta de novo
  assert.deepEqual(planTurns(drafts, existing, { force: true }).needs.length, 2);
});

test("orphanTurns: só os que começam até o fim do último turno fechado viram obsolete; sem turno fechado, nenhum; final, todos", () => {
  const stale = [row(1, 1000, 2000, [1]), row(2, 8000, 9000, [2]), row(3, 20_000, 21_000, [3])];
  const lastClosed = draft(5000, 10_000, [5]);
  assert.deepEqual(orphanTurns(stale, lastClosed).map((e) => e.id), [1, 2]);
  assert.deepEqual(orphanTurns(stale, null), []);
  assert.deepEqual(orphanTurns(stale, null, true).map((e) => e.id), [1, 2, 3]);
});

test("planTurns + orphanTurns: turno que sumiu do agrupamento vira obsolete e o novo com o mesmo start_ms reaproveita a linha", () => {
  // o turno de 1000 foi regrupado: agora começa em 900 (novo), e o de 1000 sumiu
  const drafts = [draft(900, 5000, [1, 2]), draft(6000, 9000, [3]), draft(10_000, 12_000, [4])];
  const existing = [row(1, 1000, 5000, [2]), row(2, 6000, 9000, [3])];
  const p = planTurns(drafts, existing, { retryErrors: false });
  assert.deepEqual(p.stale.map((e) => e.id), [1]);
  assert.deepEqual(orphanTurns(p.stale, drafts[1]!).map((e) => e.id), [1]);
  assert.deepEqual(p.needs.map((d) => d.start_ms), [900, 10_000]);
  // se um turno novo cair no start_ms de uma linha obsolete, planTurns pede avaliação (a gravação é upsert por start_ms)
  assert.deepEqual(planTurns([draft(1000, 5000, [2])], [row(1, 1000, 5000, [2], "obsolete")]).needs.length, 1);
});
