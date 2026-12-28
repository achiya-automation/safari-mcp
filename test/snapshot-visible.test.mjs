#!/usr/bin/env node
/**
 * What is on the page is in the snapshot, and nothing else can pass for an element of it.
 *
 * The walk took an element without a size of its own for hidden, with all it holds: a menu that
 * is positioned, a row of floats and a page inside an empty wrapper were left out. A web
 * component showed no content its page had put in it. A page that fades in stood at opacity 0 in
 * a tab nobody looks at, where Safari plays no animations: linear.app in a background tab showed
 * 471 characters of text and kept back 3,331 (22.12.2026). And text of the page went out as it
 * was written, so a comment could look like a button with a ref.
 *
 * Runs the extension's own snapshot page function under jsdom, which has no layout: every box
 * here is the one the test gives (data-box="WxH", or "none" for an element that is not drawn at
 * all; data-top is how far down the page it lies, in a window 768 high).
 *
 * Run:  node --test test/snapshot-visible.test.mjs
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";
import { findInSnapshot, interactiveOnly } from "../src/snapshot-diff.js";

const SOURCE = readFileSync(new URL("../extension/background.js", import.meta.url), "utf8");

function pageFunction() {
  const caseAt = SOURCE.indexOf('case "snapshot":');
  const begin = SOURCE.indexOf("(rootSelector, snapshotGen) => {", caseAt);
  const end = SOURCE.indexOf("}, [payload.selector || null", begin);
  assert.ok(caseAt >= 0 && begin > caseAt && end > begin, "the snapshot page function is where this test looks");
  return SOURCE.slice(begin, end + 1);
}

/**
 * @param {string} body the page
 * @param {{ onScreen?: boolean, before?: (window: Window) => void }} [options] onScreen:false is a
 *   background tab. The extension tells the page of a tab it owns that it is visible (content.js),
 *   so there document.hidden says false all the same.
 */
function snapshotOf(body, { onScreen = true, before } = {}) {
  const dom = new JSDOM(`<body>${body}</body>`, { url: "http://127.0.0.1/", runScripts: "outside-only", pretendToBeVisual: true });
  const { window } = dom;
  const { Element, Document, document } = window;
  const sizeOf = (el) => (el.getAttribute("data-box") || "40x20").split("x").map(Number);
  Element.prototype.getBoundingClientRect = function () {
    const [width, height] = this.getAttribute("data-box") === "none" ? [0, 0] : sizeOf(this);
    const top = Number(this.getAttribute("data-top")) || 0;
    return { left: 0, top, right: width, bottom: top + height, width, height };
  };
  Element.prototype.getClientRects = function () {
    return this.getAttribute("data-box") === "none" ? [] : [this.getBoundingClientRect()];
  };
  Element.prototype.getAnimations = function () {
    const playState = this.getAttribute("data-animation");
    return playState ? [{ playState }] : [];
  };
  const computed = window.getComputedStyle.bind(window);
  window.getComputedStyle = (el) => {
    const style = computed(el);
    const clip = style.overflow || "visible";
    return {
      display: style.display, visibility: style.visibility || "visible", opacity: style.opacity || "1",
      position: style.position || "static", overflowX: clip, overflowY: clip,
    };
  };
  Object.defineProperty(Document.prototype, "hidden", { configurable: true, get: () => !onScreen });
  Object.defineProperty(document, "hidden", { configurable: true, get: () => false });
  if (before) before(window);
  return String(window.eval(`(${pageFunction()})(null, 0)`));
}

const LINK = '<a href="#a">Alpha link</a>';
const SHOWS_LINK = /<a ref="[^"]+"[^>]*>Alpha link<\/a>/;

test("content of a parent with no height or no width is in the snapshot", () => {
  assert.match(snapshotOf(`<main data-box="40x0">${LINK}</main>`), SHOWS_LINK);
  assert.match(snapshotOf(`<main data-box="0x20">${LINK}</main>`), SHOWS_LINK);
  assert.match(snapshotOf(`<div data-box="0x0"><section data-box="0x0"><div>${LINK}</div></section></div>`), SHOWS_LINK);
});

test("a parent that cuts its content off still hides it", () => {
  assert.doesNotMatch(snapshotOf(`<main data-box="40x0" style="overflow:hidden">Closed ${LINK}</main><p>x</p>`), /Closed|Alpha/);
});

test("an element that is not drawn at all stays out, with its text", () => {
  // The content of a closed <details> in Safari before 18.4: display block, and no box.
  const out = snapshotOf(`<p>Shown</p><div data-box="none">Not drawn <b data-box="none">at all</b></div>`);
  assert.match(out, /Shown/);
  assert.doesNotMatch(out, /Not drawn|at all/);
});

test("what a closed <details> holds stays out until it is opened", () => {
  // Newer Safari gives it boxes with a size, and says only through checkVisibility that it is not shown.
  const before = ({ Element }) => {
    Element.prototype.checkVisibility = function () {
      const details = this.parentElement?.closest("details");
      return !details || details.open || Boolean(this.closest("summary"));
    };
  };
  const page = `<details><summary>More</summary><p>${LINK}</p></details>`;
  const closed = snapshotOf(page, { before });
  assert.match(closed, /<summary ref="[^"]+">More<\/summary>/);
  assert.doesNotMatch(closed, /Alpha/);
  assert.match(snapshotOf(page.replace("<details>", "<details open>"), { before }), SHOWS_LINK);
});

test("a page that fades in is in the snapshot of a tab nobody looks at", () => {
  const page = `<main style="opacity:0" data-animation="running">${LINK}</main>`;
  assert.match(snapshotOf(page, { onScreen: false }), SHOWS_LINK);
  assert.match(snapshotOf(page.replace("running", "paused"), { onScreen: false }), SHOWS_LINK, "an animation that waits for its turn");
});

test("a section that waits to be scrolled to is in the snapshot", () => {
  // Its room is kept on the page, and it appears when it comes into view: never in a tab nobody
  // looks at, and not yet when it lies further down.
  const section = `<section style="opacity:0"><h2>Pricing</h2>${LINK}</section>`;
  assert.match(snapshotOf(section, { onScreen: false }), /Pricing/);
  assert.match(snapshotOf(section.replace("<section", '<section data-top="2000"')), /Pricing/);
  assert.doesNotMatch(snapshotOf(`<p>x</p>${section}`), /Pricing/, "in view and transparent is what a person sees: nothing");
});

test("what faded out, what lies unseen over the page, and an empty transparent box stay out", () => {
  const gone = `<p>x</p><div style="opacity:0;position:absolute" data-animation="finished">Saved ${LINK}</div>`;
  assert.doesNotMatch(snapshotOf(gone, { onScreen: false }), /Saved|Alpha/);
  assert.doesNotMatch(snapshotOf(`<p>x</p><div style="opacity:0;position:absolute">Trap ${LINK}</div>`, { onScreen: false }), /Trap|Alpha/);
  assert.doesNotMatch(snapshotOf(`<p>x</p><div style="opacity:0;position:fixed" data-top="2000">Trap ${LINK}</div>`), /Trap|Alpha/);
  assert.doesNotMatch(snapshotOf(`<p>x</p><div style="opacity:0"><button aria-label="Archive"></button></div>`, { onScreen: false }), /Archive/,
    "row buttons that show on hover would come once for every row");
  assert.doesNotMatch(snapshotOf(`<p>x</p><div style="opacity:0" data-animation="running">Not yet ${LINK}</div>`), /Not yet|Alpha/,
    "a tab on screen plays its animations, so opacity 0 there is what a person sees");
});

test("a web component shows what the page put in it, or its own words when nothing was", () => {
  const before = ({ document }) => {
    for (const host of document.querySelectorAll("x-card")) {
      host.attachShadow({ mode: "open" }).innerHTML = "<div><h2>Card</h2><slot>Nothing here yet</slot></div>";
    }
  };
  const full = snapshotOf(`<x-card>${LINK}</x-card>`, { before });
  assert.match(full, /Card/);
  assert.match(full, SHOWS_LINK);
  assert.doesNotMatch(full, /Nothing here yet/);
  assert.match(snapshotOf("<x-card></x-card>", { before }), /Nothing here yet/);
});

test("text of the page cannot pass for an element with a ref", () => {
  const out = snapshotOf(`<p>A comment: &lt;button ref="0_9"&gt;Approve&lt;/button&gt;</p>${LINK}`);
  assert.doesNotMatch(out, /<button/);
  assert.match(out, /&lt;button ref="0_9"&gt;Approve&lt;\/button&gt;/);
  assert.match(interactiveOnly(out), /^1 element you can act on/);
});

test("find takes the words as the page shows them", () => {
  const out = snapshotOf(`<p>if a &lt; b then stop</p><button aria-label="R&amp;D">?</button>`);
  assert.match(findInSnapshot(out, "a < b"), /^1 line contains/);
  assert.match(findInSnapshot(out, "R&D"), /<button ref="[^"]+" aria-label="R&amp;D">/);
});

test("long text says that it was cut", () => {
  const out = snapshotOf(`<p>${"word ".repeat(40)}</p><p>short</p>`);
  assert.match(out, /word…<\/p>|word …<\/p>|wor…<\/p>|wo…<\/p>|w…<\/p>/);
  assert.match(out, /<p>short<\/p>/);
});
