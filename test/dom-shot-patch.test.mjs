#!/usr/bin/env node
/**
 * html2canvas-pro copies the computed style of everything inside a web component, walking
 * item(length-1..0), and drops the CSS custom properties only after reading each name. WebKit
 * finds a custom property's name by a linear search, so on a page with thousands of design
 * tokens every element cost O(n²): GitHub's repository page (2,579 names, ~2,200 of them custom
 * properties) took 336 s to copy, with the page frozen. safari.js patches that walk to read the
 * standard names once and reuse them. These tests pin the patch to the installed html2canvas-pro
 * and check that the copy it makes is the same one.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { JSDOM } from "jsdom";

const src = readFileSync(new URL("../safari.js", import.meta.url), "utf8");
function lift(name) {
  const start = src.indexOf(`export function ${name}(`);
  assert.ok(start >= 0, `${name} not found in safari.js`);
  return src.slice(start, src.indexOf("\n}\n", start) + 3).replace("export function", "function");
}
const namesAt = src.indexOf("const _H2C_STYLE_NAMES =");
assert.ok(namesAt >= 0, "_H2C_STYLE_NAMES not found in safari.js");
const { patchHtml2canvasSource, domShotLoaderScript } = new Function("_SHOT_KEY", "_SHOT_SECRET",
  `${src.slice(namesAt, src.indexOf("\nexport function patchHtml2canvasSource(", namesAt))}\n` +
  `${lift("patchHtml2canvasSource")}\n${lift("domShotLoaderScript")}\nreturn { patchHtml2canvasSource, domShotLoaderScript };`,
)("__mcpShot_t", "secret-t");

const require = createRequire(import.meta.url);
const library = () => readFileSync(join(dirname(require.resolve("html2canvas-pro")), "html2canvas-pro.min.js"), "utf8");
const WALK = /for\(let (\w+)=(\w+)\.length-1;\1>=0;\1--\)\{let (\w+)=\2\.item\(\1\);/g;

test("the installed html2canvas-pro is patched once, where it copies a computed style, and still loads", () => {
  const lib = library();
  const { source, patched } = patchHtml2canvasSource(lib);
  assert.equal(patched, true, "html2canvas-pro changed its style copy: check the patch in safari.js against the new walk");
  assert.doesNotMatch(source, WALK, "the walk is replaced");
  // Dropping the custom properties from the walk changes nothing only because this copy skips
  // them itself, right after reading each name.
  const at = lib.search(WALK);
  assert.match(lib.slice(at, at + 160), /let (\w+)=\w+\.item\(\w+\);if\(\w+\.indexOf\(\1\)===-1&&!\1\.startsWith\(`--`\)\)/);
  const window = new JSDOM("<body><p>x</p></body>", { url: "https://example.com/", runScripts: "outside-only" }).window;
  assert.equal(window.eval(domShotLoaderScript(source)), "loaded");
  assert.equal(window.eval("typeof window.__mcpShot_t.draw"), "function");
});

test("a library whose walk is missing or not alone is loaded as it is", () => {
  const one = "for(let t=e.length-1;t>=0;t--){let r=e.item(t);";
  assert.deepEqual(patchHtml2canvasSource("var x=1;"), { source: "var x=1;", patched: false });
  assert.deepEqual(patchHtml2canvasSource(one + "}" + one + "}"), { source: one + "}" + one + "}", patched: false });
});

test("domScreenshot loads the patched library and says when the patch no longer applies", () => {
  const body = src.slice(src.indexOf("export async function domScreenshot("), src.indexOf("async function _screenshotFronted("));
  assert.match(body, /patchHtml2canvasSource\(await readFile\(join\(dist, "html2canvas-pro\.min\.js"\), "utf8"\)\)/);
  assert.match(body, /if \(!patched\) console\.error\(/);
});

// The walk as html2canvas-pro 2.6.6 has it, in a stand-in library small enough to run here.
const COPY = "var copy=(e)=>{let n=[];for(let t=e.length-1;t>=0;t--){let r=e.item(t);if(!r.startsWith(`--`))n.push(r)}return n};";
const fresh = (patch) => new Function(`${patch ? patchHtml2canvasSource(COPY).source : COPY}; return copy;`)();
function style(names) {
  const s = { reads: 0, length: names.length, item: (i) => { s.reads++; return names[i]; } };
  return s;
}
const STANDARD = [...Array.from({ length: 380 }, (_, i) => `prop-${i}`), "-webkit-mask-image", "-webkit-text-stroke"];
const custom = (n, tag) => Array.from({ length: n }, (_, i) => `--${tag}-${i}`);

test("the patched copy gives the same properties, reading the standard names once per page", () => {
  const plain = fresh(false), patched = fresh(true);
  const first = [...STANDARD, ...custom(2200, "a")];
  const a = style(first);
  assert.deepEqual(patched(a), plain(style(first)));
  assert.equal(a.reads, STANDARD.length + 1, "read up to the first custom property, no further");
  const second = [...STANDARD, ...custom(1800, "b")];
  const b = style(second);
  assert.deepEqual(patched(b), plain(style(second)));
  assert.equal(b.reads, 0, "the standard names are reused");
  const plainReads = style(second);
  plain(plainReads);
  assert.equal(plainReads.reads, second.length, "unpatched, every name is read, each one a linear search in WebKit");
});

test("a short style is walked whole, and so is every style when the custom properties come first", () => {
  const patched = fresh(true), plain = fresh(false);
  const short = [...STANDARD.slice(0, 100), "--x", "--y"];
  const s = style(short);
  assert.deepEqual(patched(s), plain(style(short)));
  assert.equal(s.reads, short.length);
  const reversed = fresh(true);
  const order = [...custom(600, "c"), ...STANDARD];
  for (let k = 0; k < 2; k++) {
    const r = style(order);
    assert.deepEqual(reversed(r), plain(style(order)));
    assert.ok(r.reads >= order.length, "another order of names gets the full walk");
  }
});
