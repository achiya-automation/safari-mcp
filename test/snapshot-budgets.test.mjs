#!/usr/bin/env node
/**
 * The snapshot walk stopped at 20 levels of any element and at 800 visited elements. On
 * GitHub the README and file list sit some 30 bare <div>s deep and came back empty; the
 * Wikipedia article ended a third of the way in. Depth now counts only elements written
 * out, the budgets match what the server can cut and filter, and a cut walk says so.
 * Runs the extension's own snapshot page function under jsdom.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";

const SOURCE = readFileSync(new URL("../extension/background.js", import.meta.url), "utf8");

function pageFunction() {
  const caseAt = SOURCE.indexOf('case "snapshot":');
  const begin = SOURCE.indexOf("(rootSelector, snapshotGen) => {", caseAt);
  const end = SOURCE.indexOf("}, [payload.selector || null", begin);
  assert.ok(caseAt >= 0 && begin > caseAt && end > begin);
  return SOURCE.slice(begin, end + 1);
}

function snapshotOf(body, url = "http://127.0.0.1/wiki/Page") {
  const dom = new JSDOM(`<body>${body}</body>`, { url, runScripts: "outside-only", pretendToBeVisual: true });
  dom.window.Element.prototype.getBoundingClientRect = () => ({ left: 0, top: 0, right: 40, bottom: 20, width: 40, height: 20 });
  return String(dom.window.eval(`(${pageFunction()})(null, 0)`));
}

test("content 30 bare <div>s deep is in the snapshot (GitHub README)", () => {
  const out = snapshotOf(`${"<div>".repeat(30)}<p>README body</p><button>Code</button>${"</div>".repeat(30)}`);
  assert.match(out, /README body/);
  assert.match(out, /<button ref="[^"]+">Code<\/button>/);
  assert.doesNotMatch(out, /Snapshot incomplete/);
});

test("a page with 1,500 paragraphs is walked to the end (Wikipedia)", () => {
  const paras = Array.from({ length: 1500 }, (_, i) => `<p>para ${i}</p>`).join("");
  const out = snapshotOf(paras);
  assert.match(out, /para 1499/);
  assert.doesNotMatch(out, /Snapshot incomplete/);
});

test("a walk cut by depth says so first, where the server's cut cannot remove it", () => {
  const out = snapshotOf(`${"<section>".repeat(50)}<p>too deep</p>${"</section>".repeat(50)}`);
  assert.doesNotMatch(out, /too deep/);
  assert.match(out, /^\[Snapshot incomplete: \d+ element\(s\) nested deeper than 40 levels left out\./);
});

test("an image shows its alt text; one with nothing to say is left out", () => {
  const out = snapshotOf(`<p>x</p><img src="a.png" alt="Revenue chart for 2026 ${"x".repeat(100)}"><img src="b.png">`);
  assert.match(out, /<img alt="Revenue chart for 2026 x+"\/>/);
  assert.equal((out.match(/alt="([^"]*)"/) || [])[1].length, 80);
  assert.equal((out.match(/<img/g) || []).length, 1);
});

test("a link to a place on this page is written as its fragment", () => {
  const out = snapshotOf(`<a href="#cite_note-12">[12]</a><a href="/wiki/Other#History">other</a><a href="/wiki/Page?x=1#y">q</a>`);
  assert.match(out, /href="#cite_note-12"/);
  assert.match(out, /href="\/wiki\/Other#History"/);
  assert.match(out, /href="\/wiki\/Page\?x=1#y"/, "a different query is a different page");
});
