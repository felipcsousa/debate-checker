import { test } from "node:test";
import assert from "node:assert/strict";
import type { Candidate, Claim, ClaimReview, Debate, Segment, SpeakerMapEntry, Turn } from "@debate/shared";
import { initialFeedState, mergeFeed, mergeRows, type FeedState } from "./feed-merge";

const debate = (over: Partial<Debate> = {}): Debate => ({
  id: 1,
  slug: "d",
  title: "Debate",
  youtube_id: null,
  globo_id: null,
  player_mode: "youtube",
  watch_url: null,
  source_url: null,
  source_start_s: 0,
  offset_s: 0,
  starts_at: null,
  live_viewers: null,
  candidates: [],
  status: "live",
  live_text: "",
  live_speaker: null,
  live_audio_ms: 0,
  worker_heartbeat: null,
  v1_history: false,
  rev: 10,
  ...over,
});
const seg = (id: number, rev: number, text = `s${id}r${rev}`): Segment => ({
  id,
  speaker_label: null,
  speaker_override: null,
  speaker_ai: null,
  start_ms: id * 1000,
  end_ms: id * 1000 + 500,
  text,
  sentences: [],
  quality: null,
  analysis_status: "done",
  rev,
});
const claim = (id: number, rev: number, status: Claim["status"] = "done"): Claim => ({
  id,
  segment_id: 1,
  start_ms: id,
  quote: "q",
  claim: "c",
  duplicate_of: null,
  status,
  verdict: null,
  explanation: null,
  sources: [],
  confidence: null,
  check_ms: null,
  edited_by_editor: false,
  rev,
});
const turn = (id: number, rev: number, status: Turn["status"] = "done"): Turn => ({
  id,
  person: "P",
  segment_ids: [id],
  start_ms: id,
  end_ms: id + 1,
  question: null,
  quality: null,
  proposals: [],
  status,
  rev,
});
const review = (claim_id: number, rev?: number, explanation = "e"): ClaimReview => ({
  claim_id,
  verdict: "verdadeiro",
  explanation,
  sources: [],
  confidence: null,
  parts: [],
  changed: false,
  reason: null,
  ...(rev === undefined ? {} : { rev }),
});
const label = (l: string, person: string, rev: number): SpeakerMapEntry => ({ label: l, person, source: "ai", rev });
const cand = (id: string): Candidate => ({ id, name: id }) as unknown as Candidate;

const start = (d = debate()) => initialFeedState(d);
const resp = (over: Record<string, unknown> = {}) => ({ rev: 0, debate: null, speaker_map: [], segments: [], claims: [], ...over });

test("mergeRows: rev igual ou menor é ignorada; maior substitui; mantém a referência se nada mudou", () => {
  const prev = { 1: seg(1, 5) };
  const rows: [string, Segment[], boolean, string][] = [
    ["igual", [seg(1, 5, "novo")], false, "s1r5"],
    ["menor", [seg(1, 4, "novo")], false, "s1r5"],
    ["maior", [seg(1, 6, "novo")], true, "novo"],
  ];
  for (const [nome, lote, mudou, texto] of rows) {
    const next = mergeRows(prev, lote, (s) => s.id);
    assert.equal(next !== prev, mudou, nome);
    assert.equal(next[1].text, texto, nome);
  }
  assert.equal(prev[1].text, "s1r5"); // não muta o anterior
});

test("mergeRows: array vazio ou indefinido devolve a mesma referência", () => {
  const prev = { 1: seg(1, 5) };
  assert.equal(mergeRows(prev, undefined, (s) => s.id), prev);
  assert.equal(mergeRows(prev, [], (s) => s.id), prev);
});

test("mergeRows: chave nova entra; duplicatas no mesmo lote ficam com a de maior rev, em qualquer ordem", () => {
  const prev: Record<number, Segment> = {};
  const a = mergeRows(prev, [seg(1, 3, "a"), seg(1, 7, "b"), seg(1, 5, "c")], (s) => s.id);
  assert.equal(a[1].text, "b");
  const b = mergeRows(prev, [seg(1, 7, "b"), seg(1, 3, "a")], (s) => s.id);
  assert.equal(b[1].text, "b");
  // rev igual dentro do lote: a primeira vence (a segunda é <=)
  const c = mergeRows(prev, [seg(2, 4, "x"), seg(2, 4, "y")], (s) => s.id);
  assert.equal(c[2].text, "x");
  assert.equal(prev[1], undefined);
});

test("mergeFeed: resposta vazia ou sem nada novo devolve o mesmo estado", () => {
  const s = start();
  assert.equal(mergeFeed(s, {}), s);
  assert.equal(mergeFeed(s, resp()), s);
  assert.equal(mergeFeed(s, { turns: [], claim_reviews: [] }), s);
  const s2 = mergeFeed(s, resp({ segments: [seg(1, 5)], claims: [claim(1, 5)], turns: [turn(1, 5)], claim_reviews: [review(1, 5)], speaker_map: [label("A", "Ana", 5)] }));
  assert.notEqual(s2, s);
  // o mesmo lote de novo (janela repetida do feed): nada muda, mesma referência
  assert.equal(mergeFeed(s2, resp({ segments: [seg(1, 5)], claims: [claim(1, 5)], turns: [turn(1, 5)], claim_reviews: [review(1, 5)], speaker_map: [label("A", "Ana", 5)] })), s2);
  // com debate de mesmo rev e editorFeed já promovido também
  assert.equal(mergeFeed(s2, resp({ debate: debate({ rev: 10 }) })), s2);
});

test("mergeFeed: só as tabelas que mudaram ganham novo objeto", () => {
  const s = mergeFeed(start(), resp({ segments: [seg(1, 5)], claims: [claim(1, 5)] }));
  const n = mergeFeed(s, resp({ segments: [seg(1, 6)] }));
  assert.notEqual(n.segments, s.segments);
  assert.equal(n.claims, s.claims);
  assert.equal(n.map, s.map);
  assert.equal(n.turns, s.turns);
  assert.equal(n.reviews, s.reviews);
  assert.equal(n.debate, s.debate);
});

test("mergeFeed: debate substitui só com rev maior (público)", () => {
  const s = start(debate({ rev: 10, title: "A" }));
  const casos: [string, number, boolean][] = [
    ["menor", 9, false],
    ["igual", 10, false],
    ["maior", 11, true],
  ];
  for (const [nome, rev, troca] of casos) {
    const n = mergeFeed(s, resp({ debate: debate({ rev, title: "B" }) }));
    assert.equal(n.debate.title, troca ? "B" : "A", nome);
    assert.equal(n === s, !troca, nome);
    assert.equal(n.full, false, nome);
  }
});

test("mergeFeed: promoção a full na primeira resposta do editor, com rev menor ou igual", () => {
  for (const rev of [9, 10]) {
    const s = start(debate({ rev: 10, source_url: null }));
    const n = mergeFeed(s, resp({ debate: debate({ rev, source_url: "https://x" }) }), { editorFeed: true });
    assert.equal(n.full, true, `rev ${rev}`);
    assert.equal(n.debate.source_url, "https://x", `rev ${rev}`);
    assert.notEqual(n, s);
  }
});

test("mergeFeed: depois de full, debate com rev menor ou igual não substitui e full nunca volta atrás", () => {
  const s0 = start(debate({ rev: 10 }));
  const s = mergeFeed(s0, resp({ debate: debate({ rev: 10, title: "editor" }) }), { editorFeed: true });
  assert.equal(s.full, true);
  const igual = mergeFeed(s, resp({ debate: debate({ rev: 10, title: "outro" }) }), { editorFeed: true });
  assert.equal(igual, s);
  const menor = mergeFeed(s, resp({ debate: debate({ rev: 3, title: "outro" }) }), { editorFeed: true });
  assert.equal(menor, s);
  // resposta pública (sem editorFeed) com rev maior substitui o debate, mas não desfaz o full
  const publico = mergeFeed(s, resp({ debate: debate({ rev: 11, title: "pub" }) }));
  assert.equal(publico.debate.title, "pub");
  assert.equal(publico.full, true);
});

test("mergeFeed: editorFeed sem debate na resposta não promove", () => {
  const s = start();
  assert.equal(mergeFeed(s, resp({ debate: null }), { editorFeed: true }), s);
  const n = mergeFeed(s, resp({ segments: [seg(1, 1)] }), { editorFeed: true });
  assert.equal(n.full, false);
  assert.equal(n.debate, s.debate);
});

test("mergeFeed: resposta sem debate preserva o debate atual e atualiza o resto", () => {
  const s = start();
  const n = mergeFeed(s, resp({ debate: null, claims: [claim(2, 3)] }));
  assert.equal(n.debate, s.debate);
  assert.equal(n.claims[2].rev, 3);
  const n2 = mergeFeed(s, { claims: [claim(2, 3)] }); // `debate` ausente (mutação)
  assert.equal(n2.debate, s.debate);
});

test("mergeFeed: candidates JSON-igual mantém a referência antiga; diferente troca", () => {
  const s = start(debate({ rev: 10, candidates: [cand("a"), cand("b")] }));
  const igual = mergeFeed(s, resp({ debate: debate({ rev: 11, title: "novo", candidates: [cand("a"), cand("b")] }) }));
  assert.equal(igual.debate.title, "novo");
  assert.equal(igual.debate.candidates, s.debate.candidates);
  const diff = mergeFeed(s, resp({ debate: debate({ rev: 11, candidates: [cand("a")] }) }));
  assert.notEqual(diff.debate.candidates, s.debate.candidates);
  assert.equal(diff.debate.candidates.length, 1);
  // a promoção a full também preserva a identidade
  const full = mergeFeed(s, resp({ debate: debate({ rev: 10, candidates: [cand("a"), cand("b")] }) }), { editorFeed: true });
  assert.equal(full.debate.candidates, s.debate.candidates);
  assert.equal(full.full, true);
});

test("mergeFeed: revisão sem rev vale 0 (entra se não houver, nunca sobrescreve) e rev maior vence", () => {
  const s0 = start();
  const s1 = mergeFeed(s0, resp({ claim_reviews: [review(7, undefined, "sem rev")] }));
  assert.equal(s1.reviews[7].rev, 0);
  assert.equal(s1.reviews[7].explanation, "sem rev");
  // outra sem rev não substitui a existente (rev 0 >= 0): mesma referência
  assert.equal(mergeFeed(s1, resp({ claim_reviews: [review(7, undefined, "outra")] })), s1);
  // com rev 1 vence a sem rev
  const s2 = mergeFeed(s1, resp({ claim_reviews: [review(7, 1, "com rev")] }));
  assert.equal(s2.reviews[7].explanation, "com rev");
  // e uma sem rev depois não a derruba
  assert.equal(mergeFeed(s2, resp({ claim_reviews: [review(7, undefined, "velha")] })), s2);
  // revisões saem indexadas por claim_id
  const s3 = mergeFeed(s2, resp({ claim_reviews: [review(9, 2)] }));
  assert.deepEqual(Object.keys(s3.reviews).sort(), ["7", "9"]);
});

test("mergeFeed: turno obsolete fica no mapa e um done mais antigo que chegue depois não o desfaz", () => {
  const s0 = start();
  const s1 = mergeFeed(s0, resp({ turns: [turn(1, 5, "obsolete")] }));
  assert.equal(s1.turns[1].status, "obsolete");
  const s2 = mergeFeed(s1, resp({ turns: [turn(1, 3, "done")] }));
  assert.equal(s2, s1);
  assert.equal(s2.turns[1].status, "obsolete");
  // mesmo rev também não ressuscita
  assert.equal(mergeFeed(s1, resp({ turns: [turn(1, 5, "done")] })), s1);
});

test("mergeFeed: done -> obsolete -> done com revs crescentes termina em done", () => {
  let s = start();
  const passos: [Turn["status"], number][] = [
    ["done", 1],
    ["obsolete", 2],
    ["done", 3],
  ];
  const historico: string[] = [];
  for (const [status, rev] of passos) {
    s = mergeFeed(s, resp({ turns: [turn(1, rev, status)] }));
    historico.push(s.turns[1].status);
  }
  assert.deepEqual(historico, ["done", "obsolete", "done"]);
  assert.equal(s.turns[1].rev, 3);
});

test("mergeFeed: fora de ordem no mesmo lote (done rev 3, obsolete rev 2) fica no de maior rev", () => {
  const s = mergeFeed(start(), resp({ turns: [turn(1, 3, "done"), turn(1, 2, "obsolete")] }));
  assert.equal(s.turns[1].status, "done");
  const t = mergeFeed(start(), resp({ turns: [turn(1, 2, "obsolete"), turn(1, 3, "done")] }));
  assert.equal(t.turns[1].status, "done");
});

test("mergeFeed: mapa de falantes por rótulo e não muta o estado anterior", () => {
  const s0: FeedState = start();
  const snapshot = JSON.stringify(s0);
  const s1 = mergeFeed(s0, resp({ speaker_map: [label("A", "Ana", 1), label("B", "Bia", 1)] }));
  const s2 = mergeFeed(s1, resp({ speaker_map: [label("A", "Ana Maria", 2), label("B", "Outra", 1)] }));
  assert.equal(s2.map.A.person, "Ana Maria");
  assert.equal(s2.map.B.person, "Bia");
  assert.equal(JSON.stringify(s0), snapshot);
});
