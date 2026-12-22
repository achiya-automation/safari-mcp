// content.js keeps an owned tab's frames running while Safari withholds them (hidden tab,
// locked screen), and leaves every other tab on the native requestAnimationFrame.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const source = readFileSync(new URL("../extension/content.js", import.meta.url), "utf8");
const block = source.slice(source.indexOf("if (!window.__mcpKeepRendering)"));

function hiddenPage() {
  const listeners = {};
  const document = {};
  Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "hidden" });
  const window = {
    requestAnimationFrame: () => 1, // a hidden page never runs the callback
    cancelAnimationFrame: () => {},
    addEventListener: (type, fn) => { (listeners[type] ||= []).push(fn); },
  };
  window.post = (data) => (listeners.message || []).forEach((fn) => fn({ source: window, data }));
  window.fire = (type, event = {}) => (listeners[type] || []).forEach((fn) => fn(event));
  vm.runInNewContext(block, { window, document, setTimeout, clearTimeout, performance, Map });
  return { window, document };
}

const tick = () => new Promise((r) => setTimeout(r, 120));

test("a tab nobody claimed keeps the native, frozen frames", async () => {
  const { window, document } = hiddenPage();
  let ran = 0;
  window.requestAnimationFrame(() => ran++);
  await tick();
  assert.equal(ran, 0);
  assert.equal(document.visibilityState, "hidden");
});

test("an owned tab runs pending and new frames and reads as visible", async () => {
  const { window, document } = hiddenPage();
  let ran = 0;
  window.requestAnimationFrame(() => ran++);
  window.post({ __mcp: "keep_rendering_v1" });
  window.requestAnimationFrame(() => ran++);
  const cancelled = window.requestAnimationFrame(() => ran++);
  window.cancelAnimationFrame(cancelled);
  await tick();
  assert.equal(ran, 2);
  assert.equal(document.visibilityState, "visible");
  assert.equal(document.hidden, false);
});

// A document Safari keeps alive after the tab navigated away or closed (a pending
// injection still holds it, 20.12.2026) must not keep painting through the fallback timer:
// chatgpt.com documents left that way ran at full CPU for over an hour, filled the
// process the live tab shared, and every later injection in that tab stalled.
test("a page the tab left stops running frames and reads as hidden again", async () => {
  const { window, document } = hiddenPage();
  let ran = 0;
  window.post({ __mcp: "keep_rendering_v1" });
  const loop = () => { ran++; if (ran < 40) window.requestAnimationFrame(loop); };
  window.requestAnimationFrame(loop);
  await tick();
  assert.ok(ran >= 1, "an owned, shown page runs its frames");
  window.fire("pagehide", { persisted: false });
  const atHide = ran;
  await tick();
  await tick();
  assert.equal(ran, atHide, "no frame runs after pagehide");
  assert.equal(document.visibilityState, "hidden");
});

test("a page restored from the back-forward cache resumes rendering", async () => {
  const { window, document } = hiddenPage();
  let ran = 0;
  window.post({ __mcp: "keep_rendering_v1" });
  window.fire("pagehide", { persisted: true });
  window.requestAnimationFrame(() => ran++);
  await tick();
  assert.equal(ran, 0);
  window.fire("pageshow", { persisted: true });
  await tick();
  assert.equal(ran, 1);
  assert.equal(document.visibilityState, "visible");
});

// command-content.js asks the background who owns the tab, and asks again for up to 4.5 s
// while the worker wakes up. The page can leave in the meantime; an answer that lands
// afterwards must not arm the document nobody shows.
test("an ownership answer that lands after the page left does not start it", async () => {
  const { window, document } = hiddenPage();
  let ran = 0;
  window.fire("pagehide", { persisted: true });
  window.post({ __mcp: "keep_rendering_v1" });
  window.requestAnimationFrame(() => ran++);
  await tick();
  assert.equal(ran, 0, "no frame runs in a page the tab left");
  assert.equal(document.visibilityState, "hidden");
  window.fire("pageshow", { persisted: true });
  await tick();
  assert.equal(ran, 1, "the answer is remembered for when the tab comes back to it");
  assert.equal(document.visibilityState, "visible");
});
