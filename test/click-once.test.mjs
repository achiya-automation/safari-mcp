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
 * These tests count events and submissions, not the final DOM shape: a toggle that
 * runs twice ends where it started, and a submit handler that runs twice leaves the
 * same DOM as one that runs once.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { JSDOM, VirtualConsole } from "jsdom";
import { readFileSync } from "node:fs";

const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");
const HELPERS = read("../mcp-helpers.js");
const COMMAND_CONTENT = read("../extension/command-content.js");
const BACKGROUND = read("../extension/background.js");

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
    form1: 0, form2: 0, form3: 0, form4: 0, form5: 0, form6: 0, form7: 0, invalid: 0,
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
  // A custom element that behaves as a submit button: it has no native activation
  // behaviour, so here the explicit submit is what sends the form.
  window.customElements.define("x-submit", class extends window.HTMLElement {
    get type() { return "submit"; }
  });
  $("form7").addEventListener("invalid", () => counts.invalid++, true);
  for (const id of ["form1", "form2", "form3", "form4", "form5", "form6", "form7"]) {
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
// mcp-helpers.js: window.mcpClick and window.mcpClickWithReact (safari.js's click path)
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

test("mcpClick: a custom submit element with no native activation still sends its form once", () => {
  const p = helpersPage();
  try {
    p.hit(p.$("customSubmit"));
    p.window.mcpClick(p.$("customSubmit"));
    assert.equal(p.counts.form6, 1);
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

test("mcpClick: anchors keep their behaviour (cancelled one stays put, plain one navigates)", () => {
  const p = helpersPage();
  try {
    p.hit(p.$("spaLabel"));
    p.window.mcpClick(p.$("spaLink"));
    assert.equal(p.counts.spaLink, 1);
    assert.deepEqual(p.navigations, [], "a handler that called preventDefault owns the click");

    p.hit(p.$("plainLabel"));
    p.window.mcpClick(p.$("plainLink"));
    assert.ok(p.navigations.length > 0, "an unclaimed link must still be followed");
  } finally { p.close(); }
});

test("mcpClickWithReact (safari_click's AppleScript path) clicks a plain button once", () => {
  const p = helpersPage();
  try {
    p.hit(p.$("counterLabel"));
    p.window.mcpClickWithReact(p.$("counter"));
    assert.equal(p.counts.counter, 1);
    p.hit(p.$("sendLabel"));
    p.window.mcpClickWithReact(p.$("send"));
    assert.equal(p.counts.form1, 1);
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

test("extension bridge: a custom submit element sends once, an invalid form is validated once", () => {
  const p = bridgePage();
  try {
    p.hit(p.$("customSubmit"));
    p.click("#customSubmit");
    assert.equal(p.counts.form6, 1);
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

test("extension fallback: a custom submit element sends once, an invalid form is validated once", () => {
  const p = fallbackPage();
  try {
    p.hit(p.$("customSubmit"));
    p.click("#customSubmit");
    assert.equal(p.counts.form6, 1);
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
// A tab that still holds the old helpers gets the fixed ones
// ---------------------------------------------------------------------------------------

test("ensureHelpers re-injects when a tab holds an older helpers version", () => {
  const SAFARI = read("../safari.js");
  const version = Number((HELPERS.match(/window\.__mcpVersion !== (\d+)\)/) || [])[1]);
  assert.ok(version >= 8, "the helpers that click once carry a new version");
  assert.match(HELPERS, new RegExp(`window\\.__mcpVersion = ${version};`), "the file sets the version it checks");
  assert.match(SAFARI, /MCP_HELPERS_VERSION = Number\(\(INJECT_MCP_HELPERS\.match\(\/window\\\.__mcpVersion !== \(\\d\+\)\\\)\/\)/,
    "safari.js reads the version from the helpers file");
  assert.match(SAFARI, /window\.__mcpVersion===\$\{MCP_HELPERS_VERSION\}&&typeof mcpClickWithReact/,
    "ensureHelpers must compare the version, not only check that the functions exist");
});
