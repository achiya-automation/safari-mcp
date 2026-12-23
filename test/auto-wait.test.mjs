#!/usr/bin/env node
/**
 * A single-page app draws a form a moment after its URL changes, so safari_click, safari_fill and
 * safari_type_text look again for a selector or a text that is not on the page yet, for up to
 * 3 seconds, instead of failing at once. A ref is not waited for: a stale one does not come back.
 * And the AppleScript fallback of type_text no longer types into whatever has focus when its
 * field is missing.
 *
 * Run:  node --test test/auto-wait.test.mjs
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
// fakeClock: a clock that moves only when the code under test sleeps.
import { loadAutoWait, fakeClock } from "./auto-wait-harness.mjs";

const indexSrc = readFileSync(new URL("../index.js", import.meta.url), "utf8");
const safariSrc = readFileSync(new URL("../safari.js", import.meta.url), "utf8");

const autoWait = loadAutoWait(indexSrc);

// Answers "not found" until the nth attempt, then the success text.
function pageThatDraws(after, done = "Clicked: BUTTON Save") {
  let calls = 0;
  const attempt = async () => (++calls >= after ? done : "Element not found: #save");
  return { attempt, calls: () => calls };
}

test("a selector that appears on the fourth look is clicked, and nothing waits once it is", async () => {
  const page = pageThatDraws(4);
  const result = await autoWait({ selector: "#save" }, page.attempt, fakeClock());
  assert.equal(result, "Clicked: BUTTON Save");
  assert.equal(page.calls(), 4);
});

test("a selector that never appears is looked for for 3 seconds and the reply says so", async () => {
  const page = pageThatDraws(Infinity);
  const clock = fakeClock();
  const result = await autoWait({ text: "Continue" }, page.attempt, clock);
  assert.match(result, /^Element not found: #save \(looked for it for 3 s: .*safari_snapshot find\)$/);
  assert.equal(clock.now(), 3000);
  assert.equal(page.calls(), 1 + 3000 / 250);
});

test("timeout:0 fails at once with the page's own message, and a long timeout is capped at 30 s", async () => {
  const once = pageThatDraws(Infinity);
  assert.equal(await autoWait({ selector: "#x", timeout: 0 }, once.attempt, fakeClock()), "Element not found: #save");
  assert.equal(once.calls(), 1);

  const clock = fakeClock();
  await autoWait({ selector: "#x", timeout: 600000 }, pageThatDraws(Infinity).attempt, clock);
  assert.equal(clock.now(), 30000);
});

test("a ref is not waited for: the reply says that its element is gone and how to look again", async () => {
  const page = pageThatDraws(Infinity);
  const clock = fakeClock();
  const result = await autoWait({ ref: "3_12" }, page.attempt, clock);
  assert.match(result, /nothing was done: the element of this ref is gone from the page, or its row shows something else now\. safari_snapshot with find/);
  assert.equal(page.calls(), 1);
  assert.equal(clock.now(), 0);
});

test("coordinates, a found element and an error that is not 'not found' are returned as they are", async () => {
  const clock = fakeClock();
  assert.equal(await autoWait({ x: 5, y: 5 }, async () => "No element at (5,5)", clock), "No element at (5,5)");
  assert.equal(await autoWait({ selector: "#a" }, async () => "Filled", clock), "Filled");
  assert.equal(await autoWait({ selector: "#a" }, async () => "Could not type", clock), "Could not type");
  assert.equal(clock.now(), 0);
});

test("click, fill and type_text go through the wait; type_text waits for its selector, never its text", () => {
  for (const tool of ["safari_click", "safari_fill", "safari_type_text"]) {
    const at = indexSrc.indexOf(`  "${tool}",`);
    const body = indexSrc.slice(at, indexSrc.indexOf("\n);\n", at));
    assert.match(body, /timeout: _AUTO_WAIT_PARAM/, `${tool} offers timeout`);
    assert.match(body, /await _autoWait\(/, `${tool} waits`);
  }
  const at = indexSrc.indexOf('  "safari_type_text",');
  const body = indexSrc.slice(at, indexSrc.indexOf("\n);\n", at));
  assert.match(body, /_autoWait\(\{ ref: args\.ref, selector: args\.selector, timeout: args\.timeout \}/);
});

function loadTypeText(runJS) {
  const begin = safariSrc.indexOf("export async function typeText(");
  const end = safariSrc.indexOf("\n}\n", begin);
  assert.ok(begin >= 0 && end > begin);
  const src = safariSrc.slice(begin, end + 2).replace("export async function", "async function");
  const native = async () => { throw new Error("native typing must not run"); };
  return new Function("runJS", "refSelector", "escJsSingleQuote", "_nativeTypeViaClipboard", `${src}\nreturn typeText;`)(
    runJS, (ref) => `[data-mcp-ref="${ref}"]`, (s) => String(s).replace(/'/g, "\\'"), native
  );
}

test("the fallback's type_text refuses a missing field instead of typing into what has focus", async () => {
  const scripts = [];
  const typeText = loadTypeText(async (js) => {
    scripts.push(js);
    return js.includes("return 'missing'") ? "missing" : "Typed 5 chars";
  });
  assert.equal(await typeText({ text: "hello", selector: "#nope" }), "Element not found: #nope");
  assert.equal(scripts.length, 1, "nothing was typed");
  assert.equal(await typeText({ text: "hello", ref: "2_7" }), 'Element not found: [data-mcp-ref="2_7"]');
});

test("the fallback's type_text still types into a field that is there", async () => {
  const scripts = [];
  const typeText = loadTypeText(async (js) => {
    scripts.push(js);
    if (js.includes("return 'missing'")) return "ok";
    if (js.includes("document.activeElement ? document.activeElement.tagName")) return "INPUT";
    return "Typed 5 chars";
  });
  assert.equal(await typeText({ text: "hello", selector: "#q" }), "Typed 5 chars");
  assert.match(scripts[0], /document\.querySelector\('#q'\)/);
});
