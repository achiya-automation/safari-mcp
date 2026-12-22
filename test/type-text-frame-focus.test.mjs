#!/usr/bin/env node
/**
 * safari_type_text with no selector while the focused field sits inside an iframe: the top
 * document's activeElement is the <iframe>, execCommand there types nothing, and the reply
 * still said "Typed N chars", so the frame fallback (which reaches cross-origin frames
 * through scripting.executeScript) never ran. Runs the extension's own page functions under
 * jsdom.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";

const SOURCE = readFileSync(new URL("../extension/background.js", import.meta.url), "utf8");
const CASE = SOURCE.indexOf('case "type_text": {');

function mainFrameFunction() {
  const begin = SOURCE.indexOf("(text, selector) => {", CASE);
  const end = SOURCE.indexOf("}, [payload.text, payload.selector], tabId);", begin);
  assert.ok(CASE > 0 && begin > CASE && end > begin);
  return SOURCE.slice(begin, end + 1);
}
function frameMatchFunction() {
  const at = SOURCE.indexOf("execInFirstMatchingFrameMutating((selector) => {", CASE);
  const begin = SOURCE.indexOf("(selector) => {", at);
  const end = SOURCE.indexOf("}, [payload.selector], (text, selector) => {", begin);
  assert.ok(at > 0 && end > begin);
  return SOURCE.slice(begin, end + 1);
}

function page(body, execResult) {
  const dom = new JSDOM(`<body>${body}</body>`, { url: "https://example.com/", runScripts: "outside-only" });
  const calls = [];
  dom.window.document.execCommand = (...args) => {
    calls.push(args);
    if (execResult) dom.window.document.activeElement.value += args[2];
    return execResult;
  };
  return { window: dom.window, document: dom.window.document, calls };
}

test("focus inside an iframe hands the text to the frame fallback instead of claiming it typed", () => {
  const { window, document, calls } = page(`<iframe id="f" src="about:blank"></iframe>`, false);
  document.getElementById("f").focus();
  assert.equal(document.activeElement.tagName, "IFRAME");
  const out = window.eval(`(${mainFrameFunction()})("abc", null)`);
  assert.equal(out, "__MCP_FOCUS_IN_FRAME__");
  assert.equal(calls.length, 0, "nothing is inserted into the top document");
});

test("nothing focused that takes text reports 0 chars, so the frames are searched", () => {
  const { window } = page(`<p>text</p>`, false);
  assert.equal(window.eval(`(${mainFrameFunction()})("abc", null)`), "Typed 0 chars");
});

test("a focused input in the top document still types there", () => {
  const { window, document } = page(`<input id="q">`, true);
  document.getElementById("q").focus();
  assert.equal(window.eval(`(${mainFrameFunction()})("abc", null)`), "Typed 3 chars");
  assert.equal(document.getElementById("q").value, "abc");
});

test("a search box hears every key, and a key that it keeps for itself writes nothing", () => {
  const { window, document } = page(`<input id="q">`, true);
  const field = document.getElementById("q"), heard = [];
  for (const type of ["keydown", "keyup"]) field.addEventListener(type, (e) => heard.push(`${type} ${e.key} ${e.keyCode} ${e.code}`));
  assert.equal(window.eval(`(${mainFrameFunction()})("a1.", "#q")`), "Typed 3 chars");
  // "." is 46, which as a key is Delete: such a key has no number here rather than a wrong one.
  assert.deepEqual(heard, ["keydown a 65 KeyA", "keyup a 65 KeyA", "keydown 1 49 Digit1", "keyup 1 49 Digit1", "keydown . 0 ", "keyup . 0 "]);
  field.addEventListener("keydown", (e) => { if (!/\d/.test(e.key)) e.preventDefault(); });
  assert.equal(window.eval(`(${mainFrameFunction()})("b2", "#q")`), "Typed 2 chars");
  assert.equal(field.value, "a1.2");
  assert.match(window.eval(`(${mainFrameFunction()})("bc", "#q")`), /^The field took nothing of the text/);
});

test("a long text goes in as one piece", () => {
  const { window, document, calls } = page(`<textarea id="q"></textarea>`, true);
  assert.equal(window.eval(`(${mainFrameFunction()})(${JSON.stringify("x".repeat(5000))}, "#q")`), "Typed 5000 chars");
  assert.equal(calls.length, 1);
  assert.equal(document.getElementById("q").value.length, 5000);
});

test("the frame probe skips a parent frame whose focus is only the nested <iframe>", () => {
  const parent = page(`<iframe id="inner" src="about:blank"></iframe>`, false);
  parent.document.getElementById("inner").focus();
  assert.equal(parent.window.eval(`(${frameMatchFunction()})(null)`), false);
  const leaf = page(`<input id="q">`, false);
  leaf.document.getElementById("q").focus();
  assert.equal(leaf.window.eval(`(${frameMatchFunction()})(null)`), true);
});

test("the frame fallback runs for the in-frame marker and says so when no frame takes it", () => {
  const body = SOURCE.slice(CASE, SOURCE.indexOf('case "extract_links": {', CASE));
  assert.match(body, /result === "__MCP_FOCUS_IN_FRAME__" \|\| result === "Typed 0 chars"/);
  assert.match(body, /focused field is inside a frame the extension could not reach/);
});
