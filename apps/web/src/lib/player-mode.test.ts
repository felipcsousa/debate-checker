import test from "node:test";
import assert from "node:assert/strict";
import { isG1Page, pickPlayer, watchLabel } from "./player-mode";

const d = (globo_id: string | null, youtube_id: string | null, player_mode: "auto" | "globo" | "youtube" | "none") => ({
  globo_id,
  youtube_id,
  player_mode,
});

test("pickPlayer: auto vai Globo → YouTube → segunda tela", () => {
  assert.equal(pickPlayer(d("11072254", "LfaMVlDaQ24", "auto"), false), "globo");
  assert.equal(pickPlayer(d(null, "LfaMVlDaQ24", "auto"), false), "youtube");
  assert.equal(pickPlayer(d(null, null, "auto"), false), "none");
});

test("pickPlayer: falha da Globo cai para o YouTube ou a segunda tela", () => {
  assert.equal(pickPlayer(d("11072254", "LfaMVlDaQ24", "auto"), true), "youtube");
  assert.equal(pickPlayer(d("11072254", "LfaMVlDaQ24", "globo"), true), "youtube");
  assert.equal(pickPlayer(d("11072254", null, "auto"), true), "none");
});

test("pickPlayer: modos explícitos", () => {
  assert.equal(pickPlayer(d("11072254", "LfaMVlDaQ24", "youtube"), false), "youtube");
  assert.equal(pickPlayer(d("11072254", null, "youtube"), false), "none");
  assert.equal(pickPlayer(d("11072254", "LfaMVlDaQ24", "none"), false), "none");
  assert.equal(pickPlayer(d("11072254", "LfaMVlDaQ24", "globo"), false), "globo");
  assert.equal(pickPlayer(d(null, "LfaMVlDaQ24", "globo"), false), "youtube");
});

test("watchLabel: rótulo pelo domínio", () => {
  assert.equal(watchLabel("https://g1.globo.com/ao-vivo/"), "Assistir no g1");
  assert.equal(watchLabel("https://globoplay.globo.com/v/11072254/"), "Assistir no Globoplay");
  assert.equal(watchLabel("https://www.youtube.com/watch?v=LfaMVlDaQ24"), "Assistir no YouTube");
  assert.equal(watchLabel("https://youtu.be/LfaMVlDaQ24"), "Assistir no YouTube");
  assert.equal(watchLabel("https://exemplo.com/live"), "Assistir a transmissão");
  assert.equal(watchLabel("lixo"), "Assistir a transmissão");
});

test("isG1Page: só página https do g1", () => {
  assert.equal(isG1Page("https://g1.globo.com/politica/eleicoes/2026/ao-vivo/debate-globo-segundo-turno.ghtml"), true);
  assert.equal(isG1Page("http://g1.globo.com/ao-vivo/"), false);
  assert.equal(isG1Page("https://globoplay.globo.com/v/11072254/"), false);
  assert.equal(isG1Page("https://g1.globo.com.evil.com/x"), false);
  assert.equal(isG1Page(null), false);
  assert.equal(isG1Page("não é url"), false);
});
