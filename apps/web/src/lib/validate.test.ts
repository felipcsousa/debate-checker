import test from "node:test";
import assert from "node:assert/strict";
import { parseGloboId, validWatchUrl } from "./validate";

test("parseGloboId: ID puro e prefixo globo:", () => {
  assert.equal(parseGloboId("11072254"), "11072254");
  assert.equal(parseGloboId("  11072254 "), "11072254");
  assert.equal(parseGloboId("globo:11072254"), "11072254");
  assert.equal(parseGloboId("12345"), "12345");
  assert.equal(parseGloboId("123456789012"), "123456789012");
  assert.equal(parseGloboId("1234"), null); // curto demais
  assert.equal(parseGloboId("1234567890123"), null); // longo demais
  assert.equal(parseGloboId("abc12345678"), null);
});

test("parseGloboId: URLs do Globoplay e do g1", () => {
  assert.equal(parseGloboId("https://globoplay.globo.com/v/11072254/"), "11072254");
  assert.equal(parseGloboId("https://globoplay.globo.com/v/11072254/?origem=g1"), "11072254");
  assert.equal(parseGloboId("https://globoplay.globo.com/v/11072254"), "11072254");
  assert.equal(parseGloboId("https://globoplay.globo.com/tv-globo/ao-vivo/6120663/"), "6120663");
  assert.equal(parseGloboId("https://globoplay.globo.com/ao-vivo/globonews/"), null);
  assert.equal(
    parseGloboId("https://g1.globo.com/politica/eleicoes/2022/video/debate-na-globo-lula-e-bolsonaro-debatem-sobre-aborto-11072155.ghtml"),
    "11072155",
  );
});

test("parseGloboId: rejeita hosts fora da Globo e URLs sem ID", () => {
  assert.equal(parseGloboId("https://evil.example.com/v/11072254/"), null);
  assert.equal(parseGloboId("https://notglobo.com/v/11072254/"), null);
  assert.equal(parseGloboId("https://globo.com.evil.com/v/11072254/"), null);
  assert.equal(parseGloboId("https://g1.globo.com/politica/noticia/algo.ghtml"), null);
  assert.equal(parseGloboId("javascript:alert(11072254)"), null);
  assert.equal(parseGloboId(""), null);
});

test("validWatchUrl: só https, sem espaços, até 500 caracteres", () => {
  assert.equal(validWatchUrl("https://g1.globo.com/ao-vivo/"), true);
  assert.equal(validWatchUrl("http://g1.globo.com/"), false);
  assert.equal(validWatchUrl("javascript:alert(1)"), false);
  assert.equal(validWatchUrl("https://g1.globo.com/a b"), false);
  assert.equal(validWatchUrl("https://g1.globo.com/" + "a".repeat(500)), false);
});
