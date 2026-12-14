#!/usr/bin/env node
/**
 * Filling a rich editor inside a dialog (and an input that ignored the value setter) ends
 * in a native Cmd+V. On a locked screen that call refused (SCREEN_LOCKED) and fill failed.
 * It now replaces the content with the page's own editing commands instead. replace_editor's
 * Monaco Cmd+A/Cmd+V no longer sends keystrokes toward a locked screen.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";

const SOURCE = readFileSync(new URL("../safari.js", import.meta.url), "utf8");

// Lifted from the source: importing safari.js starts its daemon-side timers.
async function script() {
  const begin = SOURCE.indexOf("export function lockedEditorPasteScript(selector, value) {");
  const end = SOURCE.indexOf("\n}\n", begin);
  assert.ok(begin > 0 && end > begin, "safari.js defines lockedEditorPasteScript");
  return new Function(`${SOURCE.slice(begin + "export ".length, end + 2)}; return lockedEditorPasteScript;`)();
}

function page(body) {
  const dom = new JSDOM(`<body>${body}</body>`, { url: "https://example.com/", runScripts: "outside-only" });
  const { window } = dom;
  // jsdom has no editing commands: stand in for insertText the way a browser applies it.
  window.document.execCommand = (cmd, _ui, text) => {
    if (cmd !== "insertText") return false;
    const el = window.document.activeElement;
    if (el.isContentEditable || el.getAttribute("contenteditable") === "true") el.textContent = text;
    else el.value = text;
    el.dispatchEvent(new window.InputEvent("input", { bubbles: true, inputType: "insertText", data: text }));
    return true;
  };
  return window;
}

test("the locked fill replaces a dialog editor's text with editing commands", async () => {
  const build = await script();
  const window = page(`<div role="dialog"><div id="ed" contenteditable="true" tabindex="0">old text</div></div>`);
  const ed = window.document.getElementById("ed");
  Object.defineProperty(ed, "isContentEditable", { value: true });
  let inputs = 0;
  ed.addEventListener("input", () => inputs++);
  assert.equal(window.eval(build("#ed", "שלום it's \"quoted\"")), "ok");
  assert.equal(ed.textContent, "שלום it's \"quoted\"");
  assert.equal(inputs, 1);
});

test("an input that ignored the setter takes the text through the same commands", async () => {
  const build = await script();
  const window = page(`<input id="q" value="x">`);
  assert.equal(window.eval(build("#q", "hello")), "ok");
  assert.equal(window.document.getElementById("q").value, "hello");
  assert.equal(window.eval(build("#none", "hello")), "not-found");
});

test("both native-paste branches of fill check the lock before any Cmd+V", () => {
  for (const marker of ["result.startsWith('__FILL_VALUE_MISMATCH__')", 'result === "__NATIVE_PASTE_DIALOG__"']) {
    const at = SOURCE.indexOf(marker, SOURCE.indexOf("// Standard input/textarea path returned"));
    assert.ok(at > 0, marker);
    const branch = SOURCE.slice(at, SOURCE.indexOf("_nativeTypeViaClipboard(value)", at));
    assert.match(branch, /if \(await isScreenLocked\(\)\) \{\s*return _lockedPasteResult\(await runJS\(lockedEditorPasteScript\(selector, value\)\)/, marker);
  }
});

test("replace_editor's Monaco keystroke path is skipped on a locked screen", () => {
  assert.match(SOURCE, /mpParsed\.kind === 'monaco' && mpParsed\.hasTextarea && !\(await isScreenLocked\(\)\)/);
});
