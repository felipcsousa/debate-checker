import test from "node:test";
import assert from "node:assert/strict";
import {
  STALE_BASE,
  canPublish,
  checkMerge,
  checkMergePair,
  checkReopen,
  isHttpUrl,
  parseBase,
  parseFields,
  pickSlug,
  engagementOf,
  slugifyTitle,
  splitHighlight,
  transition as transitionRaw,
  draftRev,
  savedWorkConflict,
  validationBlocker,
  VALIDATE_MIN_CONFIDENCE,
  type Actor,
  type AiDraft,
  type FlowState,
} from "./factcheck-flow";

// validate leva a identidade do rascunho que o chefe viu; os testes mandam a atual, salvo quando dizem outra.
const transition: typeof transitionRaw = (state, action, actor, input = {}) =>
  transitionRaw(state, action, actor, action === "validate" && state.ai && !("draft" in input) ? { ...input, draft: draftRev(state.ai) } : input);

const ana: Actor = { name: "Ana", role: "editor" };
const beto: Actor = { name: "Beto", role: "editor" };
const chefe: Actor = { name: "admin", role: "chefe" };

const base: FlowState = {
  status: "triage",
  assignee: null,
  reviewer: null,
  claim: "O PIB cresceu 10% em 2024.",
  topic: null,
  verdict: null,
  headline: null,
  explanation: null,
  sources: [],
};
const full = {
  verdict: "falso",
  headline: "PIB não cresceu 10%",
  explanation: "O IBGE mediu 3,4%.",
  sources: [{ title: "IBGE", url: "https://ibge.gov.br/pib" }],
};
const checking: FlowState = { ...base, status: "checking", assignee: "Ana" };
const review: FlowState = { ...base, status: "review", assignee: "Ana", ...(full as object) } as FlowState;
const published: FlowState = { ...review, status: "published", reviewer: "Beto" };

function ok(r: ReturnType<typeof transition>) {
  assert.equal(r.ok, true, r.ok ? "" : r.error);
  if (!r.ok) throw new Error("unreachable");
  return r;
}
function err(r: ReturnType<typeof transition>, status: number) {
  assert.equal(r.ok, false);
  if (r.ok) throw new Error("unreachable");
  assert.equal(r.status, status, r.error);
  return r;
}

test("assign: triagem vai para checking com o assignee", () => {
  const r = ok(transition(base, "assign", ana));
  assert.equal(r.set.status, "checking");
  assert.equal(r.set.assignee, "Ana");
  assert.equal(r.event?.kind, "assigned");
});

test("assign: quem chega depois leva 409; o chefe pode assumir de outro", () => {
  err(transition(checking, "assign", beto), 409);
  const r = ok(transition(checking, "assign", chefe));
  assert.equal(r.set.assignee, "admin");
  assert.equal(r.set.status, undefined);
});

test("discard exige motivo e vale em triagem e checking", () => {
  err(transition(base, "discard", ana), 400);
  const r = ok(transition(base, "discard", ana, { note: "Opinião, não fato." }));
  assert.equal(r.set.status, "discarded");
  assert.equal(r.set.discard_reason, "Opinião, não fato.");
  err(transition(review, "discard", ana, { note: "x" }), 409);
  err(transition(checking, "discard", beto, { note: "x" }), 403);
  ok(transition(checking, "discard", ana, { note: "x" }));
});

test("reopen: só a partir de descartada", () => {
  const r = ok(transition({ ...base, status: "discarded" }, "reopen", ana));
  assert.equal(r.set.status, "triage");
  assert.equal(r.set.discard_reason, null);
  assert.equal(r.event?.kind, "reopened");
  err(transition(base, "reopen", ana), 409);
});

test("edit: só o assignee (ou chefe), só em checking; sem mudança não grava", () => {
  err(transition(base, "edit", ana, { fields: { headline: "x" } }), 409);
  err(transition(checking, "edit", beto, { fields: { headline: "x" } }), 403);
  const r = ok(transition(checking, "edit", ana, { fields: { headline: "  Título  " } }));
  assert.equal(r.set.headline, "Título");
  assert.equal(r.event?.kind, "edited");
  assert.deepEqual(r.event?.diff, { headline: [null, "Título"] });
  const same = ok(transition(checking, "edit", ana, { fields: { topic: null } }));
  assert.equal(same.event, null);
  ok(transition(checking, "edit", chefe, { fields: { headline: "x" } }));
  err(transition(published, "edit", ana, { fields: { headline: "x" } }), 400);
});

test("submit exige veredito, título, explicação e fonte (sem_dados dispensa fonte)", () => {
  const miss = err(transition(checking, "submit", ana), 422);
  assert.match(miss.error, /veredito.*título.*explicação.*fonte/);
  err(transition(checking, "submit", ana, { fields: { ...full, sources: [] } }), 422);
  const r = ok(transition(checking, "submit", ana, { fields: full }));
  assert.equal(r.set.status, "review");
  assert.equal(r.set.reviewer, null);
  assert.equal(r.set.verdict, "falso");
  assert.equal(r.event?.kind, "submitted");
  ok(transition(checking, "submit", ana, { fields: { ...full, verdict: "sem_dados", sources: [] } }));
  err(transition(checking, "submit", beto, { fields: full }), 403);
});

test("regra das duas pessoas: quem checou não publica, o chefe pode e fica registrado", () => {
  assert.equal(canPublish(review, ana), false);
  err(transition(review, "publish", ana), 403);
  const r = ok(transition(review, "publish", beto));
  assert.equal(r.set.status, "published");
  assert.equal(r.set.reviewer, "Beto");
  assert.equal(r.needsSlug, true);
  assert.equal(r.setPublishedAt, true);
  assert.equal(r.event?.public, false);
  assert.equal((r.event?.diff as Record<string, unknown>).self_published, false);

  const solo = ok(transition({ ...review, assignee: "admin" }, "publish", chefe));
  assert.equal((solo.event?.diff as Record<string, unknown>).self_published, true);
});

test("publish só a partir de review e com campos completos", () => {
  err(transition(checking, "publish", beto), 409);
  err(transition({ ...review, headline: null }, "publish", beto), 422);
});

test("return exige nota e volta para checking", () => {
  err(transition(review, "return", beto), 400);
  const r = ok(transition(review, "return", beto, { note: "Falta a fonte do TSE." }));
  assert.equal(r.set.status, "checking");
  assert.equal(r.event?.kind, "returned");
  assert.equal(r.event?.note, "Falta a fonte do TSE.");
  err(transition(checking, "return", beto, { note: "x" }), 409);
});

test("correct: nota pública obrigatória, evento público com o diff", () => {
  err(transition(published, "correct", ana, { fields: { verdict: "impreciso" } }), 400);
  err(transition(published, "correct", ana, { note: "Erro." }), 400);
  err(transition(published, "correct", ana, { note: "Erro.", fields: { verdict: "falso" } }), 400); // nada mudou
  const r = ok(transition(published, "correct", ana, { note: "O dado era de 2023.", fields: { verdict: "impreciso" } }));
  assert.equal(r.event?.kind, "corrected");
  assert.equal(r.event?.public, true);
  assert.deepEqual(r.event?.diff, { verdict: ["falso", "impreciso"] });
  assert.equal(r.set.status, undefined);
  assert.equal(r.needsSlug, false);
  err(transition(review, "correct", ana, { note: "x", fields: { headline: "y" } }), 409);
  err(transition(published, "correct", ana, { note: "x", fields: { headline: null } }), 422);
});

test("diff ignora a ordem das chaves das fontes (jsonb)", () => {
  const src = [{ url: "https://ibge.gov.br/pib", title: "IBGE" }];
  const r = ok(transition(published, "correct", ana, { note: "Ajuste.", fields: { sources: src, headline: "Outro título" } }));
  assert.deepEqual(Object.keys(r.event?.diff as object), ["headline"]);
});

test("unassign devolve à triagem", () => {
  const r = ok(transition(checking, "unassign", ana));
  assert.equal(r.set.status, "triage");
  assert.equal(r.set.assignee, null);
  assert.equal(r.event?.kind, "unassigned");
  err(transition(checking, "unassign", beto), 403);
});

test("recheck e note valem quase sempre", () => {
  const rc = ok(transition(published, "recheck", ana));
  assert.equal(rc.set.ai_status, "pending");
  assert.equal(rc.set.ai_error, null);
  assert.equal(rc.event?.kind, "recheck");
  err(transition({ ...base, status: "discarded" }, "recheck", ana), 409);
  err(transition(base, "note", ana), 400);
  const n = ok(transition(published, "note", ana, { note: "Conferido com o TSE." }));
  assert.equal(n.event?.public, false);
  assert.equal(n.event?.kind, "note");
});

test("parseFields valida limites e URLs", () => {
  assert.equal(parseFields({ headline: "x".repeat(141) }).ok, false);
  assert.equal(parseFields({ explanation: "x".repeat(1501) }).ok, false);
  assert.equal(parseFields({ verdict: "talvez" }).ok, false);
  assert.equal(parseFields({ claim: "  " }).ok, false);
  assert.equal(parseFields({ sources: [{ title: "a", url: "javascript:alert(1)" }] }).ok, false);
  assert.equal(parseFields({ sources: [{ title: "", url: "https://a.com" }] }).ok, false);
  const good = parseFields({ sources: [{ title: " A ", url: " https://a.com/x " }], verdict: null, topic: "" });
  assert.equal(good.ok, true);
  if (good.ok) {
    assert.deepEqual(good.fields.sources, [{ title: "A", url: "https://a.com/x" }]);
    assert.equal(good.fields.topic, null);
  }
  assert.equal(isHttpUrl("ftp://a.com"), false);
  assert.equal(isHttpUrl("http://localhost"), false);
});

test("slugifyTitle e pickSlug", () => {
  assert.equal(slugifyTitle("PIB não cresceu 10%: o IBGE mediu 3,4%!"), "pib-nao-cresceu-10-o-ibge-mediu-3-4");
  assert.equal(slugifyTitle("???"), "");
  assert.ok(pickSlug(slugifyTitle("a".repeat(30) + " " + "b".repeat(40)), new Set()).length <= 58);
  assert.ok(slugifyTitle("x".repeat(100)).length <= 58);
  assert.ok(slugifyTitle("palavra ".repeat(30)).length <= 58);
  assert.equal(pickSlug("a", new Set()), "a");
  assert.equal(pickSlug("a", new Set(["a"])), "a-2");
  assert.equal(pickSlug("a", new Set(["a", "a-2"])), "a-3");
});

test("splitHighlight e engagementOf", () => {
  assert.deepEqual(splitHighlight("Eu disse que o PIB cresceu muito.", "o pib cresceu"), [
    { text: "Eu disse que ", hit: false },
    { text: "o PIB cresceu", hit: true },
    { text: " muito.", hit: false },
  ]);
  assert.deepEqual(splitHighlight("abc", "zzz"), [{ text: "abc", hit: false }]);
  assert.equal(engagementOf({ views: 1000, likes: 5 }), 1000);
  assert.equal(engagementOf({ likes: 5, shares: 2, comments: 1 }), 8);
  assert.equal(engagementOf(null), 0);
});

test("parseBase: sha1 em hex; ausente só passa quando não é exigida", () => {
  const h = "a".repeat(40);
  assert.deepEqual(parseBase(h, true), { ok: true, base: h });
  assert.deepEqual(parseBase(undefined, false), { ok: true });
  assert.deepEqual(parseBase(null, false), { ok: true });
  for (const bad of [undefined, null]) assert.equal(parseBase(bad, true).ok, false);
  for (const bad of ["", "xyz", "A".repeat(40), "a".repeat(39), 123, {}]) {
    const r = parseBase(bad, false);
    assert.deepEqual(r, { ok: false, error: "base inválida." });
  }
});

test("checkReopen: sem ocorrência não reabre (422)", () => {
  assert.equal(checkReopen(0)?.status, 422);
  assert.equal(checkReopen(1), null);
  assert.equal(checkReopen(7), null);
});

test("checkMergePair: origem e destino precisam ser diferentes (400)", () => {
  assert.equal(checkMergePair(3, 3)?.status, 400);
  assert.equal(checkMergePair(3, 4), null);
});

test("checkMerge: 404, base velha, estado da origem, dono e destino descartado", () => {
  const tri = { status: "triage", assignee: null } as const;
  const chk = { status: "checking", assignee: "Ana" } as const;
  assert.equal(checkMerge(undefined, tri, ana, true)?.status, 404);
  assert.equal(checkMerge(tri, undefined, ana, true)?.status, 404);
  // a base velha vale antes das regras de estado, como nas ações da redação
  assert.equal(checkMerge(chk, tri, beto, false), STALE_BASE);
  assert.equal(checkMerge({ status: "review", assignee: "Ana" }, tri, ana, true)?.status, 409);
  assert.equal(checkMerge({ status: "published", assignee: null }, tri, ana, true)?.status, 409);
  assert.equal(checkMerge({ status: "discarded", assignee: null }, tri, ana, true)?.status, 409);
  assert.equal(checkMerge(tri, { status: "discarded", assignee: null }, ana, true)?.status, 409);
  assert.equal(checkMerge(chk, tri, beto, true)?.status, 403);
  assert.match(checkMerge(chk, tri, beto, true)!.error, /Ana/);
  assert.equal(checkMerge(chk, tri, ana, true), null);
  assert.equal(checkMerge(chk, tri, chefe, true), null);
  assert.equal(checkMerge(tri, chk, beto, true), null); // triagem: qualquer editor; destino em checagem serve
  assert.equal(checkMerge(tri, { status: "published", assignee: null }, ana, true), null);
});

// ---------------------------------------------------------------------------
// validate: o chefe valida o rascunho da IA e publica de uma vez
// ---------------------------------------------------------------------------

const draft: AiDraft = {
  status: "done",
  verdict: "falso",
  explanation: "O IBGE mediu 3,4%.",
  sources: [{ title: "IBGE", url: "https://ibge.gov.br/pib" }],
  confidence: 0.82,
  headline: "PIB não cresceu 10%",
};
const withDraft = (s: FlowState, ai: Partial<AiDraft> = {}): FlowState => ({ ...s, ai: { ...draft, ...ai } });
const aiFields = { verdict: "falso", headline: "PIB não cresceu 10%", explanation: "O IBGE mediu 3,4%.", sources: draft.sources };

test("validate: o chefe valida da triagem; assume, preenche e publica de uma vez", () => {
  assert.equal(VALIDATE_MIN_CONFIDENCE, 0.6);
  const r = ok(transition(withDraft(base), "validate", chefe, { fields: aiFields }));
  assert.equal(r.set.status, "published");
  assert.equal(r.set.assignee, "admin");
  assert.equal(r.set.reviewer, "admin");
  assert.equal(r.set.verdict, "falso");
  assert.equal(r.needsSlug, true);
  assert.equal(r.setPublishedAt, true);
  assert.equal(r.event?.kind, "published");
  assert.deepEqual(r.event?.diff, { assignee: "admin", reviewer: "admin", self_published: true, validated: true, headline_edited: false });
  // também vale em checking, livre ou meu
  ok(transition(withDraft({ ...base, status: "checking" }), "validate", chefe, { fields: aiFields }));
  ok(transition(withDraft({ ...base, status: "checking", assignee: "admin" }), "validate", chefe, { fields: aiFields }));
});

test("validate: editor não pode (403); outros estados e outro assignee bloqueiam", () => {
  err(transition(withDraft(base), "validate", ana, { fields: aiFields }), 403);
  err(transition(withDraft({ ...base, status: "checking", assignee: "Ana" }), "validate", chefe, { fields: aiFields }), 409);
  err(transition(withDraft({ ...base, status: "review", assignee: "Ana" }), "validate", chefe, { fields: aiFields }), 409);
  err(transition(withDraft({ ...base, status: "published" }), "validate", chefe, { fields: aiFields }), 409);
  err(transition(withDraft({ ...base, status: "discarded" }), "validate", chefe, { fields: aiFields }), 409);
});

test("validate: rascunho inelegível dá 422 com o motivo (e validationBlocker devolve o mesmo)", () => {
  const cases: [Partial<AiDraft>, RegExp][] = [
    [{ confidence: 0.59 }, /abaixo de 60%/],
    [{ confidence: null }, /confiança/],
    [{ verdict: "sem_dados" }, /dados suficientes/],
    [{ verdict: null }, /veredito/],
    [{ status: "pending" }, /preparando/],
    [{ status: "error" }, /falhou/],
    [{ explanation: null }, /explicação/],
    [{ sources: [] }, /fontes/],
  ];
  for (const [ai, re] of cases) {
    const s = withDraft(base, ai);
    const e = err(transition(s, "validate", chefe, { fields: aiFields }), 422);
    assert.match(e.error, re);
    assert.equal(validationBlocker(s), e.error);
  }
  assert.equal(validationBlocker(withDraft(base, { confidence: 0.6 })), null);
  assert.match(validationBlocker(base) ?? "", /rascunho/);
  err(transition(base, "validate", chefe, { fields: aiFields }), 422);
});

test("validate: campos incompletos dão 422", () => {
  const e = err(transition(withDraft(base, { headline: null }), "validate", chefe, { fields: {} }), 422);
  assert.match(e.error, /título/);
  err(transition(withDraft(base), "validate", chefe, { fields: { headline: "" } }), 422); // título apagado no cartão
});

test("validate: publica o rascunho da IA; veredito, explicação e fontes vindos do cliente são ignorados", () => {
  const r = ok(transition(withDraft(base), "validate", chefe, {
    fields: { verdict: "verdadeiro", explanation: "Outra explicação.", sources: [{ title: "Blog", url: "https://blog.example.com/x" }], headline: "Meu título" },
  }));
  assert.equal(r.set.verdict, "falso");
  assert.equal(r.set.explanation, draft.explanation);
  assert.deepEqual(r.set.sources, draft.sources);
  assert.equal(r.set.headline, "Meu título"); // o título é a única edição aceita
  assert.equal((r.event?.diff as Record<string, unknown>).headline_edited, true);
  // sem título no pedido, vale o da IA
  const same = ok(transition(withDraft(base), "validate", chefe, { fields: {} }));
  assert.equal(same.set.headline, draft.headline);
  assert.equal((same.event?.diff as Record<string, unknown>).headline_edited, false);
});

test("validate: trabalho salvo diferente do rascunho dá 409; só o título diferente não", () => {
  const saved = { ...base, status: "checking" as const, assignee: "admin" };
  err(transition(withDraft({ ...saved, verdict: "enganoso" }), "validate", chefe, { fields: {} }), 409);
  err(transition(withDraft({ ...saved, explanation: "Meu texto." }), "validate", chefe, { fields: {} }), 409);
  err(transition(withDraft({ ...saved, sources: [{ title: "Outra", url: "https://exemplo.com/x" }] }), "validate", chefe, { fields: {} }), 409);
  ok(transition(withDraft({ ...saved, headline: "Título do checador" }), "validate", chefe, { fields: {} }));
  ok(transition(withDraft({ ...saved, verdict: "falso", explanation: draft.explanation, sources: draft.sources }), "validate", chefe, { fields: {} })); // igual ao rascunho
  // checking livre ou minha, sem trabalho salvo
  ok(transition(withDraft({ ...base, status: "checking" }), "validate", chefe, { fields: {} }));
  ok(transition(withDraft(saved), "validate", chefe, { fields: {} }));
  assert.equal(savedWorkConflict({ verdict: null, explanation: null, sources: [] }, draft), false);
  assert.equal(savedWorkConflict({ verdict: "enganoso", explanation: null, sources: [] }, draft), true);
});

test("validationBlocker: explicação grande demais e fonte inválida no rascunho", () => {
  assert.match(validationBlocker(withDraft(base, { explanation: "x".repeat(1501) })) ?? "", /1500 caracteres/);
  assert.equal(validationBlocker(withDraft(base, { explanation: "x".repeat(1500) })), null);
  const badUrl = validationBlocker(withDraft(base, { sources: [{ title: "Blog", url: "não é url" }] })) ?? "";
  assert.match(badUrl, /URL inválida/);
  assert.match(validationBlocker(withDraft(base, { sources: [{ title: "", url: "https://exemplo.com/x" }] })) ?? "", /título/);
  assert.match(validationBlocker(withDraft(base, { sources: [{ title: "t".repeat(201), url: "https://exemplo.com/x" }] })) ?? "", /título/);
  assert.match(validationBlocker(withDraft(base, { sources: [{ title: "ok", url: "https://exemplo.com/" + "a".repeat(2000) }] })) ?? "", /URL inválida/);
  assert.match(validationBlocker(withDraft(base, { sources: Array.from({ length: 21 }, (_, i) => ({ title: `f${i}`, url: "https://exemplo.com/x" })) })) ?? "", /mais de 20 fontes/);
  // o que o bloqueio barra é o que a ação recusa
  err(transition(withDraft(base, { explanation: "x".repeat(1501) }), "validate", chefe, { fields: {} }), 422);
});

test("validate: sem a identidade do rascunho visto, ou com uma velha, dá 409", () => {
  err(transitionRaw(withDraft(base), "validate", chefe, { fields: {} }), 409);
  const old = draftRev(draft);
  err(transitionRaw(withDraft(base, { explanation: "Rechecado: outro texto." }), "validate", chefe, { fields: {}, draft: old }), 409);
  ok(transitionRaw(withDraft(base), "validate", chefe, { fields: {}, draft: old }));
  // o título não entra na identidade: a IA reescrever só o título não invalida a conferência
  assert.equal(draftRev(draft), draftRev({ ...draft, headline: "Outro título" } as typeof draft));
});
