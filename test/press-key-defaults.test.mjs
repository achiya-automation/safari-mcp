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
import { likeAMac } from "./typing-lab.mjs";

const SOURCE = readFileSync(new URL("../extension/background.js", import.meta.url), "utf8");
const PRESS = SOURCE.slice(SOURCE.indexOf("function _pressKey("), SOURCE.indexOf("\n}\n", SOURCE.indexOf("function _pressKey(")) + 2);
assert.ok(PRESS.length > 1000);

function page(body) {
  const dom = new JSDOM(`<body>${body}</body>`, { url: "https://example.com/", runScripts: "outside-only", pretendToBeVisual: true });
  dom.window.Element.prototype.getClientRects = () => [{ width: 10, height: 10 }];
  likeAMac(dom.window);
  const press = (key, modifiers) => dom.window.eval(`(${PRESS})(${JSON.stringify(key)}, ${JSON.stringify(modifiers || [])})`);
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

test("a letter in an empty line of Draft.js goes in as a paste, which leaves its <br> to it", () => {
  const { window, document, press } = page(`<div id="box" contenteditable="true" tabindex="0"><br data-text="true"></div>`);
  window.DataTransfer = class { setData(type, text) { this[type] = text; } };
  window.ClipboardEvent = class extends window.Event { constructor(type, about) { super(type, about); this.clipboardData = about.clipboardData; } };
  const box = document.getElementById("box"), pasted = [];
  box.addEventListener("paste", (e) => { e.preventDefault(); pasted.push(e.clipboardData["text/plain"]); });
  box.focus();
  assert.equal(press("H"), "Pressed: H (typed)");
  assert.deepEqual([pasted, window.commands, box.innerHTML], [["H"], [], '<br data-text="true">']);
});

test("a modifier combination runs no default action, and Cmd+A marks the text", () => {
  const { document, press } = page(`<input id="q" value="abc">`);
  const q = document.getElementById("q");
  q.focus();
  q.setSelectionRange(3, 3);
  assert.equal(press("s", ["cmd"]), "Pressed: s");
  assert.deepEqual([q.selectionStart, q.selectionEnd], [3, 3]);
  assert.equal(press("a", ["cmd"]), "Pressed: a (marked all of the text)");
  assert.deepEqual([q.selectionStart, q.selectionEnd], [0, 3]);
  assert.equal(q.value, "abc");
});

// A security review (14.12.26) found defaults a real key would not run: Enter submitted a
// form whose page cancelled the keypress, a form that HTML would not submit implicitly, and
// clicked a div acting as a button; keys edited a read-only field and passed maxlength.
test("a page that cancels the keypress keeps Enter from submitting", () => {
  const { document, press } = page(`<form id="f"><input id="q"></form>`);
  let submitted = 0;
  document.getElementById("f").addEventListener("submit", (e) => { e.preventDefault(); submitted++; });
  document.getElementById("q").addEventListener("keypress", (e) => e.preventDefault());
  document.getElementById("q").focus();
  assert.equal(press("Enter"), "Pressed: Enter (the page handled it)");
  assert.equal(submitted, 0);
});

test("Enter follows implicit submission: one field submits, two fields without a button do not, a disabled default button does nothing", () => {
  const count = (markup) => {
    const { document, press } = page(markup);
    let submitted = 0;
    document.getElementById("f").addEventListener("submit", (e) => { e.preventDefault(); submitted++; });
    document.getElementById("q").focus();
    press("Enter");
    return submitted;
  };
  assert.equal(count(`<form id="f"><input id="q"></form>`), 1);
  assert.equal(count(`<form id="f"><input id="q"><input type="email"></form>`), 0);
  assert.equal(count(`<form id="f"><input id="q"><input type="email"><button>Go</button></form>`), 1);
  assert.equal(count(`<form id="f"><input id="q"><button disabled>Go</button><button>Other</button></form>`), 0);
});

test("Enter clicks a real button or link, never an element that only plays one", () => {
  const { document, press } = page(`<div id="d" role="button" tabindex="0">Delete all</div><button id="b">ok</button>`);
  let clicks = 0;
  document.getElementById("d").addEventListener("click", () => clicks++);
  document.getElementById("d").focus();
  assert.equal(press("Enter"), "Pressed: Enter");
  assert.equal(clicks, 0);
  let buttonClicks = 0;
  document.getElementById("b").addEventListener("click", () => buttonClicks++);
  document.getElementById("b").focus();
  assert.equal(press("Enter"), "Pressed: Enter (activated button)");
  assert.equal(buttonClicks, 1);
});

test("keys leave a read-only field alone and stop at maxlength", () => {
  const { document, press } = page(`<input id="r" value="abc" readonly><input id="m" value="ab" maxlength="3">`);
  const r = document.getElementById("r");
  r.focus();
  r.setSelectionRange(3, 3);
  press("x");
  press("Backspace");
  assert.equal(r.value, "abc");
  const m = document.getElementById("m");
  m.focus();
  m.setSelectionRange(2, 2);
  assert.equal(press("c"), "Pressed: c (typed)");
  assert.equal(press("d"), "Pressed: d (the field did not take it)");
  assert.equal(m.value, "abc");
});

test("Space works a checkbox or a button on release, and a page that cancels the release keeps it", () => {
  const { document, press } = page(`<input type="checkbox" id="c"><input type="checkbox" id="k"><button id="b">b</button>`);
  const c = document.getElementById("c");
  c.focus();
  assert.equal(press(" "), "Pressed:   (checked it)");
  assert.equal(c.checked, true);
  const k = document.getElementById("k");
  k.addEventListener("keyup", (e) => e.preventDefault());
  k.focus();
  press(" ");
  assert.equal(k.checked, false);
  let clicks = 0;
  document.getElementById("b").addEventListener("click", () => clicks++);
  document.getElementById("b").focus();
  press("Space");
  assert.equal(clicks, 1);
});

test("Tab from an element outside the list moves on from its place in the page, not from the top", () => {
  const { document, press } = page(`<input id="a"><input id="h"><input id="b">`);
  document.getElementById("h").getClientRects = () => [];
  document.getElementById("h").focus();
  press("Tab");
  assert.equal(document.activeElement.id, "b");
  document.getElementById("h").focus();
  press("Tab", ["shift"]);
  assert.equal(document.activeElement.id, "a");
});
