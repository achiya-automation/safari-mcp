#!/usr/bin/env node
/**
 * Unit tests for _buildEvalExpr and _buildSyncEvalJs — the pure (no-Safari) wrapper builders
 * behind safari_evaluate's AppleScript engine. Locks the async-detection + return-injection
 * behavior, the regex gap the sync wrapper compensates for (the 2026-06-18 #2 fix), and that
 * neither wrapper ever runs a script a second time.
 *
 * Run:  node --test test/evaluate-wrapping.test.mjs
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import vm from "node:vm";
import { _buildEvalExpr, _buildSyncEvalJs, _exactEvalExpr } from "../safari.js";
import { newMark, runnableScript, thrownBy } from "../src/script-repair.js";

test("IIFE scripts pass through unchanged (sync)", () => {
  const r = _buildEvalExpr("(function(){return 1})()");
  assert.equal(r.isAsync, false);
  assert.equal(r.expr, "(function(){return 1})()");
});

test("a bare simple expression is used as-is (sync)", () => {
  const r = _buildEvalExpr("document.title");
  assert.equal(r.isAsync, false);
  assert.equal(r.expr, "document.title");
});

test("await marks the script async and wraps it in an async IIFE", () => {
  const r = _buildEvalExpr('await fetch("/x")');
  assert.equal(r.isAsync, true);
  assert.match(r.expr, /async function/);
});

test(".then() marks the script async", () => {
  const r = _buildEvalExpr("p.then(function(x){return x})");
  assert.equal(r.isAsync, true);
});

test("an un-awaited fetch is NOT async (fire-and-forget, returns undefined)", () => {
  const r = _buildEvalExpr('fetch("/x")');
  assert.equal(r.isAsync, false);
});

test("multi-statement script gets `return` prepended on the last value line", () => {
  const r = _buildEvalExpr("var x = 2;\nx + 1");
  assert.equal(r.isAsync, false);
  assert.match(r.expr, /return x \+ 1/);
  assert.match(r.expr, /^\(function\(\)\{/);
});

test("REGEX GAP: an async IIFE with no inner await is classified sync — the sync wrapper awaits its value (#2)", () => {
  const r = _buildEvalExpr("(async function(){ return 1 })()");
  // The static sniff can't see that this resolves to a Promise, so isAsync is false.
  // _buildSyncEvalJs sees the thenable at runtime and awaits it into a slot.
  assert.equal(r.isAsync, false);
  assert.equal(r.expr, "(async function(){ return 1 })()");
});

/** A page for the wrapper: `posts` counts the script's side effects. */
function page(extra = {}) {
  const posts = [];
  const ctx = vm.createContext({ __post: () => posts.push(1), ...extra });
  ctx.window = ctx;
  return { posts, ctx, run: (js) => vm.runInContext(js, ctx) };
}

test("a thenable value is awaited in place — the script is not evaluated a second time", async () => {
  // The old evaluate() saw "[object Promise]" come back and ran the whole script again
  // through the async poller: a fire-and-forget POST went out twice.
  const { expr } = _buildEvalExpr("(async function(){ __post(); return 1 })()");
  const p = page();
  assert.equal(p.run(_buildSyncEvalJs(expr, "window.__mcpEval_t")), "__MCP_EVAL_PENDING__");
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(p.ctx.__mcpEval_t.done, true);
  assert.equal(p.ctx.__mcpEval_t.val, "1");
  assert.equal(p.posts.length, 1);
});

test("a plain value still comes straight back from the sync wrapper", () => {
  const { expr } = _buildEvalExpr("__post();\n6 * 7");
  const p = page();
  assert.equal(p.run(_buildSyncEvalJs(expr, "window.__mcpEval_t")), 42);
  assert.equal(p.posts.length, 1);
});

test("a multi-statement script that throws is reported, not run again as a plain body", () => {
  // The eval fallback re-ran the body on ANY error, meant only for a CSP that refuses eval.
  const { expr } = _buildEvalExpr('__post();\nthrow new Error("boom")');
  const p = page();
  assert.equal(p.run(_buildSyncEvalJs(expr, "window.__mcpEval_t")), "Error: boom");
  assert.equal(p.posts.length, 1);
});

test("where the page refuses eval, the plain body is the fallback — and runs once", () => {
  const { expr } = _buildEvalExpr("__post();\nvar x = 1");
  const p = page({ eval: () => { throw new EvalError("Refused to evaluate a string as JavaScript because 'unsafe-eval'"); } });
  p.run(_buildSyncEvalJs(expr, "window.__mcpEval_t"));
  assert.equal(p.posts.length, 1);
});

// What runJS does to a page script on its way through AppleScript: everything on one line.
const oneLine = (js) => js.replace(/^\s*\/\/[^\n]*$/gm, "").replace(/[\n\t]/g, " ").replace(/\r/g, "");

/** An agent's script as safari_evaluate sends it through AppleScript, with its answer once it has settled. */
async function asAnAgentWrites(script, extra = {}) {
  const mark = newMark();
  const p = page(extra);
  const now = p.run(oneLine(_buildSyncEvalJs(_exactEvalExpr(runnableScript(script)), "window.__mcpEval_t", mark)));
  if (now !== "__MCP_EVAL_PENDING__") return { ...p, value: now, thrown: thrownBy(now, mark) };
  await new Promise((resolve) => setTimeout(resolve, 0));
  const { val, err } = p.ctx.__mcpEval_t;
  return { ...p, value: val, thrown: err === undefined ? null : thrownBy(err, mark) };
}

test("a script keeps its lines through AppleScript: a // comment and a missing semicolon no longer lose it", async () => {
  // On one line the comment took the rest of the script with it, and two statements that only a line break kept apart
  // did not parse. AppleScript answers both with an empty value, which read as "no return value".
  const commented = await asAnAgentWrites("var a = 2; // the first\nvar b = 3\na * b");
  assert.equal(commented.value, 6);
  const returned = await asAnAgentWrites("const a = 2 // the first\n__post()\nreturn a + 1");
  assert.equal(returned.value, "3");
  assert.equal(returned.posts.length, 1);
});

test("what a script threw through AppleScript is told apart from a value, with its name", async () => {
  assert.deepEqual((await asAnAgentWrites("missing.value")).thrown, { name: "ReferenceError", message: "missing is not defined" });
  assert.deepEqual((await asAnAgentWrites("await Promise.reject(new RangeError('too far'))")).thrown, { name: "RangeError", message: "too far" });
  assert.equal((await asAnAgentWrites("document.title )")).thrown.name, "SyntaxError");
  const text = await asAnAgentWrites("'Error: card declined'");
  assert.deepEqual([text.value, text.thrown], ["Error: card declined", null]);
  assert.equal((await asAnAgentWrites("({ a: 1 })")).value, '{"a":1}', "an object arrives as JSON, as it does through the extension");
});

test("where the page refuses eval, a script that reads the same on one line still runs, once, and any other says so", async () => {
  const refused = { eval: () => { throw new EvalError("Refused to evaluate a string as JavaScript because 'unsafe-eval'"); } };
  const plain = await asAnAgentWrites("__post();\nvar x = 41;\nx + 1", refused);
  assert.equal(plain.value, 42);
  assert.equal(plain.posts.length, 1);
  const broken = await asAnAgentWrites("__post() // the first\nvar x = 1\nx", refused);
  assert.equal(broken.value, "__MCP_EVAL_REFUSED__");
  assert.equal(broken.posts.length, 0, "nothing ran");
});
