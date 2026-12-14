#!/usr/bin/env node
/**
 * press_key dispatched synthetic key events and replied "Pressed" — but a browser runs a
 * key's default action only for real input, so Enter submitted no form, Tab moved no focus
 * and Backspace deleted nothing. On a locked screen native keys are not available either.
 * The extension now runs the default action the page did not cancel. Runs the extension's
 * own page function under jsdom.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";

const SOURCE = readFileSync(new URL("../extension/background.js", import.meta.url), "utf8");
function pressFunction() {
  const at = SOURCE.indexOf('case "press_key": {');
  const begin = SOURCE.indexOf("(key, modifiers) => {", at);
  const end = SOURCE.indexOf("}, [payload.key, payload.modifiers]", begin);
  assert.ok(at > 0 && begin > at && end > begin);
  return SOURCE.slice(begin, end + 1);
}

function page(body) {
  const dom = new JSDOM(`<body>${body}</body>`, { url: "https://example.com/", runScripts: "outside-only", pretendToBeVisual: true });
  dom.window.Element.prototype.getClientRects = () => [{ width: 10, height: 10 }];
  const press = (key, modifiers) => dom.window.eval(`(${pressFunction()})(${JSON.stringify(key)}, ${JSON.stringify(modifiers || [])})`);
  return { window: dom.window, document: dom.window.document, press };
}

test("Enter in a text field submits its form", () => {
  const { document, press } = page(`<form id="f"><input id="q" value="safari"><button>Go</button></form>`);
  let submitted = 0;
  document.getElementById("f").addEventListener("submit", (e) => { e.preventDefault(); submitted++; });
  document.getElementById("q").focus();
  assert.equal(press("Enter"), "Pressed: Enter (submitted the form)");
  assert.equal(submitted, 1);
});

test("a page that cancels the key keeps it: no default action runs", () => {
  const { document, press } = page(`<form id="f"><input id="q"></form>`);
  let submitted = 0;
  document.getElementById("f").addEventListener("submit", (e) => { e.preventDefault(); submitted++; });
  document.getElementById("q").addEventListener("keydown", (e) => e.preventDefault());
  document.getElementById("q").focus();
  assert.equal(press("Enter"), "Pressed: Enter (the page handled it)");
  assert.equal(submitted, 0);
});

test("Tab and Shift+Tab move focus", () => {
  const { document, press } = page(`<input id="a"><input id="b"><button id="c">c</button>`);
  document.getElementById("a").focus();
  press("Tab");
  assert.equal(document.activeElement.id, "b");
  press("Tab", ["shift"]);
  assert.equal(document.activeElement.id, "a");
});

test("Backspace, Delete and a printable key edit a text field and fire input", () => {
  const { document, press } = page(`<input id="q" value="abc">`);
  const q = document.getElementById("q");
  let inputs = 0;
  q.addEventListener("input", () => inputs++);
  q.focus();
  q.setSelectionRange(3, 3);
  press("Backspace");
  assert.equal(q.value, "ab");
  press("x");
  assert.equal(q.value, "abx");
  q.setSelectionRange(0, 0);
  press("Delete");
  assert.equal(q.value, "bx");
  assert.equal(inputs, 3);
});

test("a modifier combination runs no default action", () => {
  const { document, press } = page(`<input id="q" value="abc">`);
  const q = document.getElementById("q");
  q.focus();
  q.setSelectionRange(3, 3);
  assert.equal(press("a", ["cmd"]), "Pressed: a");
  assert.equal(q.value, "abc");
});
