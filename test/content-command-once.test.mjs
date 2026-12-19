#!/usr/bin/env node
/**
 * One safari_click or safari_fill acts once, also on a busy page (issue #270).
 *
 * sendContentCommand (extension/background.js) races the content bridge's answer
 * against a 1.5 s timeout. On a page whose main thread is busy the message has been
 * delivered but not yet handled when the timeout fires, and the catch schedules the
 * same click or fill itself through scripting.executeScript. When the page frees up,
 * both run: the bridge's late handler and the scheduled fallback. Measured in Safari
 * 27.2 on a page with a counter button and a 3 s busy loop: one safari_click took the
 * counter from 0 to 2, and the reply said "Scheduled mcp-content-click" as if all was
 * well.
 *
 * Now each command carries an id, and whichever of the two runs first claims it in the
 * page (a cancelable event on the document, which every world shares); the other skips
 * it. The fallback's reply says the outcome is unconfirmed, in both orders.
 *
 * The harness runs the real click and fill cases from background.js against jsdom with
 * the real command-content.js listener. The page's event loop is a queue: while the
 * page is busy, the message and the fallback's injection wait in it, in the order they
 * arrived, and run when it frees up, as they do in Safari.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";

const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");
const BACKGROUND = read("../extension/background.js");
const COMMAND_CONTENT = read("../extension/command-content.js");

function fnSource(name) {
  const start = BACKGROUND.search(new RegExp(`^(?:async )?function ${name}\\(`, "m"));
  return start < 0 ? "" : BACKGROUND.slice(start, BACKGROUND.indexOf("\n}\n", start) + 2);
}

function commandCase(name, nextName) {
  const start = BACKGROUND.indexOf(`case "${name}":`);
  const end = BACKGROUND.indexOf(`case "${nextName}":`, start);
  assert.ok(start >= 0 && end > start, `${name} command case should exist`);
  return BACKGROUND.slice(start, end);
}

const TIMEOUT_MS = 40;
const tick = (ms = 0) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * busy: "message-first"  the message is queued, then the fallback's injection (the usual
 *                        order: the timeout fires while the message waits);
 *       "fallback-first" the fallback's injection runs before the queued message;
 *       false            the page answers at once.
 */
function harness({ busy = false } = {}) {
  const dom = new JSDOM(
    '<body><button id="counter">Counter</button><input id="field"></body>',
    { url: "http://127.0.0.1:8765/", pretendToBeVisual: true, runScripts: "outside-only" }
  );
  const win = dom.window;
  win.PointerEvent = win.PointerEvent || win.MouseEvent;
  win.document.elementFromPoint = () => null;
  win.Element.prototype.scrollIntoView = function () {};
  win.Element.prototype.getBoundingClientRect = () => ({
    left: 0, top: 0, right: 100, bottom: 40, width: 100, height: 40, x: 0, y: 0,
  });
  const counts = { click: 0, input: 0, change: 0 };
  win.document.getElementById("counter").addEventListener("click", () => counts.click++);
  const field = win.document.getElementById("field");
  field.addEventListener("input", () => counts.input++);
  field.addEventListener("change", () => counts.change++);

  win.browser = {
    runtime: {
      connect: () => ({ postMessage() {}, disconnect() {}, onDisconnect: { addListener() {} } }),
      onMessage: { addListener() {}, removeListener() {} },
      sendMessage: async () => ({ owned: false }),
    },
    storage: {
      local: { get: async () => ({ mcpEnabled: false }), set: async () => {} },
      onChanged: { addListener() {}, removeListener() {} },
    },
  };
  win.eval(COMMAND_CONTENT);

  // The page's event loop while it is busy: tasks wait here and run in order on idle().
  const queue = [];
  const late = [];
  const onPage = (task) => (busy ? new Promise((resolve) => queue.push(() => resolve(task()))) : Promise.resolve(task()));
  const browser = {
    tabs: {
      sendMessage: (_tabId, message) => new Promise((resolve) => {
        const deliver = () => {
          const answer = new Promise((done) => {
            if (!win.__mcpContentCommandState.listener(message, {}, done)) done(undefined);
          });
          answer.then((value) => late.push(value));
          return answer;
        };
        if (busy === "fallback-first") {
          // Queued behind the fallback's injection: hold it until that has been queued.
          setTimeout(() => onPage(deliver).then(resolve), TIMEOUT_MS * 2);
        } else {
          onPage(deliver).then(resolve);
        }
      }),
      update: async () => {},
      get: async (id) => ({ id, status: "complete", url: "http://127.0.0.1:8765/" }),
    },
    scripting: {
      // An ISOLATED injection that, as in Safari, need not share the bridge's globals.
      async executeScript({ world, func, args = [] }) {
        const view = world === "ISOLATED"
          ? new Proxy(win, { get: (real, key) => (String(key).startsWith("__mcp") ? undefined : Reflect.get(real, key)) })
          : win;
        const injected = win.eval(`(function (window) { return (${func.toString()}); })`)(view);
        const result = await onPage(() => injected(...args.filter((v) => v !== undefined)));
        return [{ frameId: 0, result }];
      },
    },
  };

  const helpers = [
    "_scriptArgs", "_withInjectionDeadline", "sendContentCommand", "execInTab", "execInTabIsolated",
    "_executeAllFrames", "execInFirstMatchingFrameMutating", "_clickFrameAction", "_isFrameMiss",
    "execInAllFrames", "_deepQueryScript",
  ].map(fnSource).join("\n").replace("timeoutMs = 1500", `timeoutMs = ${TIMEOUT_MS}`);
  assert.match(helpers, new RegExp(`timeoutMs = ${TIMEOUT_MS}`), "the bridge timeout should be shortened for the test");
  const cases = [commandCase("click", "click_open_popup"), commandCase("fill", "type_text")].join("\n");
  const deps = {
    browser,
    tabId: 1,
    targetTab: { id: 1, url: "http://127.0.0.1:8765/" },
    sessionId: "test",
    MAIN_WORLD_INJECT_MS: 3000,
    _helpersInjected: new Set(),
    waitForTabLoad: async () => {},
    _setSessionTab() {},
    sleep: (ms) => tick(ms),
    getActiveTab: async () => ({ id: 1 }),
  };
  const handle = new Function(
    ...Object.keys(deps),
    `${helpers}\nreturn async (type, payload) => { switch (type) { ${cases} } };`
  )(...Object.values(deps));

  return {
    win, counts, field, late,
    run: (type, payload) => handle(type, payload),
    /** The page frees up: everything queued runs in order, then its timers. */
    async idle() {
      await tick(TIMEOUT_MS * 3);
      busy = false;
      while (queue.length) queue.shift()();
      await tick(20);
    },
    close() {
      try { win.__mcpContentCommandState?.cleanup?.(); } catch {}
      try { win.__mcpKeepaliveState?.cleanup?.(); } catch {}
      win.close();
    },
  };
}

async function withHarness(options, fn) {
  const h = harness(options);
  try { await fn(h); } finally { h.close(); }
}

test("a page that answers in time: one click, the bridge's own reply", () => withHarness({}, async (h) => {
  const result = await h.run("click", { selector: "#counter" });
  await tick(20);
  assert.match(result, /^Clicked/);
  assert.equal(h.counts.click, 1);
}));

test("busy page, the late bridge runs first: one click, and the reply says it is unconfirmed", () => withHarness({ busy: "message-first" }, async (h) => {
  const pending = h.run("click", { selector: "#counter" });
  await h.idle();
  const result = await pending;
  await tick(20);
  assert.equal(h.counts.click, 1, "the bridge's late click and the fallback's must not both run (#270)");
  assert.match(result, /^Handled mcp-content-click late \(unconfirmed\)/);
  assert.doesNotMatch(result, /^Clicked/);
}));

test("busy page, the fallback runs first: one click, and the late bridge skips it", () => withHarness({ busy: "fallback-first" }, async (h) => {
  const pending = h.run("click", { selector: "#counter" });
  await h.idle();
  const result = await pending;
  await tick(TIMEOUT_MS * 3);
  await h.idle();
  assert.equal(h.counts.click, 1, "the fallback's click and the bridge's late one must not both run (#270)");
  assert.match(result, /^Scheduled mcp-content-click \(unconfirmed\)/);
  assert.equal(h.late.at(-1)?.result, "Already dispatched by the scheduled fallback");
}));

test("busy page, fill: the late bridge runs first, the field is filled once", () => withHarness({ busy: "message-first" }, async (h) => {
  const pending = h.run("fill", { selector: "#field", value: "hello" });
  await h.idle();
  const result = await pending;
  await tick(20);
  assert.equal(h.field.value, "hello");
  assert.deepEqual([h.counts.input, h.counts.change], [1, 1], "one fill fires one input and one change");
  assert.match(result, /^Handled mcp-content-fill late \(unconfirmed\)/);
}));

test("busy page, fill: the fallback runs first, the late bridge skips it", () => withHarness({ busy: "fallback-first" }, async (h) => {
  const pending = h.run("fill", { selector: "#field", value: "hello" });
  await h.idle();
  const result = await pending;
  await tick(TIMEOUT_MS * 3);
  await h.idle();
  assert.equal(h.field.value, "hello");
  assert.deepEqual([h.counts.input, h.counts.change], [1, 1], "one fill fires one input and one change");
  assert.match(result, /^Scheduled mcp-content-fill \(unconfirmed\)/);
}));

test("a background without command ids still reaches the bridge", () => withHarness({}, async (h) => {
  const answer = await new Promise((resolve) => {
    h.win.__mcpContentCommandState.listener({ type: "mcp-content-click", payload: { selector: "#counter" } }, {}, resolve);
  });
  assert.equal(answer.ok, true);
  assert.equal(h.counts.click, 1);
}));
