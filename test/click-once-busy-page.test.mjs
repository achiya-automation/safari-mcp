#!/usr/bin/env node
/**
 * One safari_click or safari_fill acts once on a busy page too (issue #270).
 *
 * sendContentCommand waits 1.5 s for the content bridge and then has the page do the same
 * action through an injected fallback. A page whose main thread is busy has the message
 * waiting in line all along: when it frees up, the bridge's handler and the fallback both
 * run. The report measured it in Safari 27: one safari_click took a counter from 0 to 2.
 *
 * These tests run the real sendContentCommand and the real bridge against one page. While
 * the page is busy, whatever the extension sends it waits in line and runs in order later.
 *
 * And a page can be gone when the fallback comes: its own script led the tab on in the middle
 * of the click, or a moment before it. The next page has a "Continue" too, and it was pressed
 * there as well. A page tells now whether it was the one that heard of the order.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";

const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");
const BACKGROUND = read("../extension/background.js");
const HAND = read("../extension/hand.js");
const COMMAND_CONTENT = HAND + read("../extension/command-content.js");
const WAIT_MS = 20; // stands in for the 1.5 s

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const sent = (value) => JSON.parse(JSON.stringify(value)); // Safari copies what crosses over

/** One page with the real bridge in it. What happens on it is written into `seen`, each word behind `name`. */
function openPage(seen, name = "") {
  const { window } = new JSDOM(
    `<button id="buy">Buy</button><button id="off" aria-disabled="true">Off</button><a id="link" href="/next">Next</a><input id="name">`,
    { url: "http://localhost/start", runScripts: "outside-only", pretendToBeVisual: true }
  );
  window.PointerEvent ||= window.MouseEvent;
  window.document.elementFromPoint = () => null;
  window.Element.prototype.scrollIntoView = () => {};
  window.Element.prototype.getBoundingClientRect = () => ({ left: 0, top: 0, right: 90, bottom: 30, width: 90, height: 30 });
  for (const [id, type] of [["buy", "click"], ["off", "click"], ["link", "click"], ["name", "input"], ["name", "change"]]) {
    window.document.getElementById(id).addEventListener(type, () => seen.push(`${name}${id} ${type}`));
  }
  const events = { addListener() {}, removeListener() {} };
  window.browser = {
    runtime: { connect: () => ({ postMessage() {}, disconnect() {}, onDisconnect: events }), onMessage: events, sendMessage: async () => ({ owned: false }) },
    storage: { local: { get: async () => ({ mcpEnabled: false }), set: async () => {} }, onChanged: events },
  };
  // The page writes itself anew (document.open): it loses its listeners, and gets the content script once more.
  const listening = [], listen = window.document.addEventListener.bind(window.document);
  window.document.addEventListener = (...what) => { listening.push(what); listen(...what); };
  window.writesItself = () => {
    for (const [type, listener] of listening.splice(0)) window.document.removeEventListener(type, listener);
    window.eval(COMMAND_CONTENT);
  };
  window.eval(COMMAND_CONTENT);
  return window;
}

/**
 * first: who reaches the page first once it frees up, the bridge's "message" or the "fallback".
 * reply: "arrives", or how Safari loses it: "empty" (it resolves with nothing) or "never".
 * asked: what Safari makes of the question whether a bridge listens: "arrives", or "lost".
 * deaf: the page is open since before the extension was renewed. All of it is there, and its listener hears nothing.
 * leaves: the page takes the order and makes way for the next one before it can answer.
 * writes: the order makes the page write itself anew, with the same button in it.
 */
function busyPage({ first = "message", reply = "arrives", asked = "arrives", busy = true, deaf = false, leaves = false, writes = false } = {}) {
  const seen = [];
  const window = openPage(seen);
  const pages = [window];

  const line = []; // what waits for the page's main thread
  const enter = (from, task) => new Promise((resolve) => {
    const run = () => resolve(task());
    if (busy) line.push({ from, run }); else run();
  });
  let injections = 0;
  const browser = {
    tabs: {
      sendMessage: (_tab, message) => (deaf ? Promise.resolve(undefined) : enter("message", () => new Promise((resolve) => {
        const way = message.type === "mcp-content-ping" ? asked : reply;
        pages.at(-1).__mcpContentCommandState.listener(sent(message), {}, (answer) => {
          if (way === "arrives") resolve(sent(answer));
          if (way === "empty" || way === "lost") resolve(undefined);
        });
        if (leaves && pages.length === 1) pages.push(openPage(seen, "next page: "));
        if (writes && message.type !== "mcp-content-ping") window.writesItself();
      }))),
    },
    scripting: {
      executeScript: ({ func, args }) => {
        injections++;
        return enter("fallback", () => [{ result: sent(pages.at(-1).eval(`(${func})`)(...args)) }]);
      },
    },
  };
  const cut = (opening) => {
    const start = BACKGROUND.indexOf(opening);
    return BACKGROUND.slice(start, BACKGROUND.indexOf("\n}\n", start) + 2);
  };
  const send = new Function("browser", "sleep", "crypto", "_PAGE_ANSWER_MS", "_PAGE_SILENT", "_PAGE_GONE", [
    HAND, cut("function _scriptArgs("), cut("function _withInjectionDeadline("), cut("async function execInTabIsolated("),
    cut("async function _contentBridgeListening("), "return " + cut("async function sendContentCommand("),
  ].join("\n"))(browser, sleep, globalThis.crypto, 10000, "the page is not answering", "its page has gone");

  return {
    window, seen,
    injections: () => injections,
    async run(type, payload) {
      const result = send(1, type, payload, WAIT_MS);
      result.catch(() => {}); // it is waited for below
      if (busy) {
        await sleep(WAIT_MS * 3); // the wait ends and the fallback joins the line
        assert.equal(line.length, 2, "both the message and the fallback wait for the page");
        busy = false;
        line.sort((a, b) => (a.from === first ? -1 : 0) - (b.from === first ? -1 : 0));
        for (const { run } of line.splice(0)) {
          run();
          await sleep(1); // what follows from its answer
          this.between?.();
        }
      }
      const answer = await result;
      await sleep(10); // the fallback acts on a timer
      return answer;
    },
    close() {
      for (const page of pages) {
        page.__mcpContentCommandState.cleanup();
        page.__mcpKeepaliveState.cleanup();
        page.close();
      }
    },
  };
}

async function withPage(options, fn) {
  const page = busyPage(options);
  try { await fn(page); } finally { page.close(); }
}

const click = (selector) => ["mcp-content-click", { selector }];
const fill = ["mcp-content-fill", { selector: "#name", value: "Dana" }];

test("a page that answers in time is not sent a fallback, and two clicks are two", () => withPage({ busy: false }, async (page) => {
  assert.deepEqual(await page.run(...click("#buy")), { ok: true, result: 'Clicked: BUTTON "Buy"' });
  await page.run(...click("#buy"));
  assert.deepEqual(page.seen, ["buy click", "buy click"]);
  assert.equal(page.injections(), 0);
}));

test("busy page: one click, and the reply is the bridge's own", () => withPage({}, async (page) => {
  const reply = await page.run(...click("#buy"));
  assert.deepEqual(page.seen, ["buy click"]);
  assert.deepEqual(reply, { ok: true, result: 'Clicked: BUTTON "Buy"' });
}));

test("busy page: one fill, and the reply is the bridge's own", () => withPage({}, async (page) => {
  const reply = await page.run(...fill);
  assert.deepEqual(page.seen, ["name input", "name change"]);
  assert.equal(page.window.document.getElementById("name").value, "Dana");
  assert.deepEqual(reply, { ok: true, result: "Filled INPUT: 4 chars" });
}));

test("busy page: a link clicked late still tells the background where it leads, and what was clicked", () => withPage({}, async (page) => {
  const reply = await page.run(...click("#link"));
  assert.deepEqual(page.seen, ["link click"]);
  assert.equal(reply.result, `__MCP_NAVIGATE__:http://localhost/next\nA "${page.window.document.getElementById("link").textContent}"`);
}));

test("busy page: a disabled button is refused, not clicked by the fallback", () => withPage({}, async (page) => {
  const reply = await page.run(...click("#off"));
  assert.deepEqual(page.seen, []);
  assert.match(reply.result, /DISABLED/);
}));

for (const [type, payload, events, words] of [
  [...click("#buy"), ["buy click"], 'Clicked: BUTTON "Buy"'], [...fill, ["name input", "name change"], "Filled INPUT: 4 chars"],
]) {
  test(`${type}: a fallback that comes before the order leaves it to the bridge`, () => withPage({ first: "fallback" }, async (page) => {
    assert.deepEqual(await page.run(type, payload), { ok: true, result: words });
    assert.deepEqual(page.seen, events);
  }));

  test(`${type}: the bridge leaves alone what the fallback already did`, () => withPage({ first: "fallback", asked: "lost" }, async (page) => {
    const reply = await page.run(type, payload);
    assert.deepEqual(page.seen, events);
    assert.equal(reply.ok, true);
    assert.match(reply.result, new RegExp(`^Scheduled ${type} \\(unconfirmed\\)`));
  }));

  for (const reply of ["empty", "never"]) {
    test(`${type}: the page made way for the next one: that one is left alone, and nobody says that nothing happened (${reply})`, () => withPage({ reply, leaves: true, busy: false }, async (page) => {
      await assert.rejects(page.run(type, payload), { message: "its page has gone" });
      assert.deepEqual(page.seen, events);
    }));
  }

  test(`${type}: a page that writes itself anew with it is not given it again`, () => withPage({ reply: "never", writes: true, busy: false }, async (page) => {
    const reply = await page.run(type, payload);
    assert.deepEqual(page.seen, events);
    assert.match(reply.result, new RegExp(`^Scheduled ${type} \\(unconfirmed\\)`));
  }));

  test(`${type}: a page that is open since before the extension was renewed is still worked on`, () => withPage({ deaf: true, busy: false }, async (page) => {
    const reply = await page.run(type, payload);
    assert.deepEqual(page.seen, events);
    assert.match(reply.result, new RegExp(`^Scheduled ${type} \\(unconfirmed\\)`));
  }));

  for (const lost of ["empty", "never"]) {
    test(`${type}: the bridge acted and its reply is lost (${lost}): not done again, and reported as unconfirmed`, () => withPage({ reply: lost }, async (page) => {
      const reply = await page.run(type, payload);
      assert.deepEqual(page.seen, events);
      assert.equal(reply.ok, true);
      assert.match(reply.result, new RegExp(`^Scheduled ${type} \\(unconfirmed\\)`));
    }));
  }
}

// The caller looks in frames and closed shadow roots only when it hears "Element not found".
for (const first of ["message", "fallback"]) {
  test(`busy page: a target neither finds is a miss, not a click (${first} first)`, () => withPage({ first, asked: "lost", reply: "empty" }, async (page) => {
    assert.deepEqual(await page.run(...click("#elsewhere")), { ok: false, result: "Element not found" });
    assert.deepEqual(page.seen, []);
  }));
}

test("the fallback's miss sends the caller to the frames, so a late bridge must not act on its own find", () => withPage({ first: "fallback", asked: "lost" }, async (page) => {
  const late = page.window.document.createElement("button");
  late.id = "late";
  late.addEventListener("click", () => page.seen.push("late click"));
  // It comes into the page between the two.
  page.between = () => page.window.document.body.append(late);
  assert.deepEqual(await page.run(...click("#late")), { ok: false, result: "Element not found" });
  assert.deepEqual(page.seen, []);
}));
