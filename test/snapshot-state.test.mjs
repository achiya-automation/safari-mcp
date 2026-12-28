#!/usr/bin/env node
/**
 * The snapshot says what state a control is in, and which field is which.
 *
 * safari_snapshot told an agent that there is a checkbox, not whether it is ticked: after a click
 * on it, diff:true answered "No changes since the previous snapshot", and an agent that believes
 * that clicks again and unticks it. A switch, an open menu, the chosen tab, a missing field and
 * the words of a list were not told either, and a tick box that the page hides behind a drawing
 * of its own had no ref at all.
 *
 * Runs the extension's own snapshot page function and its click bridge under jsdom. jsdom has no
 * layout, so every element gets a box, except what data-box="none" says is not drawn.
 *
 * Run:  node --test test/snapshot-state.test.mjs
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";
import { diffSnapshots, interactiveOnly } from "../src/snapshot-diff.js";

const read = (name) => readFileSync(new URL(`../extension/${name}`, import.meta.url), "utf8");
const SOURCE = read("background.js");
const CLICK_BRIDGE = read("hand.js") + read("command-content.js");

function pageFunction() {
  const caseAt = SOURCE.indexOf('case "snapshot":');
  const begin = SOURCE.indexOf("(rootSelector, snapshotGen) => {", caseAt);
  const end = SOURCE.indexOf("}, [payload.selector || null", begin);
  assert.ok(caseAt >= 0 && begin > caseAt && end > begin, "the snapshot page function is where this test looks");
  return SOURCE.slice(begin, end + 1);
}

function page(body) {
  const dom = new JSDOM(`<body>${body}</body>`, { url: "http://127.0.0.1/", runScripts: "outside-only", pretendToBeVisual: true });
  const { window } = dom;
  const { Element, document } = window;
  const undrawn = (el) => el.tagName === "OPTION" || Boolean(el.closest('[data-box="none"]'));
  Element.prototype.getBoundingClientRect = function () {
    const [width, height] = undrawn(this) ? [0, 0] : [40, 20];
    return { left: 0, top: 0, right: width, bottom: height, width, height };
  };
  Element.prototype.getClientRects = function () { return undrawn(this) ? [] : [this.getBoundingClientRect()]; };
  Element.prototype.getAnimations = () => [];
  Element.prototype.scrollIntoView = () => {};
  document.elementFromPoint = () => null;
  const fn = pageFunction();
  const snapshot = (gen = 0) => String(window.eval(`(${fn})(null, ${gen})`));
  return { window, document, snapshot };
}

test("a ticked box says so, and the diff after a click shows it", () => {
  const { document, snapshot } = page(
    '<label><input type="checkbox" id="terms"> I agree</label>' +
    '<label><input type="radio" name="day" value="thu"> Thursday</label><label><input type="radio" name="day" value="fri" checked> Friday</label>'
  );
  const before = snapshot();
  assert.match(before, /<input ref="[^"]+" id="terms" type="checkbox"\/>I agree/, "not ticked: nothing that reads as ticked, value=\"on\" included");
  assert.match(before, /value="thu" type="radio"\/>Thursday/);
  assert.match(before, /value="fri" type="radio" checked\/>Friday/);
  document.getElementById("terms").checked = true;
  const diff = diffSnapshots(before, snapshot(1));
  assert.match(diff, /^Changes since the previous snapshot \(1 added, 1 removed\)/);
  assert.match(diff, /\+ <label><input ref="[^"]+" id="terms" type="checkbox" checked\/>I agree/);
  document.getElementById("terms").indeterminate = true;
  assert.match(snapshot(2), /id="terms" type="checkbox" checked="mixed"\/>/);
});

test("switches, menus, tabs, toggles and faulty fields say their state", () => {
  const { snapshot } = page(
    '<div role="switch" aria-checked="true" tabindex="0">Wi-Fi</div><div role="switch" aria-checked="false" tabindex="0">Bluetooth</div>' +
    '<button aria-expanded="false">Menu</button><button aria-expanded="true">Filters</button><div role="tab" aria-selected="true" tabindex="0">Billing</div>' +
    '<div role="tab" aria-selected="false" tabindex="-1">Team</div><button aria-pressed="true">Bold</button><a href="/now" aria-current="page">Now</a>' +
    '<input id="mail" required aria-invalid="true"><input id="when" readonly><fieldset disabled><button>Pay</button></fieldset><details open><summary>More</summary></details>'
  );
  const out = snapshot();
  for (const line of [
    /role="switch" checked>Wi-Fi/, /role="switch">Bluetooth/, /<button ref="[^"]+" collapsed>Menu/, /<button ref="[^"]+" expanded>Filters/,
    /role="tab" selected>Billing/, /role="tab">Team/, /pressed>Bold/, /href="\/now" current>Now/, /id="mail" type="text" required invalid\/>/,
    /id="when" type="text" readonly\/>/, /<button ref="[^"]+" disabled>Pay/, /<details ref="[^"]+" open>/,
  ]) assert.match(out, line);
});

test("a menu entry with a tick, a tree entry and a search box can be acted on", () => {
  const { snapshot } = page(
    '<div role="menuitemcheckbox" aria-checked="true" tabindex="-1">Wrap lines</div><div role="menuitemradio" aria-checked="false" tabindex="-1">Compact</div>' +
    '<div role="treeitem" aria-expanded="false" tabindex="-1">src</div>'
  );
  const out = snapshot();
  assert.match(out, /<div ref="[^"]+" role="menuitemcheckbox" checked>Wrap lines/);
  assert.match(out, /<div ref="[^"]+" role="menuitemradio">Compact/);
  assert.match(out, /<div ref="[^"]+" role="treeitem" collapsed>src/);
});

test("a field carries its own name, also when only what can be acted on is asked for", () => {
  const { snapshot } = page(
    '<label for="a">Email address</label><input id="a" type="email"><span id="b1">Street</span><span id="b2">and number</span><input aria-labelledby="b1 b2">' +
    '<label>Notes <textarea>old words</textarea></label><input name="q" type="search"><input aria-label="Phone" name="tel"><input type="checkbox" id="c"><label for="c">Remember me</label>'
  );
  const out = snapshot();
  assert.match(out, /<input ref="[^"]+" id="a" label="Email address" type="email"\/>/);
  assert.match(out, /label="Street and number"/);
  assert.match(out, /<textarea ref="[^"]+" label="Notes" value="old words"/);
  assert.match(out, /<input ref="[^"]+" name="q" type="search"\/>/, "no words name it: its name is better than nothing");
  assert.match(out, /aria-label="Phone" type="text"\/>/);
  const acts = interactiveOnly(out);
  assert.match(acts, /label="Email address" type="email">/);
  assert.match(acts, /label="Remember me" type="checkbox">/);
});

test("a list says what is chosen in it and what else there is", () => {
  const { snapshot } = page(
    '<label for="d">Day</label><select id="d"><option value="1">Thursday</option><option value="2" selected>Friday</option></select>' +
    `<select id="n" aria-label="Country">${Array.from({ length: 30 }, (_, i) => `<option value="${i}">Land ${i}</option>`).join("")}</select>`
  );
  const out = snapshot();
  assert.match(out, /<select ref="[^"]+" id="d" label="Day" value="2" options="Thursday \| Friday">Friday<\/select>/);
  assert.match(out, /options="Land 0 \| Land 1 \| Land 2 \| Land 3 \| Land 4 \| \u2026 25 more">Land 0<\/select>/);
  assert.match(interactiveOnly(out), /<select ref="[^"]+" label="Day" value="2" options="Thursday \| Friday">Friday/, "the chosen word is not the list's name");
});

test("a list that holds part of a card number keeps its choice to itself", () => {
  const { snapshot } = page('<select autocomplete="cc-exp-month"><option>Month</option><option selected>07-SECRET</option><option>08</option></select>');
  const out = snapshot();
  assert.match(out, /value="\[redacted 9 chars\]"/);
  assert.doesNotMatch(out, />07-SECRET/);
});

test("a tick box that the page draws itself is worked through what a person presses", () => {
  const { document, window, snapshot } = page(
    '<label id="dark"><input type="checkbox" checked style="display:none"><i>Dark mode</i></label>' +
    '<span><input id="see" type="checkbox" style="opacity:0"></span><label for="see">See-through</label>'
  );
  const out = snapshot();
  assert.match(out, /<label ref="[^"]+" id="dark" type="checkbox" checked>Dark mode<\/label>/);
  assert.match(out, /<input ref="[^"]+" id="see" label="See-through" type="checkbox"\/>/);
  assert.equal((out.match(/ref="/g) || []).length, 2, "one ref for each: the label of a box that is on the page needs none");
  bridge(window);
  assert.equal(window.__mcpHandleContentClick({ ref: out.match(/<label ref="([^"]+)"/)[1] }).ok, true);
  assert.equal(document.querySelector("#dark input").checked, false);
  assert.equal(window.__mcpHandleContentClick({ ref: out.match(/<input ref="([^"]+)"/)[1] }).ok, true);
  assert.equal(document.getElementById("see").checked, true);
  assert.match(snapshot(1), /id="see" label="See-through" type="checkbox" checked\/>/);
  close(window);
});

test("a hidden file field is told, because a file goes into it", () => {
  const { snapshot } = page('<button>Choose a photo</button><input id="photo" type="file" style="display:none"><div style="display:none"><input type="file" id="closed"></div>');
  const out = snapshot();
  assert.match(out, /<input ref="[^"]+" id="photo" type="file" hidden\/>/);
  assert.doesNotMatch(out, /closed/, "one in a part of the page that is closed is not");
});

test("everything the snapshot gives a ref to can be clicked by it", () => {
  const { document, window, snapshot } = page(
    '<main style="opacity:0;position:relative"><button id="one">One</button></main><button id="two" style="opacity:0">Two</button>' +
    '<label id="three"><input type="radio" style="display:none">Three</label><input id="four" type="checkbox" style="opacity:0"><a id="five" href="#x">Five</a>'
  );
  // A tab nobody looks at: nothing fades in there.
  Object.defineProperty(window.Document.prototype, "hidden", { configurable: true, get: () => true });
  const refs = [...snapshot().matchAll(/ ref="([^"]+)"/g)].map((m) => m[1]);
  assert.equal(refs.length, 5);
  bridge(window);
  for (const ref of refs) {
    const answer = window.__mcpHandleContentClick({ ref });
    assert.equal(answer.ok, true, `${document.querySelector(`[data-mcp-ref="${ref}"]`)?.id}: ${answer.result}`);
  }
  close(window);
});

test("words name what a person sees: a transparent button is not found by its text", () => {
  const { window } = page('<button style="opacity:0">Ghost</button>');
  bridge(window);
  assert.deepEqual({ ...window.__mcpHandleContentClick({ text: "Ghost" }) }, { ok: false, result: "Element not found" });
  close(window);
});

function bridge(window) {
  window.browser = {
    runtime: {
      connect: () => ({ postMessage() {}, disconnect() {}, onDisconnect: { addListener() {} } }),
      onMessage: { addListener() {}, removeListener() {} },
    },
    storage: { local: { get: async () => ({ mcpEnabled: false }), set: async () => {} }, onChanged: { addListener() {}, removeListener() {} } },
  };
  if (!window.PointerEvent) window.PointerEvent = window.MouseEvent;
  window.eval(CLICK_BRIDGE);
}

function close(window) {
  try { window.__mcpContentCommandState?.cleanup?.(); } catch {}
  try { window.__mcpKeepaliveState?.cleanup?.(); } catch {}
  window.close();
}
