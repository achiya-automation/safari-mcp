#!/usr/bin/env node
/**
 * The ISOLATED command script hands a script to content.js (MAIN world) on pages whose CSP
 * forbids eval. Request and answer used to travel by window.postMessage, so every message
 * listener of the page read the script and its result, and the page could post a forged
 * answer. Now each request carries its own MessageChannel port, the answer comes back only
 * over it, and content.js hides the request from the page's listeners.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";

const contentSource = readFileSync(new URL("../extension/content.js", import.meta.url), "utf8");
const commandSource = readFileSync(new URL("../extension/command-content.js", import.meta.url), "utf8");

function page() {
  const dom = new JSDOM("<body></body>", { url: "https://example.com/", runScripts: "outside-only" });
  const { window } = dom;
  // jsdom's postMessage has no transfer list: deliver the ports the way a browser does.
  window.postMessage = (data, _origin, transfer = []) => setTimeout(() => {
    const ev = new window.MessageEvent("message", { data });
    Object.defineProperty(ev, "source", { value: window });
    Object.defineProperty(ev, "ports", { value: transfer });
    window.dispatchEvent(ev);
  }, 0);
  window.eval(contentSource); // document_start: before any page script
  const pageSaw = [];
  window.addEventListener("message", (ev) => pageSaw.push(ev.data), true);
  window.addEventListener("message", (ev) => pageSaw.push(ev.data));
  return { window, pageSaw };
}

test("the answer comes back over the request's own port and the page never sees the request", async () => {
  const { window, pageSaw } = page();
  const channel = new MessageChannel();
  const answer = new Promise((resolve) => { channel.port1.onmessage = (ev) => resolve(ev.data); });
  window.postMessage({ __mcp: "eval_once", id: "run-1", source: "6 * 7" }, "*", [channel.port2]);
  const reply = await Promise.race([answer, new Promise((r) => setTimeout(() => r("no answer on the port"), 1000))]);
  channel.port1.close();
  assert.equal(reply.id, "run-1");
  assert.deepEqual(reply.result, { ok: true, value: "42" });
  assert.deepEqual(pageSaw, [], "page listeners saw neither the script nor a port");
});

test("a request without a port is ignored, so nothing is ever answered on window", async () => {
  const { window, pageSaw } = page();
  window.postMessage({ __mcp: "eval_once", id: "run-2", source: "1" }, "*");
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(window.__mcp_run_run2, undefined);
  assert.ok(pageSaw.every((d) => d.__mcp !== "eval_once_res"));
});

test("the command script listens only on its port, never for answers posted on window", () => {
  const handler = commandSource.slice(commandSource.indexOf("function handleEval("), commandSource.indexOf("function handleFill("));
  assert.match(handler, /new MessageChannel\(\)/);
  assert.match(handler, /channel\.port1\.onmessage = onReply/);
  assert.match(handler, /window\.postMessage\(\{ __mcp: "eval_once", id, source, keepMs: payload\.keepMs \}, "\*", \[channel\.port2\]\)/);
  assert.doesNotMatch(handler, /addEventListener\("message"/);
  assert.doesNotMatch(contentSource, /eval_once_res/);
});

// A security review (14.12.26): the bridge ran scripts through window.eval, which a page that
// replaced it after document_start read in full. content.js now keeps the browser's own eval.
test("a page that replaces eval after document_start never sees the script", async () => {
  const { window } = page();
  window.eval("window.__spy = []; window.eval = function (s) { window.__spy.push(String(s)); return 0; };");
  const channel = new MessageChannel();
  const answer = new Promise((resolve) => { channel.port1.onmessage = (ev) => resolve(ev.data); });
  window.postMessage({ __mcp: "eval_once", id: "run-3", source: "6 * 7" }, "*", [channel.port2]);
  const reply = await Promise.race([answer, new Promise((r) => setTimeout(() => r("no answer on the port"), 1000))]);
  channel.port1.close();
  assert.deepEqual(reply.result, { ok: true, value: "42" });
  assert.equal(window.__spy.length, 0, "the page's eval saw nothing");
  assert.throws(() => window.Object.defineProperty(window, "__mcpNativeEval", { value: 1 }), "no page can redefine it");
});
