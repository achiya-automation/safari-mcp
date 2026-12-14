#!/usr/bin/env node
/**
 * A screenshot drawn by the page (locked screen) read the styles and measured the words of the
 * whole page, even for one screen: 19 s for one screen of a long Wikipedia article in WebKit,
 * 13 s of it spent on parts never drawn, with the page frozen. The onclone fix now sets
 * visibility:hidden on every subtree of html2canvas's copy that paints nothing within 256px of
 * the drawn area, so html2canvas skips it unread. These tests run the fix on a page whose boxes
 * are given, and check what is hidden and what is left alone.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";

const src = readFileSync(new URL("../safari.js", import.meta.url), "utf8");
const start = src.indexOf("function _domShotOnclone(doc, ref, area) {");
assert.ok(start >= 0, "_domShotOnclone not found in safari.js");
const fix = new Function(`return (${src.slice(start, src.indexOf("\n}\n", start) + 2)})`)();

// Each box in page coordinates: [x, y, width, height]. An element not listed has no box, as
// with display:none.
const BOXES = {
  body: [0, 0, 1200, 6000], top: [0, 0, 1200, 60], logo: [0, 0, 100, 60], main: [0, 60, 1200, 5900],
  near: [0, 700, 1200, 200], "near-p": [0, 700, 1200, 40],
  edge: [0, 1000, 1200, 50], below: [0, 1100, 1200, 50],
  far: [0, 3000, 1200, 400], "far-p": [0, 3000, 1200, 40], "far-span": [10, 3005, 50, 20], "far-note": [0, 5000, 1200, 30],
  holder: [0, 4000, 1200, 100], popup: [0, 100, 300, 200],
  wide: [1500, 100, 100, 40], offside: [1500, 200, 100, 40], spill: [0, 2500, 1200, 20],
  icon: [10, 10, 20, 20], "icon-path": [0, 3000, 10, 10], "far-icon": [0, 3500, 20, 20], "far-icon-g": [0, 3500, 20, 20],
};
// What overflows its box: text running past a fixed width or height.
const OVERFLOW = { wide: { scrollWidth: 400, clientWidth: 100 }, spill: { scrollHeight: 300, clientHeight: 20 } };

function page({ scrollY = 0 } = {}) {
  const { window } = new JSDOM(`<body id="body">
    <header id="top"><a id="logo">logo</a></header>
    <main id="main">
      <svg id="icon"><path id="icon-path"/></svg>
      <section id="near"><p id="near-p">near</p></section>
      <div id="edge">edge</div><div id="below">below</div>
      <section id="far"><p id="far-p"><span id="far-span">far</span></p><div id="far-note">note</div></section>
      <div id="holder"><div id="popup">popup</div></div>
      <div id="wide">wide</div><div id="offside">offside</div><div id="spill">spill</div>
      <svg id="far-icon"><g id="far-icon-g"/></svg>
      <div id="none" style="display:none"><p id="none-p">none</p></div>
    </main></body>`, { url: "https://example.com/" });
  Object.defineProperty(window, "scrollY", { value: scrollY });
  window.Element.prototype.getBoundingClientRect = function () {
    const [x, y, w, h] = BOXES[this.id] || [0, 0, 0, 0];
    const left = x - window.scrollX, top = y - window.scrollY;
    return BOXES[this.id] ? { x: left, y: top, left, top, width: w, height: h, right: left + w, bottom: top + h }
      : { x: 0, y: 0, left: 0, top: 0, width: 0, height: 0, right: 0, bottom: 0 };
  };
  for (const [id, sizes] of Object.entries(OVERFLOW)) {
    for (const [k, v] of Object.entries(sizes)) Object.defineProperty(window.document.getElementById(id), k, { value: v });
  }
  return window.document;
}
const hidden = (doc, id) => {
  const s = doc.getElementById(id).style;
  return s.getPropertyValue("visibility") === "hidden" && s.getPropertyPriority("visibility") === "important";
};
const touched = (doc, id) => doc.getElementById(id).style.getPropertyValue("visibility") !== "";
const VIEWPORT = { x: 0, y: 0, width: 1200, height: 800 };

test("one screen: what paints within 256px of it is drawn, and each subtree beyond is hidden at its top", async () => {
  const doc = page();
  await fix(doc, doc.documentElement, VIEWPORT);
  for (const id of ["body", "top", "logo", "main", "near", "near-p", "edge", "icon"]) assert.equal(touched(doc, id), false, `${id} is drawn`);
  for (const id of ["below", "far", "offside", "spill", "far-icon"]) assert.ok(hidden(doc, id), `${id} is hidden`);
  for (const id of ["far-p", "far-span", "far-note", "far-icon-g"]) assert.equal(touched(doc, id), false, `${id} is hidden with its parent, not on its own`);
});

test("an element far away is kept for what it holds or spills into the area", async () => {
  const doc = page();
  await fix(doc, doc.documentElement, VIEWPORT);
  assert.equal(touched(doc, "holder"), false, "a parent below is kept for its positioned child on screen");
  assert.equal(touched(doc, "popup"), false);
  assert.equal(touched(doc, "wide"), false, "text running past its box toward the area keeps it");
  assert.ok(hidden(doc, "offside"), "the same box without the overflow is hidden");
});

test("an <svg> is kept or hidden whole, and an element with no box is left alone", async () => {
  const doc = page();
  await fix(doc, doc.documentElement, VIEWPORT);
  assert.equal(touched(doc, "icon-path"), false, "a part of a drawn icon is never hidden on its own");
  assert.equal(touched(doc, "none"), false);
  assert.equal(touched(doc, "none-p"), false);
});

test("a scrolled screen counts from the page's own scroll position", async () => {
  const doc = page({ scrollY: 2900 });
  await fix(doc, doc.documentElement, { x: 0, y: 2900, width: 1200, height: 800 });
  for (const id of ["far", "far-p", "far-span", "spill"]) assert.equal(touched(doc, id), false, `${id} is drawn`);
  for (const id of ["top", "near", "edge", "far-note"]) assert.ok(hidden(doc, id), `${id} is hidden`);
});

test("one element: only its own subtree is judged, against its own box", async () => {
  const doc = page();
  await fix(doc, doc.getElementById("far"), null);
  assert.equal(touched(doc, "far-p"), false);
  assert.ok(hidden(doc, "far-note"), "a part of it 1600px below its box is hidden");
  for (const id of ["top", "near", "below", "far"]) assert.equal(touched(doc, id), false, `${id} is outside the element and left alone`);
});
