import { test } from "node:test";
import assert from "node:assert/strict";
import { buildSpeakerMaps, resolveSpeaker, resolveSpeakerSource, type Candidate } from "@debate/shared";
import { CircuitBreaker, maxClaimsFor, sameSpeakerClaims, decideSpeaker, formatLabelHistory, isSkippedSpeaker, mapGuess, parseJevAnswer, personName, shouldReanalyzeSkipped, speakerSchema } from "./analysis.ts";
import { speakerDecision, speakerPrompt } from "./prompts.ts";
import { capState, decisionResponseSchema } from "./decision.ts";

const cands: Candidate[] = [
  { id: "lula", name: "Lula", color: "#c00", party: "PT 13" },
  { id: "bolsonaro", name: "Bolsonaro", color: "#00c", party: "PL 22" },
];

test("resolveSpeaker: override > intervalo > mapa do editor > speaker_ai > mapa da IA > null", () => {
  const ai = { map: new Map([["C", "bolsonaro"]]), editorLabels: new Set<string>() };
  const editor = { map: ai.map, editorLabels: new Set(["C"]) };
  const base = { speaker_label: "C", speaker_override: null, speaker_ai: null as string | null };
  // nada além do mapa da IA
  assert.equal(resolveSpeaker(base, ai), "bolsonaro");
  // speaker_ai vence o mapa da IA
  assert.equal(resolveSpeaker({ ...base, speaker_ai: "lula" }, ai), "lula");
  // mapa do editor vence speaker_ai
  assert.equal(resolveSpeaker({ ...base, speaker_ai: "lula" }, editor), "bolsonaro");
  // override do segmento vence tudo
  assert.equal(resolveSpeaker({ ...base, speaker_ai: "lula", speaker_override: "mediador" }, editor), "mediador");
  // sem rótulo, sem mapa: só speaker_ai ou null
  assert.equal(resolveSpeaker({ speaker_label: null, speaker_override: null, speaker_ai: "outro" }, ai), "outro");
  assert.equal(resolveSpeaker({ speaker_label: null, speaker_override: null, speaker_ai: null }, ai), null);
  assert.equal(resolveSpeaker({ speaker_label: "Z", speaker_override: null }, ai), null);
});

test("resolveSpeakerSource: informa a regra; intervalo vence o mapa do editor", () => {
  const maps = buildSpeakerMaps([
    { label: "C", person: "bolsonaro", source: "editor" },
    { label: "D", person: "lula", source: "ai" },
  ]);
  assert.deepEqual([...maps.editorLabels], ["C"]);
  assert.deepEqual(resolveSpeakerSource({ speaker_label: "C", speaker_override: "lula", speaker_ai: null }, maps), { person: "lula", source: "override" });
  assert.deepEqual(resolveSpeakerSource({ speaker_label: "C", speaker_override: null, speaker_ai: "intervalo" }, maps), { person: "intervalo", source: "break" });
  assert.deepEqual(resolveSpeakerSource({ speaker_label: "C", speaker_override: null, speaker_ai: "lula" }, maps), { person: "bolsonaro", source: "label-editor" });
  assert.deepEqual(resolveSpeakerSource({ speaker_label: "D", speaker_override: null, speaker_ai: "mediador" }, maps), { person: "mediador", source: "ai" });
  assert.deepEqual(resolveSpeakerSource({ speaker_label: "D", speaker_override: null, speaker_ai: null }, maps), { person: "lula", source: "label-ai" });
  assert.deepEqual(resolveSpeakerSource({ speaker_label: "Z", speaker_override: null, speaker_ai: null }, maps), { person: null, source: null });
});

test("speakerSchema: aceita confiança em 0-1, string e porcentagem; razão opcional", () => {
  assert.deepEqual(speakerSchema.parse({ person: "lula", confidence: 0.9, reason: " 1ª pessoa " }), { person: "lula", confidence: 0.9, reason: "1ª pessoa" });
  assert.equal(speakerSchema.parse({ person: "lula", confidence: "0.7" }).confidence, 0.7);
  assert.equal(speakerSchema.parse({ person: "lula", confidence: 85 }).confidence, 0.85);
  const noConf = speakerSchema.parse({ person: "incerto" });
  assert.equal(noConf.confidence, 0);
  assert.equal(noConf.reason, "");
  assert.throws(() => speakerSchema.parse({ confidence: 0.5 }));
});

test("decideSpeaker: candidato por id ou nome, mediador/outro; incerto e confiança < 0.6 → null", () => {
  const d = (person: string, confidence: number) => decideSpeaker(speakerSchema.parse({ person, confidence, reason: "r" }), cands);
  assert.equal(d("lula", 0.8).person, "lula");
  assert.equal(d("Lula", 0.8).person, "lula");
  assert.equal(d(" BOLSONARO ", 0.6).person, "bolsonaro");
  assert.equal(d("mediador", 0.9).person, "mediador");
  assert.equal(d("outro", 0.9).person, "outro");
  assert.equal(d("jornalista", 0.9).person, "jornalista");
  assert.equal(d(" Eleitor ", 0.9).person, "eleitor");
  assert.equal(d("lula", 0.59).person, null);
  assert.equal(d("incerto", 0.99).person, null);
  assert.equal(d("ciro", 0.99).person, null);
  assert.equal(d("lula", 0.59).reason, "r");
});

test("speakerPrompt: genérico para qualquer debate eleitoral; usa o título quando vem", () => {
  const base = { label: "C", labelHistory: "", context: [], target: "Boa noite." };
  const sem = speakerPrompt(cands, base)[0]!.content;
  assert.match(sem, /de um debate eleitoral transcrito automaticamente/);
  assert.ok(!/presidencial/.test(sem));
  const com = speakerPrompt(cands, { ...base, debateTitle: "Debate para governador de SP" })[0]!.content;
  assert.match(com, /de um debate eleitoral \(Debate para governador de SP\) transcrito/);
  const { state } = speakerDecision(cands, { ...base, debateTitle: "Debate para governador de SP" });
  assert.match(state[0]!, /^Debate eleitoral transcrito automaticamente: Debate para governador de SP\./);
  assert.ok(!/presidencial|os dois candidatos/.test(speakerPrompt(cands, base).map((m) => m.content).join("\n")));
});

test("formatLabelHistory e speakerPrompt", () => {
  assert.equal(formatLabelHistory([], cands), "");
  assert.equal(formatLabelHistory([{ person: "lula", n: 4 }, { person: "mediador", n: 1 }], cands), "Lula (4 falas), Mediador (1 fala)");
  const msgs = speakerPrompt(cands, { label: "C", labelHistory: "Lula (4 falas)", context: [{ label: "A", who: "Mediador", text: "Candidato Lula, o senhor tem dois minutos." }], target: "No meu governo..." });
  const user = msgs[1]!.content;
  assert.match(user, /id "lula": Lula \(PT 13\)/);
  assert.match(user, /\[C\] foi atribuído até agora a: Lula \(4 falas\)/);
  assert.match(user, /\[rótulo A\] Mediador: Candidato Lula/);
  assert.match(user, /No meu governo/);
});

test("shouldReanalyzeSkipped cobre o caminho novo (speaker_ai/override virando candidato)", () => {
  const map = { map: new Map([["C", "mediador"]]), editorLabels: new Set<string>() };
  // pulado como mediador pelo mapa; IA ou editor corrigem para candidato → reanalisa
  assert.equal(shouldReanalyzeSkipped(resolveSpeaker({ speaker_label: "C", speaker_override: null, speaker_ai: "lula" }, map), cands), true);
  assert.equal(shouldReanalyzeSkipped(resolveSpeaker({ speaker_label: "C", speaker_override: "bolsonaro", speaker_ai: "mediador" }, map), cands), true);
  assert.equal(shouldReanalyzeSkipped(resolveSpeaker({ speaker_label: "C", speaker_override: null, speaker_ai: null }, map), cands), false);
});

test("decideSpeaker: aceita nome completo devolvido pelo modelo", () => {
  const full: Candidate[] = [{ id: "bolsonaro", name: "Jair Bolsonaro", color: "#00c" }, { id: "lula", name: "Luiz Inácio Lula da Silva", color: "#c00" }];
  const d = (person: string) => decideSpeaker(speakerSchema.parse({ person, confidence: 0.9 }), full).person;
  assert.equal(d("Jair Bolsonaro"), "bolsonaro");
  assert.equal(d("Candidato Lula"), "lula");
  assert.equal(d("bolsonaro"), "bolsonaro");
  assert.equal(d("incerto"), null);
  assert.equal(d("mediador"), "mediador");
});

test("decisionResponseSchema valida a resposta do Jev; speakerDecision monta state e criteria", () => {
  const r = decisionResponseSchema.parse({
    answers: { speaker: { type: "choice", choice: "lula", probabilities: { lula: 0.99, bolsonaro: 0.01 }, confidence: 0.99 } },
    usage: { input_tokens: 590, cost: 2.4e-5 },
  });
  assert.equal(r.answers.speaker!.choice, "lula");
  assert.throws(() => decisionResponseSchema.parse({ answers: { speaker: { choice: "lula" } } }));
  const { state, questions } = speakerDecision(cands, { label: "C", labelHistory: "Lula (2 falas)", context: [], target: "Quando eu governei..." });
  assert.ok(state.every((x) => typeof x === "string"));
  assert.match(state[state.length - 1]!, /^Fala a classificar \(rótulo \[C\]\): Quando eu governei/);
  assert.match(state.join("\n"), /Lula \(2 falas\)/);
  assert.deepEqual(Object.keys(questions.speaker!.criteria), ["lula", "bolsonaro", "mediador", "jornalista", "eleitor", "outro", "intervalo"]);
});

test("capState limita o tamanho total sem esvaziar os itens curtos", () => {
  const out = capState(["curto", "x".repeat(30_000), "fim"], 20_000);
  assert.ok(out.join("").length <= 20_000);
  assert.equal(out[0], "curto");
  assert.equal(out[2], "fim");
  assert.deepEqual(capState(["a", "b"]), ["a", "b"]);
});

test("decideSpeaker: casamento exato/palavra inteira, sem acento, e negação → null", () => {
  const c: Candidate[] = [{ id: "lula", name: "Luiz Inácio Lula da Silva", color: "#c00" }, { id: "ciro", name: "Ciro Gomes", color: "#00c" }];
  const d = (person: string) => decideSpeaker(speakerSchema.parse({ person, confidence: 0.9 }), c).person;
  assert.equal(d("LUIZ INACIO LULA DA SILVA"), "lula");
  assert.equal(d("Ciro"), "ciro");
  assert.equal(d("Candidato Ciro Gomes"), "ciro");
  assert.equal(d("o candidato lula"), "lula");
  assert.equal(d("lulalivre"), null); // não é palavra inteira
  assert.equal(d("não é o Lula"), null);
  assert.equal(d("Não é o Lula, é o Ciro"), null);
  assert.equal(d("Lula ou Ciro"), null); // ambíguo
});

test("parseJevAnswer: choice fora das opções lança (aciona o fallback de chat)", () => {
  const ok = parseJevAnswer({ type: "choice", choice: "lula", confidence: 0.9 }, cands);
  assert.equal(ok.person, "lula");
  assert.equal(ok.via, "jev");
  assert.equal(parseJevAnswer({ type: "choice", choice: "mediador", confidence: 0.9 }, cands).person, "mediador");
  assert.throws(() => parseJevAnswer({ type: "choice", choice: "incerto", confidence: 0.9 }, cands), /fora das opções/);
  assert.throws(() => parseJevAnswer({ type: "choice", choice: "ciro", confidence: 0.9 }, cands));
  assert.throws(() => parseJevAnswer({ type: "choice", confidence: 0.9 }, cands));
});

test("mapGuess: exige 2 atribuições seguras concordantes e nenhuma discordante segura nas 5 últimas", () => {
  const h = (...x: [string | null, number][]) => x.map(([person, confidence]) => ({ person, confidence }));
  assert.equal(mapGuess(h(["lula", 0.9])), null);
  assert.equal(mapGuess(h(["lula", 0.9], ["lula", 0.8])), "lula");
  assert.equal(mapGuess(h(["lula", 0.9], ["lula", 0.7])), null);
  assert.equal(mapGuess(h(["lula", 0.9], ["lula", 0.8], ["bolsonaro", 0.76])), null);
  assert.equal(mapGuess(h(["lula", 0.9], ["lula", 0.8], ["bolsonaro", 0.6], [null, 0.2])), "lula");
  // a discordante saiu da janela das 5 últimas
  assert.equal(mapGuess(h(["bolsonaro", 0.9], ["lula", 0.9], ["lula", 0.9], ["lula", 0.9], ["lula", 0.9], ["lula", 0.9])), "lula");
});

test("CircuitBreaker: abre após 3 falhas seguidas, fecha após o cooldown, success zera", () => {
  let t = 0;
  const b = new CircuitBreaker(3, 60_000, () => t);
  assert.equal(b.failure(), false);
  b.success();
  assert.equal(b.failure(), false);
  assert.equal(b.failure(), false);
  assert.equal(b.allow(), true);
  assert.equal(b.failure(), true);
  assert.equal(b.allow(), false);
  t = 59_999;
  assert.equal(b.allow(), false);
  t = 60_000;
  assert.equal(b.allow(), true);
  assert.equal(b.failure(), true); // uma falha na tentativa reabre
  assert.equal(b.allow(), false);
});

test("intervalo: decideSpeaker/parseJevAnswer aceitam, com normalização e limiar de confiança", () => {
  const d = (person: string, confidence: number) => decideSpeaker(speakerSchema.parse({ person, confidence, reason: "r" }), cands);
  assert.equal(d("intervalo", 0.9).person, "intervalo");
  assert.equal(d(" Intervalo ", 0.8).person, "intervalo");
  assert.equal(d("INTERVALO", 0.6).person, "intervalo");
  assert.equal(d("intervalo", 0.59).person, null);
  const j = parseJevAnswer({ type: "choice", choice: "intervalo", confidence: 0.95 }, cands);
  assert.equal(j.person, "intervalo");
  assert.equal(j.via, "jev");
  assert.equal(parseJevAnswer({ type: "choice", choice: "intervalo", confidence: 0.4 }, cands).person, null);
});

test("intervalo: está nos critérios do Jev e no prompt de chat", () => {
  const { questions } = speakerDecision(cands, { label: "C", labelHistory: "", context: [], target: "Oferecimento..." });
  const crit = questions.speaker!.criteria;
  assert.match(crit["intervalo"]!, /intervalo comercial/);
  assert.match(crit["intervalo"]!, /oferecimento/);
  assert.match(crit["intervalo"]!, /baixe o app/);
  const user = speakerPrompt(cands, { label: "C", labelHistory: "", context: [], target: "Não perca" })[1]!.content;
  assert.match(user, /"intervalo":/);
  assert.match(user, /patrocínio/);
  assert.match(user, /mediador \| jornalista \| eleitor \| outro \| intervalo \| incerto/);
});

test("intervalo: mapGuess ignora (não cria nem derruba palpite do mapa de rótulos)", () => {
  const h = (...x: [string | null, number][]) => x.map(([person, confidence]) => ({ person, confidence }));
  assert.equal(mapGuess(h(["intervalo", 0.99], ["intervalo", 0.99])), null);
  assert.equal(mapGuess(h(["intervalo", 0.99], ["intervalo", 0.99], ["intervalo", 0.99])), null);
  assert.equal(mapGuess(h(["lula", 0.9], ["intervalo", 0.99], ["lula", 0.8])), "lula");
  assert.equal(mapGuess(h(["lula", 0.9], ["intervalo", 0.99])), null);
  // anúncios em sequência não empurram as falas do candidato para fora da janela
  assert.equal(mapGuess(h(["lula", 0.9], ["lula", 0.9], ...Array.from({ length: 6 }, () => ["intervalo", 0.99] as [string, number]))), "lula");
});

test("intervalo: pulado da análise como mediador/outro; nunca reanalisado; nome legível", () => {
  assert.equal(isSkippedSpeaker("intervalo"), true);
  assert.equal(isSkippedSpeaker("mediador"), true);
  assert.equal(isSkippedSpeaker("outro"), true);
  assert.equal(isSkippedSpeaker("jornalista"), true);
  assert.equal(isSkippedSpeaker("eleitor"), true);
  assert.equal(isSkippedSpeaker("lula"), false);
  assert.equal(isSkippedSpeaker(null), false);
  assert.equal(shouldReanalyzeSkipped("intervalo", cands), false);
  // speaker_ai = intervalo vence o mapa de rótulo da IA
  assert.equal(resolveSpeaker({ speaker_label: "C", speaker_override: null, speaker_ai: "intervalo" }, buildSpeakerMaps([{ label: "C", person: "lula", source: "ai" }])), "intervalo");
  assert.equal(personName("intervalo", "C", cands), "Intervalo comercial");
  assert.equal(formatLabelHistory([{ person: "intervalo", n: 2 }], cands), "Intervalo (2 falas)");
});

test("maxClaimsFor: 4 até 60 s, 6 até 120 s, 8 acima", () => {
  assert.equal(maxClaimsFor(0), 4);
  assert.equal(maxClaimsFor(60_000), 4);
  assert.equal(maxClaimsFor(60_001), 6);
  assert.equal(maxClaimsFor(120_000), 6);
  assert.equal(maxClaimsFor(120_001), 8);
});

test("sameSpeakerClaims: só afirmações do mesmo falante, últimas N", () => {
  const maps = { map: new Map([["A", "lula"], ["B", "bolsonaro"]]), editorLabels: new Set<string>() };
  const mk = (id: number, label: string, override: string | null = null) => ({ id, claim: `c${id}`, speaker_label: label, speaker_override: override, speaker_ai: null });
  const claims = [mk(1, "A"), mk(2, "B"), mk(3, "A"), mk(4, "B", "lula"), mk(5, "A")];
  assert.deepEqual(sameSpeakerClaims(claims, "lula", maps, 80).map((c) => c.id), [1, 3, 4, 5]);
  assert.deepEqual(sameSpeakerClaims(claims, "lula", maps, 2).map((c) => c.id), [4, 5]);
  assert.deepEqual(sameSpeakerClaims(claims, "bolsonaro", maps, 80).map((c) => c.id), [2]);
  assert.deepEqual(sameSpeakerClaims(claims, null, maps, 80), []);
});

test("jornalista e eleitor: nomes legíveis, histórico do rótulo e escolha do Jev aceita os dois", () => {
  assert.equal(personName("jornalista", "B", cands), "Jornalista");
  assert.equal(personName("eleitor", "B", cands), "Eleitor");
  assert.equal(formatLabelHistory([{ person: "jornalista", n: 1 }, { person: "eleitor", n: 3 }], cands), "Jornalista (1 fala), Eleitor (3 falas)");
  assert.equal(parseJevAnswer({ type: "choice", choice: "jornalista", confidence: 0.9 }, cands).person, "jornalista");
  assert.equal(parseJevAnswer({ type: "choice", choice: "eleitor", confidence: 0.9 }, cands).person, "eleitor");
  assert.throws(() => parseJevAnswer({ type: "choice", choice: "plateia", confidence: 0.9 }, cands), /fora das opções/);
  const user = speakerPrompt(cands, { label: "C", labelHistory: "", context: [], target: "Boa noite, candidato." })[1]!.content;
  assert.match(user, /- "jornalista":/);
  assert.match(user, /- "eleitor":/);
  // só quando a pessoa é apresentada assim; candidato perguntando a outro candidato é o candidato (chat e Jev)
  assert.match(user, /Só use "jornalista" ou "eleitor" quando a pessoa é apresentada ou se apresenta assim/);
  assert.match(user, /candidato que pergunta a outro candidato continua sendo o candidato/);
  const { questions } = speakerDecision(cands, { label: "C", labelHistory: "", context: [], target: "Boa noite." });
  assert.match(questions.speaker!.instructions, /Só use "jornalista" ou "eleitor" quando a pessoa é apresentada ou se apresenta assim/);
});
