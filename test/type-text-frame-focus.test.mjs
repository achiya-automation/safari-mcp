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
import { inEveryWay } from "./hand-lab.mjs";
import { likeAMac } from "./typing-lab.mjs";

const SOURCE = readFileSync(new URL("../extension/background.js", import.meta.url), "utf8");
const CASE = SOURCE.indexOf('case "type_text": {');

const TYPE = SOURCE.slice(SOURCE.indexOf("function _typeText("), SOURCE.indexOf("\n}\n", SOURCE.indexOf("function _typeText(")) + 2);
assert.ok(CASE > 0 && TYPE.length > 1000);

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
  const out = window.eval(`(${TYPE})("abc", null)`);
  assert.equal(out, "__MCP_FOCUS_IN_FRAME__");
  assert.equal(calls.length, 0, "nothing is inserted into the top document");
});

test("nothing focused that takes text reports 0 chars, so the frames are searched", () => {
  const { window } = page(`<p>text</p>`, false);
  assert.equal(window.eval(`(${TYPE})("abc", null)`), "Typed 0 chars");
});

test("a focused input in the top document still types there", () => {
  const { window, document } = page(`<input id="q">`, true);
  document.getElementById("q").focus();
  assert.equal(window.eval(`(${TYPE})("abc", null)`), "Typed 3 chars");
  assert.equal(document.getElementById("q").value, "abc");
});

test("a search box hears every key, and a key that it keeps for itself writes nothing", () => {
  const { window, document } = page(`<input id="q">`, true);
  const field = document.getElementById("q"), heard = [];
  for (const type of ["keydown", "keyup"]) field.addEventListener(type, (e) => heard.push(`${type} ${e.key} ${e.keyCode} ${e.code}`));
  assert.equal(window.eval(`(${TYPE})("a1.", "#q")`), "Typed 3 chars");
  // "." is 46, which as a key is Delete: such a key has no number here rather than a wrong one.
  assert.deepEqual(heard, ["keydown a 65 KeyA", "keyup a 65 KeyA", "keydown 1 49 Digit1", "keyup 1 49 Digit1", "keydown . 0 ", "keyup . 0 "]);
  field.addEventListener("keydown", (e) => { if (!/\d/.test(e.key)) e.preventDefault(); });
  assert.equal(window.eval(`(${TYPE})("b2", "#q")`), 'Typed 2 chars. The field now holds "a1.2"');
  assert.equal(field.value, "a1.2");
  assert.match(window.eval(`(${TYPE})("bc", "#q")`), /^The field took nothing of the text/);
});

test("a long text goes in as one piece", () => {
  const { window, document, calls } = page(`<textarea id="q"></textarea>`, true);
  assert.equal(window.eval(`(${TYPE})(${JSON.stringify("x".repeat(5000))}, "#q")`), "Typed 5000 chars");
  assert.equal(calls.length, 1);
  assert.equal(document.getElementById("q").value.length, 5000);
});

test("the frame probe skips a parent frame whose focus is only the nested <iframe>", () => {
  const parent = page(`<iframe id="inner" src="about:blank"></iframe>`, false);
  parent.document.getElementById("inner").focus();
  assert.equal(parent.window.eval(`(${TYPE})(null, null, true)`), false);
  const leaf = page(`<input id="q">`, false);
  leaf.document.getElementById("q").focus();
  assert.equal(leaf.window.eval(`(${TYPE})(null, null, true)`), true);
});

test("the frame fallback runs for the in-frame marker and says so when no frame takes it", () => {
  const body = SOURCE.slice(CASE, SOURCE.indexOf('case "extract_links": {', CASE));
  assert.match(body, /Typed 0 chars\|Element not found\|__MCP_FOCUS_IN_FRAME__/);
  assert.match(body, /execInFirstMatchingFrameMutating\(_typeText, \[text, selector, true\], _typeText, \[text, selector\], tabId\)/, "the frame that is asked is the frame that types");
  assert.match(body, /focused field is inside a frame the extension could not reach/);
});

// A sign-in, a payment or a comment form that a page takes in. Measured in the real engine: neither focus() nor select()
// moves the focus into a frame of another site, not even when the page around it has given the focus to the frame.
const TAKEN_IN = `<input id="user" value="Dana"><input id="sum" type="number" value="12"><input id="zip" maxlength="5"><input id="pass" type="password">
  <textarea id="note">Hello</textarea><div id="box" contenteditable>Hi</div><p id="bare">text</p><select id="city"><option>Haifa</option></select>
  <input id="hidden" style="display: none" value="old"><input id="price" readonly value="100">`;

test("a field in a frame of another site, to which Safari gives no focus, takes the text all the same", async () => {
  await inEveryWay(TAKEN_IN, async (lab) => {
    likeAMac(lab.window, { anotherSite: true });
    const type = (selector, text) => lab.run("type_text", { selector, text });
    lab.hears("input, textarea", "input", "change");
    assert.equal(await type("#user", " Levi"), 'Typed 5 chars. The field now holds "Dana Levi"');
    assert.deepEqual(lab.seen, ["input #user", "change #user"], "nothing leaves a field that never had the focus, so the page hears of it at once");
    assert.equal(await type("#sum", ".5"), 'Typed 2 chars. The field now holds "12.5"', "in one go: a field for numbers holds nothing at \"12.\"");
    lab.seen.length = 0;
    assert.match(await type("#sum", "."), /^The field took nothing of the text/);
    assert.match(await type("#zip", "1234567"), /The field now holds "12345"$/);
    assert.match(await type("#zip", "8"), /^The field took nothing of the text/);
    assert.deepEqual([lab.$("#sum").value, lab.$("#zip").value, lab.seen], ["12.5", "12345", ["input #zip", "change #zip"]]);
    assert.equal(await type("#pass", "open"), "Typed 4 chars");
    assert.equal(await type("#pass", "sesame"), "Typed 6 chars. The field now holds 10 characters");
    assert.equal(await type("#note", "\nSee you"), 'Typed 8 chars. The field now holds "Hello\\nSee you"');
    assert.equal(await type("#box", ' "you"'), "Typed 6 chars");
    assert.equal(await type("#box", "!"), "Typed 1 chars");
    assert.equal(lab.$("#box").textContent, 'Hi "you"!', "as it was given, and each text behind the one before");
  }, ["a frame"]);
});

test("in such a frame nothing goes where a person could not type, or where nobody named a field", async () => {
  await inEveryWay(TAKEN_IN, async (lab) => {
    likeAMac(lab.window.top);
    likeAMac(lab.window, { anotherSite: true });
    const was = lab.window.document.body.innerHTML, values = () => lab.$$("input, textarea").map((el) => el.value).join();
    const held = values();
    for (const [selector, why] of [["#bare", "is not a field"], ["#city", "is a list"], ["#hidden", "does not show"], ["#price", "is read-only"]]) {
      assert.match(await lab.run("type_text", { selector, text: "x" }), new RegExp(`^Nothing was typed: ${selector} ${why}`));
    }
    assert.equal(await lab.run("type_text", { text: "x" }), "Typed 0 chars: nothing on the page has the caret. Name the field, by its ref or a selector");
    assert.deepEqual([lab.window.document.body.innerHTML, values()], [was, held]);
  }, ["a frame"]);
});

test("a page that keeps the focus from a field of its own is not typed into behind its back", async () => {
  await inEveryWay(TAKEN_IN, async (lab) => {
    likeAMac(lab.window, { anotherSite: true });
    assert.match(await lab.run("type_text", { selector: "#user", text: "x" }), /^Nothing was typed: #user/);
    assert.equal(lab.$("#user").value, "Dana");
  }, ["the bridge", "the bridge is gone"]);
});

test("safari_clear_field reaches a field in a frame", async () => {
  await inEveryWay(TAKEN_IN, async (lab) => {
    likeAMac(lab.window, { anotherSite: true });
    lab.hears("#user", "input", "change");
    assert.equal(await lab.run("clear_field", { selector: "#user" }), "Cleared");
    assert.deepEqual([lab.$("#user").value, lab.seen], ["", ["input #user", "change #user"]]);
    assert.equal(await lab.run("clear_field", { selector: "#nowhere" }), "Element not found: #nowhere");
  }, ["a frame"]);
});
