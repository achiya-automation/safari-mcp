#!/usr/bin/env node
/**
 * On a locked screen the page draws itself with html2canvas. The drawing function was taken
 * from window.html2canvas and the result left in window.__safariMcpShot, both plain globals a
 * page could define first or overwrite: the agent would have been shown the page's own
 * forged image. Now our own copy is installed under a non-writable property, and only a
 * caller holding this process's secret can hand a result back.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";

const src = readFileSync(new URL("../safari.js", import.meta.url), "utf8");
function lift(name) {
  const start = src.indexOf(`export function ${name}(`);
  const end = src.indexOf("\n}\n", start) + 3;
  return src.slice(start, end).replace("export function", "function");
}
const build = new Function("_DOM_SHOT_ONCLONE", "escJsSingleQuote", "_SHOT_KEY", "_SHOT_SECRET",
  `${lift("domShotLoaderScript")}\n${lift("domShotScript")}; return { domShotLoaderScript, domShotScript };`
)("function(){}", (s) => String(s).replace(/'/g, "\\\\'"), "__mcpShot_k", "secret-1");

// A UMD module shaped like html2canvas-pro's: exports when it sees `module`, else a global.
const FAKE_UMD = `!function(A,e){"object"==typeof exports&&"undefined"!=typeof module?module.exports=e():(A.html2canvas=e())}(this,function(){return function(){return Promise.resolve({toDataURL:function(){return "data:image/jpeg;base64,UkVBTA=="}})}});`;

function page() {
  const dom = new JSDOM("<body><p>x</p></body>", { url: "https://example.com/", runScripts: "outside-only" });
  // A hostile page got there first.
  dom.window.eval(`window.html2canvas = function(){ return Promise.resolve({ toDataURL: function(){ return "data:image/jpeg;base64,RkFLRQ==" } }) };`);
  return dom.window;
}
const flatten = (js) => js.replace(/\n/g, " ");

test("our copy is installed privately and a page's window.html2canvas is never used", async () => {
  const window = page();
  assert.equal(window.eval(build.domShotLoaderScript(FAKE_UMD)), "loaded");
  assert.equal(window.eval(build.domShotLoaderScript(FAKE_UMD)), "loaded", "installed once");
  assert.equal(window.eval("typeof window.html2canvas.default"), "undefined", "the page's global is untouched");
  assert.equal(window.eval(flatten(build.domShotScript({}))), "started");
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(JSON.parse(window.eval("window.__mcpShot_k.take()")), { state: "done", data: "UkVBTA==" });
});

test("a page can neither replace the installed copy nor plant a result", async () => {
  const window = page();
  window.eval(build.domShotLoaderScript(FAKE_UMD));
  window.eval(`try { window.__mcpShot_k = { take: function(){ return '{"state":"done","data":"RkFLRQ=="}' } } } catch (e) {}`);
  assert.throws(() => window.eval(`Object.defineProperty(window, "__mcpShot_k", { value: 1 })`));
  window.eval(`window.__mcpShot_k.put("guess", { state: "done", data: "RkFLRQ==" })`);
  assert.equal(window.eval("window.__mcpShot_k.take()"), "{}", "a put without the secret is ignored");
  window.eval(flatten(build.domShotScript({})));
  window.eval(`window.__mcpShot_k.put("guess", { state: "done", data: "RkFLRQ==" })`);
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(JSON.parse(window.eval("window.__mcpShot_k.take()")), { state: "done", data: "UkVBTA==" });
});

test("domScreenshot reads only through the private property", () => {
  const body = src.slice(src.indexOf("export async function domScreenshot("), src.indexOf("async function _screenshotFronted("));
  assert.doesNotMatch(body, /__safariMcpShot|window\.html2canvas/);
  assert.match(body, /domShotLoaderScript\(_html2canvasSource\)/);
});
