#!/usr/bin/env node
/**
 * One safari_click must activate the page exactly once (issue #208).
 *
 * window.mcpClick (mcp-helpers.js, the AppleScript engine) called `.click()` on the
 * element and then dispatched a second `click` MouseEvent from the same node, so a
 * counter went up by two and a toggle switched on and straight back off. A submit
 * button was worse: `.click()` submitted, the dispatched click submitted again, and an
 * explicit `form.requestSubmit()` submitted a third time, even when a click handler
 * had called preventDefault to stop the submission. Both extension click paths
 * (command-content.js and the scripting fallback in background.js) dispatched a single
 * click but still added the `requestSubmit()`, so a form went out twice there and a
 * cancelled submit went out anyway. A checkbox's `change` handler also ran twice,
 * because mcpClick re-dispatched `input` and `change` after the click had fired them.
 *
 * Measured in Safari 27.2 on 2026-12-10, one click each, before this fix:
 *   mcpClick:        counter 2, toggle on→off, form submitted 3 times, cancelled
 *                    submit sent once, checkbox change 2
 *   extension path:  form submitted 2 times, cancelled submit sent once
 * The same page showed that one dispatched click already does everything: it submits
 * the form once, honours preventDefault, and toggles a checkbox with one `change`.
 *
 * A click still ordered twice after that: a submit by hand stayed behind it, for a form that
 * no `submit` event had been seen of. A form in a shadow root keeps that event to itself, and
 * a button that switches itself off in its own click sends nothing on purpose. Measured in
 * WebKit on 2026-12-23: two orders for one click, and one for a press with the mouse. Nothing
 * is sent by hand after a click any more, and the last tests here run the same pages through
 * every copy of the click.
 *
 * These tests count events and submissions, not the final DOM shape: a toggle that
 * runs twice ends where it started, and a submit handler that runs twice leaves the
 * same DOM as one that runs once.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { JSDOM, VirtualConsole } from "jsdom";
import { readFileSync } from "node:fs";
import { wholeSafari } from "./whole-safari.mjs";

const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");
const HELPERS = read("../mcp-helpers.js");
const COMMAND_CONTENT = read("../extension/command-content.js");
const BACKGROUND = read("../extension/background.js");
const moment = () => new Promise((resolve) => setTimeout(resolve, 10));

const PAGE = `
  <button id="counter"><span id="counterLabel">Counter</span></button>
  <button id="toggle" aria-pressed="false">Toggle</button>
  <a id="jsLink" onclick="return false">No-href link</a>
  <form id="form1"><input name="q" value="x"><button id="send"><span id="sendLabel">Send</span></button></form>
  <form id="form2"><input type="submit" id="submitInput" value="Go"></form>
  <form id="form3"><button id="cancelled">Send, but the page cancels</button></form>
  <form id="form4"><button id="disabledSend" disabled>Disabled</button></form>
  <button id="outside" form="form5">Outside its form</button><form id="form5"></form>
  <input type="checkbox" id="box">
  <a id="spaLink" href="/elsewhere"><span id="spaLabel">SPA route</span></a>
  <a id="plainLink" href="/plain"><span id="plainLabel">Plain link</span></a>
  <form id="form6"><x-submit id="customSubmit">Custom submit</x-submit></form>
  <form id="form7"><input name="must" required><button id="needsField">Send with an empty required field</button></form>
  <form id="form8"><button id="locksItself">Order, and lock the button</button></form>
  <form id="form9"><x-idle id="idle">Looks like a submit button</x-idle></form>
  <order-box id="orderBox"></order-box>
`;

/** A jsdom page with counters on every handler. `hit(el)` decides what elementFromPoint returns. */
function page() {
  const navigations = [];
  const virtualConsole = new VirtualConsole();
  virtualConsole.on("jsdomError", (err) => {
    if (/Not implemented: navigation/i.test(err.message || "")) navigations.push(err.message);
  });
  const dom = new JSDOM(`<body>${PAGE}</body>`, {
    url: "http://localhost/start",
    pretendToBeVisual: true,
    runScripts: "outside-only",
    virtualConsole,
  });
  const { window } = dom;
  const { document } = window;
  window.PointerEvent = window.PointerEvent || window.MouseEvent;
  window.Element.prototype.scrollIntoView = function () {};
  window.Element.prototype.getBoundingClientRect = () => ({
    left: 0, top: 0, right: 100, bottom: 40, width: 100, height: 40, x: 0, y: 0,
  });
  // A real elementFromPoint returns the deepest node at the pixel: the label inside a
  // button. jsdom has no layout, so each test names that node.
  let hitNode = null;
  document.elementFromPoint = () => hitNode;

  const counts = {
    counter: 0, toggle: 0, jsLink: 0, disabledSend: 0, cancelledClick: 0, spaLink: 0,
    boxClick: 0, boxChange: 0, boxInput: 0,
    form1: 0, form2: 0, form3: 0, form4: 0, form5: 0, form6: 0, form7: 0, form8: 0, form9: 0,
    invalid: 0, locksItself: 0, inTheBox: 0,
  };
  const $ = (id) => document.getElementById(id);
  $("counter").addEventListener("click", () => counts.counter++);
  $("toggle").addEventListener("click", () => {
    counts.toggle++;
    $("toggle").setAttribute("aria-pressed", $("toggle").getAttribute("aria-pressed") === "true" ? "false" : "true");
  });
  $("jsLink").addEventListener("click", () => counts.jsLink++);
  $("disabledSend").addEventListener("click", () => counts.disabledSend++);
  $("cancelled").addEventListener("click", (e) => { counts.cancelledClick++; e.preventDefault(); });
  $("spaLink").addEventListener("click", (e) => { counts.spaLink++; e.preventDefault(); });
  $("box").addEventListener("click", () => counts.boxClick++);
  $("box").addEventListener("change", () => counts.boxChange++);
  $("box").addEventListener("input", () => counts.boxInput++);
  // A custom element that is a submit button sends its form by itself, and Material Web's do it a moment after
  // the click. A form that was sent by hand right after the click went out twice.
  window.customElements.define("x-submit", class extends window.HTMLElement {
    constructor() { super(); this.addEventListener("click", () => setTimeout(() => this.closest("form").requestSubmit())); }
    get type() { return "submit"; }
  });
  // One that only looks like it: a person's press sends nothing here.
  window.customElements.define("x-idle", class extends window.HTMLElement { get type() { return "submit"; } });
  // A form inside a web component. Its submit event stays in there.
  window.customElements.define("order-box", class extends window.HTMLElement {
    constructor() {
      super();
      const root = this.attachShadow({ mode: "open" });
      root.innerHTML = `<form><button id="sendInside">Place order</button></form>`;
      root.querySelector("form").addEventListener("submit", (e) => { counts.inTheBox++; e.preventDefault(); });
    }
  });
  // An order that the page sends by itself: the button locks, so that nobody orders twice.
  $("locksItself").addEventListener("click", () => { counts.locksItself++; $("locksItself").disabled = true; });
  $("form7").addEventListener("invalid", () => counts.invalid++, true);
  for (const id of ["form1", "form2", "form3", "form4", "form5", "form6", "form7", "form8", "form9"]) {
    // An SPA form: the page handles the submit itself. preventDefault also keeps jsdom
    // from attempting the navigation it cannot do.
    $(id).addEventListener("submit", (e) => { counts[id]++; e.preventDefault(); });
  }
  return {
    window, document, counts, navigations, $,
    hit(node) { hitNode = node; },
    close() { window.close(); },
  };
}

// ---------------------------------------------------------------------------------------
// mcp-helpers.js: window.mcpClick (safari.js's click path)
// ---------------------------------------------------------------------------------------

function helpersPage() {
  const p = page();
  p.window.eval(HELPERS);
  return p;
}

test("mcpClick: a plain counter button's handler runs once", () => {
  const p = helpersPage();
  try {
    p.hit(p.$("counterLabel"));
    assert.equal(p.window.mcpClick(p.$("counter")), true);
    assert.equal(p.counts.counter, 1, "one click must run the handler once, not twice (#208)");
  } finally { p.close(); }
});

test("mcpClick: a toggle button switches on and stays on", () => {
  const p = helpersPage();
  try {
    p.hit(p.$("toggle"));
    p.window.mcpClick(p.$("toggle"));
    assert.equal(p.counts.toggle, 1);
    assert.equal(p.$("toggle").getAttribute("aria-pressed"), "true", "a second run switched it straight back off");
  } finally { p.close(); }
});

test("mcpClick: a link without href runs its handler once", () => {
  const p = helpersPage();
  try {
    p.hit(p.$("jsLink"));
    p.window.mcpClick(p.$("jsLink"));
    assert.equal(p.counts.jsLink, 1);
  } finally { p.close(); }
});

test("mcpClick: a disabled submit button gets no click and sends nothing", () => {
  const p = helpersPage();
  try {
    p.hit(p.$("disabledSend"));
    assert.equal(p.window.mcpClick(p.$("disabledSend")), false);
    assert.equal(p.counts.disabledSend, 0);
    assert.equal(p.counts.form4, 0);
  } finally { p.close(); }
});

test("mcpClick: a submit button sends its form once", () => {
  const p = helpersPage();
  try {
    p.hit(p.$("sendLabel"));
    p.window.mcpClick(p.$("send"));
    assert.equal(p.counts.form1, 1, "one click must submit once: .click(), the dispatched click and requestSubmit each submitted");
  } finally { p.close(); }
});

test("mcpClick: an <input type=submit> sends its form once", () => {
  const p = helpersPage();
  try {
    p.hit(p.$("submitInput"));
    p.window.mcpClick(p.$("submitInput"));
    assert.equal(p.counts.form2, 1);
  } finally { p.close(); }
});

test("mcpClick: a submit the page cancels in its click handler is not sent", () => {
  const p = helpersPage();
  try {
    p.hit(p.$("cancelled"));
    p.window.mcpClick(p.$("cancelled"));
    assert.equal(p.counts.cancelledClick, 1);
    assert.equal(p.counts.form3, 0, "preventDefault on the click owns it: the forced requestSubmit sent the form anyway");
  } finally { p.close(); }
});

test("mcpClick: a submit button outside its form (form= attribute) sends that form once", () => {
  const p = helpersPage();
  try {
    p.hit(p.$("outside"));
    p.window.mcpClick(p.$("outside"));
    assert.equal(p.counts.form5, 1);
  } finally { p.close(); }
});

test("mcpClick: a form with an empty required field is validated once and not sent", () => {
  const p = helpersPage();
  try {
    p.hit(p.$("needsField"));
    p.window.mcpClick(p.$("needsField"));
    assert.equal(p.counts.form7, 0);
    assert.equal(p.counts.invalid, 1, "the click validated the form; a second requestSubmit validated it again");
  } finally { p.close(); }
});

test("mcpClick: a checkbox toggles once and fires one click, one input and one change", () => {
  const p = helpersPage();
  try {
    p.hit(p.$("box"));
    p.window.mcpClick(p.$("box"));
    assert.equal(p.$("box").checked, true);
    assert.deepEqual(
      { click: p.counts.boxClick, input: p.counts.boxInput, change: p.counts.boxChange },
      { click: 1, input: 1, change: 1 },
      "the input/change re-dispatch made a change handler run twice"
    );
  } finally { p.close(); }
});

test("mcpClick: anchors keep their behaviour (cancelled one stays put, plain one navigates)", async () => {
  const p = helpersPage();
  try {
    p.hit(p.$("spaLabel"));
    p.window.mcpClick(p.$("spaLink"));
    await moment();
    assert.equal(p.counts.spaLink, 1);
    assert.deepEqual(p.navigations, [], "a handler that called preventDefault owns the click");

    p.hit(p.$("plainLabel"));
    p.window.mcpClick(p.$("plainLink"));
    await moment();
    assert.equal(p.navigations.length, 1, "an unclaimed link must still be followed, and its site is asked once");
  } finally { p.close(); }
});

/** safari_click of safari.js on this page, and every press of the mouse it asked the Mac for. */
function serverClick(p) {
  const pressed = [];
  const safari = wholeSafari({
    replaced: `async function nativeClick(target) { pressed.push(target); return "Native clicked: BUTTON"; }`, pressed,
    give: "withPageRoute, click",
  });
  return { pressed, click: (target) => safari.withPageRoute({ run: async (script) => p.window.eval(script) }, () => safari.click(target)) };
}

// React hears one click at the root of its page, whoever sent it. Its handlers were once called directly as well:
// a link ran them twice, and a submit button ran its own and never sent its form.
test("safari_click through AppleScript: a React handler runs once, and the button or link does its own part as well", async () => {
  const p = helpersPage();
  try {
    const ran = [];
    for (const id of ["send", "spaLink", "box"]) p.$(id).__reactProps$abc = { onClick: () => ran.push(id), onChange: () => ran.push(`${id} change`) };
    for (const type of ["click", "change"]) {
      p.document.body.addEventListener(type, (event) => {
        for (let el = event.target; el; el = el.parentElement) el.__reactProps$abc?.[type === "click" ? "onClick" : "onChange"](event);
      });
    }
    const { click } = serverClick(p);
    for (const [id, leaf] of [["send", "sendLabel"], ["spaLink", "spaLabel"], ["box", "box"]]) {
      p.hit(p.$(leaf));
      assert.match(await click({ selector: `#${id}` }), /^Clicked: /);
    }
    assert.deepEqual(ran, ["send", "spaLink", "box", "box change"]);
    assert.deepEqual([p.counts.form1, p.counts.spaLink, p.$("box").checked], [1, 1, true]);
  } finally { p.close(); }
});

// An order on its way to the shop changes nothing on the page for a second. A press with the mouse came after such
// a click, and the shop had two orders.
test("safari_click through AppleScript presses once, also when nothing changes on the page", async () => {
  const p = helpersPage();
  try {
    const { click, pressed } = serverClick(p);
    p.$("counter").focus();
    p.hit(p.$("counterLabel"));
    assert.match(await click({ selector: "#counter" }), /^Clicked: BUTTON "Counter"\nNothing on the page has changed so far\. .*look at it before you click again/);
    assert.deepEqual([p.counts.counter, pressed], [1, []]);
    p.hit(p.$("toggle"));
    assert.equal(await click({ selector: "#toggle" }), 'Clicked: BUTTON "Toggle"');
    // What takes no click says so, and nothing is said about the page.
    p.hit(p.$("disabledSend"));
    assert.match(await click({ selector: "#disabledSend" }), /^Element is DISABLED/);
    assert.equal(p.counts.disabledSend, 0);
  } finally { p.close(); }
});

// ---------------------------------------------------------------------------------------
// extension/command-content.js: the persistent click bridge (safari_click with the extension)
// ---------------------------------------------------------------------------------------

function bridgePage() {
  const p = page();
  p.window.browser = {
    runtime: {
      connect: () => ({ postMessage() {}, disconnect() {}, onDisconnect: { addListener() {} } }),
      onMessage: { addListener() {}, removeListener() {} },
    },
    storage: {
      local: { get: async () => ({ mcpEnabled: false }), set: async () => {} },
      onChanged: { addListener() {}, removeListener() {} },
    },
  };
  p.window.eval(COMMAND_CONTENT);
  const close = p.close;
  p.close = () => {
    try { p.window.__mcpContentCommandState?.cleanup?.(); } catch {}
    try { p.window.__mcpKeepaliveState?.cleanup?.(); } catch {}
    close();
  };
  p.click = (selector) => p.window.__mcpHandleContentClick({ selector });
  return p;
}

test("extension bridge: a counter button's handler runs once", () => {
  const p = bridgePage();
  try {
    p.hit(p.$("counterLabel"));
    assert.equal(p.click("#counter").ok, true);
    assert.equal(p.counts.counter, 1);
  } finally { p.close(); }
});

test("extension bridge: a submit button sends its form once", () => {
  const p = bridgePage();
  try {
    p.hit(p.$("sendLabel"));
    p.click("#send");
    assert.equal(p.counts.form1, 1, "the dispatched click submitted, then requestSubmit submitted again");
    p.hit(p.$("submitInput"));
    p.click("#submitInput");
    assert.equal(p.counts.form2, 1);
    p.hit(p.$("outside"));
    p.click("#outside");
    assert.equal(p.counts.form5, 1);
  } finally { p.close(); }
});

test("extension bridge: the page stays where it is when the button can be reached there", () => {
  const p = bridgePage();
  try {
    const scrolled = [];
    p.window.Element.prototype.scrollIntoView = function () { scrolled.push(this.id); };
    p.hit(p.$("counterLabel"));
    p.click("#counter");
    assert.deepEqual(scrolled, []);
    p.hit(p.document.body); // something lies over the button
    p.click("#counter");
    assert.deepEqual(scrolled, ["counter"]);
    assert.equal(p.counts.counter, 2);
  } finally { p.close(); }
});

test("extension bridge: a cancelled submit is not sent, a disabled one is refused", () => {
  const p = bridgePage();
  try {
    p.hit(p.$("cancelled"));
    p.click("#cancelled");
    assert.equal(p.counts.cancelledClick, 1);
    assert.equal(p.counts.form3, 0);

    p.hit(p.$("disabledSend"));
    const refused = p.click("#disabledSend");
    assert.equal(refused.ok, false);
    assert.match(refused.result, /DISABLED/);
    assert.equal(p.counts.disabledSend, 0);
    assert.equal(p.counts.form4, 0);
  } finally { p.close(); }
});

test("extension bridge: an invalid form is validated once", () => {
  const p = bridgePage();
  try {
    p.hit(p.$("needsField"));
    p.click("#needsField");
    assert.equal(p.counts.form7, 0);
    assert.equal(p.counts.invalid, 1);
  } finally { p.close(); }
});

test("extension bridge: a toggle button stays on and a checkbox fires one change", () => {
  const p = bridgePage();
  try {
    p.hit(p.$("toggle"));
    p.click("#toggle");
    assert.equal(p.counts.toggle, 1);
    assert.equal(p.$("toggle").getAttribute("aria-pressed"), "true");
    p.hit(p.$("box"));
    p.click("#box");
    assert.equal(p.$("box").checked, true);
    assert.equal(p.counts.boxChange, 1);
  } finally { p.close(); }
});

// ---------------------------------------------------------------------------------------
// extension/background.js: the scripting fallback of the "click" command (pages loaded
// before the bridge was installed, and excluded domains)
// ---------------------------------------------------------------------------------------

/** The function the "click" case hands to execInTabIsolated, as shipped. */
function backgroundFallbackClick() {
  const caseStart = BACKGROUND.indexOf('case "click":');
  const start = BACKGROUND.indexOf("execInTabIsolated((selector, text, x, y, ref) => {", caseStart);
  const end = BACKGROUND.indexOf("}, [payload.selector, payload.text, payload.x, payload.y, payload.ref], tabId);", start);
  assert.ok(caseStart >= 0 && start > caseStart && end > start, "the click case's scripting fallback should exist");
  return BACKGROUND.slice(start + "execInTabIsolated(".length, end + 1);
}

function fallbackPage() {
  const p = page();
  const fn = p.window.eval(`(${backgroundFallbackClick()})`);
  p.click = (selector) => fn(selector, undefined, undefined, undefined, undefined);
  return p;
}

test("extension fallback: a counter runs once and a submit button sends its form once", () => {
  const p = fallbackPage();
  try {
    p.hit(p.$("counterLabel"));
    p.click("#counter");
    assert.equal(p.counts.counter, 1);
    p.hit(p.$("sendLabel"));
    p.click("#send");
    assert.equal(p.counts.form1, 1, "the dispatched click submitted, then requestSubmit submitted again");
    p.hit(p.$("outside"));
    p.click("#outside");
    assert.equal(p.counts.form5, 1);
  } finally { p.close(); }
});

test("extension fallback: an invalid form is validated once", () => {
  const p = fallbackPage();
  try {
    p.hit(p.$("needsField"));
    p.click("#needsField");
    assert.equal(p.counts.form7, 0);
    assert.equal(p.counts.invalid, 1);
  } finally { p.close(); }
});

test("extension fallback: a cancelled submit is not sent, a disabled one is refused", () => {
  const p = fallbackPage();
  try {
    p.hit(p.$("cancelled"));
    p.click("#cancelled");
    assert.equal(p.counts.cancelledClick, 1);
    assert.equal(p.counts.form3, 0);
    p.hit(p.$("disabledSend"));
    assert.match(String(p.click("#disabledSend")), /DISABLED/);
    assert.equal(p.counts.disabledSend, 0);
    assert.equal(p.counts.form4, 0);
  } finally { p.close(); }
});

// ---------------------------------------------------------------------------------------
// The same pages through every copy of the click
// ---------------------------------------------------------------------------------------

/** What the extension runs in a page whose bridge is gone: the click that sendContentCommand has the page do itself. */
function scheduledPage() {
  const p = page();
  const cut = (opening) => {
    const start = BACKGROUND.indexOf(opening);
    return BACKGROUND.slice(start, BACKGROUND.indexOf("\n}\n", start) + 2);
  };
  const browser = {
    tabs: { sendMessage: async () => { throw new Error("Receiving end does not exist."); } },
    scripting: { executeScript: async ({ func, args }) => [{ result: p.window.eval(`(${func})`)(...args) }] },
  };
  const send = new Function("browser", "sleep", "crypto", "_PAGE_ANSWER_MS", "_PAGE_SILENT",
    `${cut("function _withInjectionDeadline(")} return ${cut("async function sendContentCommand(")};`
  )(browser, moment, globalThis.crypto, 10000, "the page is not answering");
  p.click = (selector) => send(1, "mcp-content-click", { selector });
  return p;
}

/** The click in a frame of the page, or in a part of it that is closed to the bridge. */
function framePage() {
  const p = page();
  const start = BACKGROUND.indexOf("function _clickFrameAction(");
  const fn = p.window.eval(`(${BACKGROUND.slice(start, BACKGROUND.indexOf("\n}\n", start) + 2)})`);
  p.click = (selector) => fn(selector, undefined, undefined, "click");
  return p;
}

function appleScriptPage() {
  const p = helpersPage();
  p.click = (selector) => p.window.mcpClick(p.window.mcpQuerySelectorDeep(selector));
  return p;
}

// Two of them see no shadow root, and leave what stands in one to the way that a frame is worked in.
const WAYS = [
  ["the bridge", bridgePage, 1], ["the bridge is gone", scheduledPage, 0], ["the scripting fallback", fallbackPage, 0],
  ["a frame", framePage, 1], ["AppleScript", appleScriptPage, 1],
];
for (const [way, make, inTheBox] of WAYS) {
  test(`one click, one order: ${way}`, async () => {
    const p = make();
    try {
      // The button switches itself off in its own click, and the page has sent the order by then.
      await p.click("#locksItself");
      if (inTheBox) await p.click("#sendInside");
      // A custom submit button that sends its form a moment later, and one that sends nothing at all.
      await p.click("#customSubmit");
      await p.click("#idle");
      await p.click("#send");
      for (let i = 0; i < 100 && !(p.counts.form6 && p.counts.form1); i++) await moment();
      await moment(); // a second one would be right behind
      const got = Object.fromEntries(["locksItself", "form8", "inTheBox", "form6", "form9", "form1"].map((id) => [id, p.counts[id]]));
      assert.deepEqual(got, { locksItself: 1, form8: 0, inTheBox, form6: 1, form9: 0, form1: 1 });
    } finally { p.close(); }
  });
}

// ---------------------------------------------------------------------------------------
// A tab that still holds the old helpers gets the fixed ones
// ---------------------------------------------------------------------------------------

test("ensureHelpers re-injects when a tab holds an older helpers version", () => {
  const SAFARI = read("../safari.js");
  const version = Number((HELPERS.match(/window\.__mcpVersion !== (\d+)\)/) || [])[1]);
  assert.ok(version >= 10, "the helpers that click once carry a new version");
  assert.match(HELPERS, new RegExp(`window\\.__mcpVersion = ${version};`), "the file sets the version it checks");
  assert.match(SAFARI, /MCP_HELPERS_VERSION = Number\(\(INJECT_MCP_HELPERS\.match\(\/window\\\.__mcpVersion !== \(\\d\+\)\\\)\/\)/,
    "safari.js reads the version from the helpers file");
  assert.match(SAFARI, /window\.__mcpVersion===\$\{MCP_HELPERS_VERSION\}&&typeof mcpClick=/,
    "ensureHelpers must compare the version, not only check that the functions exist");
});
