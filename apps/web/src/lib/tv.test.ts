import { test } from "node:test";
import assert from "node:assert/strict";
import { isTvHotkey, tvFromSearch, type TvKeyEvent } from "./tv";

const ev = (over: Partial<TvKeyEvent> = {}): TvKeyEvent => ({
  key: "f",
  ctrlKey: false,
  metaKey: false,
  altKey: false,
  target: { tagName: "BODY" },
  ...over,
});

test("f e F alternam; outras teclas não", () => {
  assert.equal(isTvHotkey(ev()), true);
  assert.equal(isTvHotkey(ev({ key: "F" })), true);
  assert.equal(isTvHotkey(ev({ key: "g" })), false);
  assert.equal(isTvHotkey(ev({ key: "Escape" })), false);
});

test("ignora Ctrl/Cmd/Alt, repetição e evento já tratado", () => {
  assert.equal(isTvHotkey(ev({ ctrlKey: true })), false);
  assert.equal(isTvHotkey(ev({ metaKey: true })), false);
  assert.equal(isTvHotkey(ev({ altKey: true })), false);
  assert.equal(isTvHotkey(ev({ repeat: true })), false);
  assert.equal(isTvHotkey(ev({ defaultPrevented: true })), false);
});

test("ignora digitação em campos", () => {
  assert.equal(isTvHotkey(ev({ target: { tagName: "INPUT" } })), false);
  assert.equal(isTvHotkey(ev({ target: { tagName: "textarea" } })), false);
  assert.equal(isTvHotkey(ev({ target: { tagName: "SELECT" } })), false);
  assert.equal(isTvHotkey(ev({ target: { tagName: "DIV", isContentEditable: true } })), false);
  assert.equal(isTvHotkey(ev({ target: { tagName: "BUTTON" } })), true);
  assert.equal(isTvHotkey(ev({ target: null })), true);
});

test("?tv=1 liga o layout", () => {
  assert.equal(tvFromSearch("?tv=1"), true);
  assert.equal(tvFromSearch("?c=12&tv=1"), true);
  assert.equal(tvFromSearch("?tv=0"), false);
  assert.equal(tvFromSearch("?tv"), false);
  assert.equal(tvFromSearch(""), false);
});
