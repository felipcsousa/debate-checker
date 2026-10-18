import { test } from "node:test";
import assert from "node:assert/strict";
import { Segmenter, isSentenceEnd, splitRuns, type ClosedTurn, type Word } from "./segmenter.ts";

/** Gera palavras ("p1", "p2"...) de `startMs` com `perWordMs` cada; `endsWith` põe pontuação na última. */
function words(n: number, startMs: number, perWordMs = 400, opts: { prefix?: string; punctEvery?: number; speaker?: string } = {}): Word[] {
  const out: Word[] = [];
  for (let i = 0; i < n; i++) {
    const last = i === n - 1;
    const punct = opts.punctEvery ? (i + 1) % opts.punctEvery === 0 : last;
    out.push({
      text: `${opts.prefix ?? "p"}${i + 1}${punct ? "." : ""}`,
      start: startMs + i * perWordMs,
      end: startMs + (i + 1) * perWordMs - 50,
      speaker: opts.speaker,
    });
  }
  return out;
}
const turn = (speaker: string | null, w: Word[]): ClosedTurn => ({ speaker, words: w });

test("troca de falante fecha o segmento", () => {
  const s = new Segmenter();
  assert.equal(s.pushTurn(turn("A", words(15, 0))).length, 0);
  const out = s.pushTurn(turn("B", words(15, 6_500)));
  assert.equal(out.length, 1);
  assert.equal(out[0]!.speaker, "A");
  assert.equal(out[0]!.reason, "speaker_change");
  assert.equal(out[0]!.wordCount, 15);
  assert.equal(s.peek()?.speaker, "B");
  const rest = s.flush();
  assert.equal(rest[0]!.speaker, "B");
});

test("turnos consecutivos do mesmo falante são juntados", () => {
  const s = new Segmenter();
  s.pushTurn(turn("A", words(8, 0)));
  s.pushTurn(turn("A", words(8, 4_000)));
  const out = s.flush();
  assert.equal(out.length, 1);
  assert.equal(out[0]!.wordCount, 16);
  assert.equal(out[0]!.sentences.length, 2);
  assert.equal(out[0]!.skipped, false);
});

test("silêncio maior que 4 s entre turnos fecha o segmento", () => {
  const s = new Segmenter();
  s.pushTurn(turn("A", words(15, 0))); // termina em ~5950
  const out = s.pushTurn(turn("A", words(15, 5_950 + 4_500)));
  assert.equal(out.length, 1);
  assert.equal(out[0]!.reason, "silence");
  assert.equal(out[0]!.speaker, "A");
  // 3 s de pausa NÃO fecha
  const s2 = new Segmenter();
  s2.pushTurn(turn("A", words(15, 0)));
  assert.equal(s2.pushTurn(turn("A", words(15, 5_950 + 3_000))).length, 0);
});

test("tick() fecha por silêncio no relógio de áudio, mas não durante fala parcial", () => {
  const s = new Segmenter();
  s.pushTurn(turn("A", words(15, 0))); // último fim 5950
  assert.equal(s.tick(8_000).length, 0);
  assert.equal(s.tick(20_000, true).length, 0); // fala em andamento
  const out = s.tick(10_500);
  assert.equal(out.length, 1);
  assert.equal(out[0]!.reason, "silence");
  assert.equal(s.peek(), null);
});

test("corte em 45 s no fim da última frase completa; o resto inicia o próximo segmento", () => {
  const s = new Segmenter();
  // 130 palavras de 400 ms (~52 s), frase a cada 20 palavras (8 s) => fins em 20,40,...,120
  const w = words(130, 0, 400, { punctEvery: 20 });
  const out = s.pushTurn(turn("A", w));
  assert.equal(out.length, 1);
  const seg = out[0]!;
  assert.equal(seg.reason, "max_duration");
  assert.equal(seg.wordCount, 120); // última frase completa = palavra 120
  assert.ok(seg.text.endsWith("p120."));
  assert.equal(seg.sentences.length, 6);
  const rest = s.peek()!;
  assert.equal(rest.text.split(" ").length, 10); // as 10 palavras restantes abrem o próximo
  assert.equal(rest.speaker, "A");
  const tail = s.flush()[0]!;
  assert.equal(tail.startMs, 120 * 400);
  assert.equal(tail.skipped, true);
});

test("passou de 45 s sem pontuação: espera a próxima frase completa", () => {
  const s = new Segmenter();
  const noPunct = words(120, 0, 400).map((x, i) => ({ ...x, text: `w${i}` })); // 48 s sem ponto
  assert.equal(s.pushTurn(turn("A", noPunct)).length, 0);
  const out = s.pushTurn(turn("A", words(5, 48_000, 400)));
  assert.equal(out.length, 1);
  assert.equal(out[0]!.reason, "max_duration");
  assert.equal(out[0]!.wordCount, 125);
});

test("segmento com menos de 12 palavras vira skipped", () => {
  const s = new Segmenter();
  s.pushTurn(turn("A", words(5, 0)));
  const out = s.pushTurn(turn("B", words(20, 3_000)));
  assert.equal(out.length, 1);
  assert.equal(out[0]!.skipped, true);
  assert.equal(out[0]!.wordCount, 5);
  const last = s.flush()[0]!;
  assert.equal(last.skipped, false);
});

test("rótulos PENDING/UNKNOWN continuam o segmento aberto", () => {
  const s = new Segmenter();
  s.pushTurn(turn("A", words(15, 0)));
  assert.equal(s.pushTurn(turn("PENDING", words(2, 6_100))).length, 0);
  assert.equal(s.pushTurn(turn("UNKNOWN", words(2, 7_100))).length, 0);
  const out = s.flush();
  assert.equal(out[0]!.speaker, "A");
  assert.equal(out[0]!.wordCount, 19);
});

test("troca de falante no meio do turno (rótulo por palavra) divide o turno", () => {
  const w = [...words(10, 0, 400, { speaker: "A" }), ...words(10, 4_000, 400, { speaker: "B" })];
  const runs = splitRuns(turn("A", w), 3);
  assert.deepEqual(runs.map((r) => [r.speaker, r.words.length]), [["A", 10], ["B", 10]]);
  // 1 palavra com rótulo diferente é absorvida
  const w2 = words(10, 0, 400, { speaker: "A" });
  w2[4] = { ...w2[4]!, speaker: "B" };
  assert.deepEqual(splitRuns(turn("A", w2), 3).map((r) => [r.speaker, r.words.length]), [["A", 10]]);
});

test("isSentenceEnd ignora abreviações e iniciais", () => {
  assert.equal(isSentenceEnd("anos."), true);
  assert.equal(isSentenceEnd("verdade?"), true);
  assert.equal(isSentenceEnd("“sim.”"), true);
  assert.equal(isSentenceEnd("Sr."), false);
  assert.equal(isSentenceEnd("J."), false);
  assert.equal(isSentenceEnd("3,5"), false);
  assert.equal(isSentenceEnd("então,"), false);
});
