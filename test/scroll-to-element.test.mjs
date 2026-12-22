/**
 * safari_scroll_to_element offers a `timeout`, and with the extension nothing came of it: the tool did not pass it on, the
 * search went on for ten seconds whatever the call said, and ended with "text not found within undefinedms".
 */
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";
import { startSafari } from "./fake-extension.mjs";
import { wholeSafari } from "./whole-safari.mjs";

// The extension's own command, over a page that is never at its end and shows `late` after `afterMs`. Its time is the test's.
const background = readFileSync(new URL("../extension/background.js", import.meta.url), "utf8");
const start = background.indexOf('    case "scroll_to_element": {');
const command = background.slice(start, background.indexOf("    // --- ", start));
async function extensionScrolls(payload, { afterMs = Infinity } = {}) {
  const { window } = new JSDOM('<body><p id="first">First</p></body>', { url: "https://example.com/", runScripts: "outside-only" });
  let now = 0;
  window.Date = { now: () => now };
  window.setTimeout = (run, ms) => {
    now += ms;
    if (now >= afterMs && !window.document.getElementById("late")) window.document.body.insertAdjacentHTML("beforeend", '<p id="late">Late</p>');
    queueMicrotask(run);
  };
  let at = 0;
  Object.defineProperty(window.document, "scrollingElement", { value: { get scrollTop() { return at; }, scrollBy: (_x, y) => { at += y; } } });
  window.Element.prototype.scrollIntoView = () => {};
  // Safari hands a page function its arguments as JSON does.
  const execInTab = async (func, args) => window.eval(`(${func})`)(...JSON.parse(JSON.stringify(args)));
  const said = await new Function("execInTab", "payload", "tabId", `return (async () => { switch ("scroll_to_element") {\n${command}\n} })();`)(execInTab, payload, 1);
  return { said, tookMs: now };
}

test("the extension searches as long as the call says, and says how long that was", async () => {
  assert.deepEqual(await extensionScrolls({ text: "Late", timeout: 2000 }, { afterMs: 5000 }), { said: "Timeout: text not found within 2000ms", tookMs: 2100 });
  assert.equal((await extensionScrolls({ text: "Late", timeout: 6000 }, { afterMs: 5000 })).said, 'Found and scrolled to: "Late"');
  // A server that names no time gets ten seconds, and an answer that says so.
  assert.deepEqual(await extensionScrolls({ text: "Late" }), { said: "Timeout: text not found within 10000ms", tookMs: 10200 });
  assert.equal((await extensionScrolls({ selector: "#first" })).said, "Scrolled to: P");
});

test("without the extension the time counts as well", async () => {
  let y = 0;
  const { withPageRoute, scrollToElement } = wholeSafari({ replaced: "", give: "withPageRoute, scrollToElement" });
  const run = async () => `SCROLL:${y += 500}`;
  const began = Date.now();
  assert.equal(await withPageRoute({ run, locate: async () => ({}) }, () => scrollToElement({ text: "Late", timeout: 700 })), "Timeout: text not found within 700ms");
  assert.ok(Date.now() - began >= 700);
});

let s;
before(async () => { s = await startSafari({ sites: { "https://shop.test/list": { title: "List" } } }); });
after(() => s?.close());

test("the tool and the step of safari_run_script pass the time on to the extension", async () => {
  s.safari._scroll_to_element = () => 'Found and scrolled to: "x"';
  const { receipt } = JSON.parse((await s.call("safari_new_tab", { url: "https://shop.test/list" })).text);
  await s.call("safari_scroll_to_element", { receipt, text: "x", timeout: 1234 });
  await s.call("safari_scroll_to_element", { receipt, text: "x" });
  await s.call("safari_run_script", { receipt, steps: [
    { action: "scrollToElement", args: { text: "x", timeout: 1234 } }, { action: "scrollToElement", args: { text: "x" } }] });
  await s.call("safari_run_script", { receipt, steps: [{ do: "scroll_to_element", text: "x", timeout: 1234 }, { do: "scroll_to_element", text: "x" }] });
  assert.deepEqual(s.safari.sent("scroll_to_element").map(({ payload }) => payload.timeout), [1234, 10000, 1234, 10000, 1234, 10000]);
});
