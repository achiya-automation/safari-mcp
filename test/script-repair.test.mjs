/**
 * script-repair.js: a script with a `return` or an `await` at its top level runs, a script that already runs is not
 * touched, and what came back is told apart as a value or a thrown error.
 *
 * Of 501 scripts agents sent in four days, 18 failed on one of those two slips, and 25 more came back as the text
 * "Error: ..." marked as a success.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import {
  runnableScript, promiseOf, stayInPage, newMark, markedScript, thrownBy, wasItAValue, scriptThrew, scriptTookTooLong,
} from "../src/script-repair.js";

// What the page's own eval gives for a script, awaited as the extension awaits it. Values cross realms as JSON.
const run = async (source, globals = {}) => {
  const page = vm.createContext({ ...globals });
  const value = await vm.runInContext(`(0, eval)(${JSON.stringify(runnableScript(source))})`, page);
  return [value === undefined ? undefined : JSON.parse(JSON.stringify(value)), page];
};
const valueOf = async (source, globals) => (await run(source, globals))[0];

test("a script that already runs is passed on untouched", () => {
  for (const source of [
    "document.title", "(() => { return 5 })()", "var a = 1; a + 1", "(async () => { await 1; return 2 })()",
    "[1,2].map(x => { return x })", "function f() { return 1 }", "{ a: 1 }", "'use strict'; 5", "",
    "(async () => { await (fetch('/a')); await [1]; })()", "async function go() { await (1) }\ngo()",
    "const o = { await: 1 }; o.await (2)",
  ]) assert.equal(runnableScript(source), source);
});

test("a top-level return gives its value", async () => {
  assert.equal(await valueOf("const a = 2; return a * 2"), 4);
  assert.deepEqual(await valueOf("const a = [1,2];\nif (!a.length) return 'none';\nreturn { n: a.length }"), { n: 2 });
  assert.equal(await valueOf("return 5 // the number\n"), 5);
  assert.equal(await valueOf("if (true) { return 'inside' }\n'after'"), "inside");
});

test("a top-level await runs, and the last expression is the value, as it is for eval", async () => {
  assert.equal(await valueOf("await Promise.resolve(7)"), 7);
  assert.equal(await valueOf("const r = await Promise.resolve(3); r + 1"), 4);
  assert.deepEqual(await valueOf("const r = await Promise.resolve(3);\n({ r })"), { r: 3 });
  assert.equal(await valueOf("await Promise.resolve(1); 'done;'"), "done;");
  assert.equal(await valueOf("const x = await Promise.resolve(`a;b`)\nx.length"), 3);
  assert.equal(await valueOf("const x = await Promise.resolve([3, 4])\nx\n  .map(n => n * 2)\n  .join('-');"), "6-8");
});

// `await (…)()` is a valid script: a call to a function named "await". No page has one.
test("an await that parses as a call is an await", async () => {
  assert.equal(await valueOf("await (async () => 9)()"), 9);
  assert.equal(await valueOf("await (Promise.resolve(2))"), 2);
  assert.equal(await valueOf("const a = await (Promise.resolve(2)); a + 1"), 3);
  assert.equal(await valueOf("await\nPromise.resolve(4)"), 4);
  assert.equal(await valueOf("await `t`"), "t");
});

test("a comment, a string or a pattern with a semicolon in it is not the end of a statement", async () => {
  assert.equal(await valueOf("const a = await Promise.resolve(1); // wait; a.b.c"), undefined, "nothing in the comment runs");
  assert.equal(await valueOf("await 1; 'x' // first; then second"), "x");
  assert.equal(await valueOf("await 1; /* a; b */ 'y' /* c; d */;"), "y");
  assert.equal(await valueOf("const t = await 'a;b}c'; t.split(/[;/]/).length"), 2);
  assert.equal(await valueOf("const n = await 2; `n is ${n}; ${`in${n}`}`"), "n is 2; in2");
});

test("a line that goes on with the one before it is not cut off from it", async () => {
  // Without a semicolon the bracket calls what the line before gave, exactly as it does in a page.
  assert.equal(await valueOf("const add = (n) => (m) => n + m\nconst one = await add(1)\n(5)\nglobalThis.out = one"), 6);
  assert.equal(await valueOf("let n = await 1\n+ 2\nn"), 3);
  await assert.rejects(valueOf("const r = await Promise.resolve(3)\n[1, 2].forEach(String)"), /not a function|undefined|Cannot read/);
});

test("a function at the end is a declaration the lines above use, not the value", async () => {
  const [value, page] = await run("await 1; go(); function go() { globalThis.ran = true }");
  assert.equal(page.ran, true);
  assert.equal(value, undefined);
});

test("each statement runs once", async () => {
  const [value, page] = await run("n.count++; await Promise.resolve(); n.count++; n.count", { n: { count: 0 } });
  assert.equal(page.n.count, 2);
  assert.equal(value, 2);
});

test("a script with no last expression runs and has no value", async () => {
  assert.equal(await valueOf("for (const x of [1]) { await x }"), undefined);
  assert.equal(await valueOf("await 1; if (1) { 2 }"), undefined);
});

test("a function sent on its own is called, as other browser tools do", async () => {
  assert.equal(await valueOf("() => 1 + 1"), 2);
  assert.equal(await valueOf("// the title\nasync () => {\n  return await Promise.resolve('T')\n};\n"), "T");
  assert.equal(await valueOf("function () { return 3 }"), 3);
  assert.equal(runnableScript("(x) => x"), "(x) => x", "nothing to call it with");
  assert.equal(runnableScript("function named() { return 3 }"), "function named() { return 3 }", "a definition for later");
});

test("a real syntax error is left for Safari to name", () => {
  for (const source of ["const a = ;", "return (", "}{", "await", "return const"]) assert.equal(runnableScript(source), source);
});

test("the time a script takes grows with its length, not with the square of it", () => {
  const rows = "{a:1,b:'x;y'},".repeat(700);
  const big = `const d = [${rows}];\n${"d.push({ a: 2 });\n".repeat(40_000)}await 1;\nreturn d.length`; // 730 KB
  const before = process.cpuUsage(); // the processor's time, which other work on this Mac does not add to
  runnableScript(big);
  const ms = process.cpuUsage(before).user / 1000;
  assert.ok(ms < 2000, `${Math.round(ms)} ms`); // 54 ms on an M5 Pro; one more walk per line would take minutes
});

test("promiseOf gives the value of any script", async () => {
  for (const [source, want] of [["1 + 1", 2], ["const a = 2; a * 3", 6], ["return 4", 4], ["const f = () => 5;\nf()", 5], ["await (async () => 6)()", 6], ["window", undefined]]) {
    assert.equal(await vm.runInNewContext(promiseOf(source), { window: undefined }), want, source);
  }
});

test("a script with no word of the page is kept out of the Worker, one that names the page goes as it is", () => {
  assert.equal(stayInPage("document.title"), "document.title");
  for (const source of ["location.href", "fetch('/x').then(r => r.json())", "localStorage.length"]) {
    assert.equal(stayInPage(source), `/*window*/${source}`);
    // The extension's own test for "this script needs the page" (_evalRunner, strategy 3).
    assert.match(stayInPage(source), workerGuard());
  }
});

const background = readFileSync(new URL("../extension/background.js", import.meta.url), "utf8");
function workerGuard() {
  const source = background.match(/if \(\/(\\b\(document\|window\|[^/]+)\/\.test\(script\)\)/)?.[1];
  assert.ok(source, "the extension's guard moved: is the prefix still needed?");
  return new RegExp(source);
}

// ---------- value or thrown ----------

const marked = async (source, globals = {}) => {
  const mark = newMark();
  const reply = await vm.runInNewContext(markedScript(source, mark), globals);
  return { reply, thrown: thrownBy(reply, mark) };
};

test("a marked script gives the value as the extension writes it, and marks only what it threw", async () => {
  assert.deepEqual(await marked("1 + 1"), { reply: "2", thrown: null });
  assert.deepEqual(await marked("({ a: 1 })"), { reply: '{"a":1}', thrown: null });
  assert.deepEqual(await marked("undefined"), { reply: null, thrown: null });
  assert.deepEqual(await marked("'Error: 404 not found'"), { reply: "Error: 404 not found", thrown: null });
  assert.deepEqual((await marked("null.x")).thrown.name, "TypeError");
  assert.deepEqual((await marked("throw 'plain text'")).thrown, { name: "", message: "plain text" });
  assert.deepEqual((await marked("Promise.reject(new RangeError('too far'))")).thrown, { name: "RangeError", message: "too far" });
  assert.equal((await marked("const loop = {}; loop.loop = loop; loop")).thrown.name, "TypeError", "a value that is no JSON");
});

test("a marked script keeps what eval gives: a var it declares is the page's, a statement list has a value", async () => {
  const page = vm.createContext({});
  const mark = newMark();
  assert.equal(await vm.runInContext(markedScript("var kept = 4; kept * 2", mark), page), "8");
  assert.equal(page.kept, 4);
});

// The question is asked of the real runner, cut out of the extension.
test("a page text that starts with \"Error: \" is told apart from a thrown error by the run the page keeps", async () => {
  const start = background.indexOf("async function _evalRunner(");
  const runner = background.slice(start, background.indexOf("\n}\n", start) + 2);
  const page = vm.createContext({ setTimeout: () => 0, Event: class { constructor(type) { this.type = type; } } });
  vm.runInContext("var window = globalThis; var document = { dispatchEvent: () => true, addEventListener() {} };", page);
  const evalRunner = vm.runInContext(`(${runner})`, page);
  let id = 0;
  const evaluate = async (script) => {
    const outcome = await evalRunner(`run${++id}`, script, 30000);
    return outcome.ok ? outcome.value : `Error: ${outcome.error}`;
  };
  for (const [script, answer] of [
    ["'Error: 404 not found'", "value"],
    ["throw new Error('404 not found')", "thrown"],
    ["null.x", "thrown"],
    [`'Error: ' + 'x'.repeat(5000)`, "value"],
  ]) {
    const reply = await evaluate(script);
    assert.match(reply, /^Error: /);
    assert.equal(await evaluate(wasItAValue(reply)), answer, script);
  }
  assert.equal(await evaluate(wasItAValue("Error: a text no run gave")), "thrown", "the page has moved on: a thrown error is the likelier");
});

// ---------- the words ----------

test("a thrown error says what was thrown and that the script ran up to there", () => {
  const error = scriptThrew({ name: "TypeError", message: "undefined is not an object (evaluating 'a.b')" }, "a.b");
  assert.equal(error.message, "The script threw TypeError: undefined is not an object (evaluating 'a.b'). It ran up to there.");
  assert.deepEqual([error.ran, error.code], ["yes", "THREW"]);
  assert.equal(scriptThrew({ message: "Can't find variable: foo" }, "foo").message, "The script threw: Can't find variable: foo. It ran up to there.");
});

test("a script Safari could not read did not run, and the error says so", () => {
  const error = scriptThrew({ message: "Unexpected token ';'" }, "const a = ;");
  assert.equal(error.message, "Safari could not read the script, so nothing ran. Unexpected token ';'.");
  assert.equal(error.ran, "no");
  // Words like the parser's from a script that did run: it ran.
  assert.equal(scriptThrew({ message: "Invalid date" }, "throw new Error('Invalid date')").ran, "yes");
  // JavaScriptCore's own words for scripts no parser takes (jsc of macOS 27).
  for (const [source, message] of [
    ["const a = 1; }{", "Parser error"], ["'abc", "Unexpected EOF"], ["let a = 1; let a = 2", "Cannot declare a let variable twice: 'a'."],
    ["class { }", "Class statements must have a name."], ["function (", "Function statements must have a name."],
    ["var 1a", "No identifiers allowed directly after numeric literal"], ["break", "'break' is only valid inside a switch or loop statement."],
    ["1 = 2", "Left side of assignment is not a reference."], ["/(/", "Invalid regular expression: missing )"],
    ["#x", "Bare private name can only be used as the left-hand side of an `in` expression."], ["super()", "super is not valid in this context."],
    ["\\u0", "Incomplete unicode escape in identifier: '\\u0'"], ["'use strict'; 010", "Decimal integer literals with a leading zero are forbidden in strict mode"],
    ["function f(a, ...b, c) {}", "Unexpected token ','. Rest parameter should be the last parameter in a function declaration."],
  ]) assert.equal(scriptThrew({ message }, runnableScript(source)).code, "SYNTAX", `${source}: ${message}`);
});

test("a script that ran out of time says how to do it right", () => {
  const says = "evaluate: the page gave no result within 25s. The script was started at most once and may still be running there; it was not run again - check the page before retrying.";
  assert.ok(background.includes("the page gave no result within "), "the extension's words changed: update scriptTookTooLong");
  const error = scriptTookTooLong(new Error(`safari_evaluate: ${says}`));
  assert.match(error.message, /^The script gave no result in 25 s\. It may still be running/);
  // The example is right as it stands: it starts the work, gives a value at once, and leaves the result on window.
  const example = error.message.match(/return at once, (.+? 1), and then wait/)[1];
  assert.equal(runnableScript(example), example);
  assert.match(error.message, /\{do:"wait", js:"window\.done"\}/);
  assert.doesNotMatch(error.message, /extension|safari_evaluate/);
  assert.equal(error.ran, "maybe");
  assert.match(scriptTookTooLong(new Error("safari_evaluate: async script did not settle within 35s")).message, /in 35 s/);
  assert.ok(background.includes("s and has not begun the script "), "the extension's words changed: update scriptTookTooLong");
  const silent = scriptTookTooLong(new Error("safari_evaluate: evaluate: the page gave no result within 25s and has not begun the script (the page is not answering)."));
  assert.match(silent.message, /^Nothing ran\. The page gave no answer for 25 s: it is stuck, a dialog of its own \(confirm, alert, prompt\) is open, or this Mac is very busy\. The script will not run later either, so you can send it again\. /);
  assert.deepEqual([silent.code, silent.ran], ["BUSY", "no"]);
  const other = new Error("Extension not connected");
  assert.equal(scriptTookTooLong(other), other);
});
