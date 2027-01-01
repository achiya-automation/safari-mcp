#!/usr/bin/env node
/**
 * No tool argument may leave its string in a script safari.js builds.
 *
 * run_script hands each step's `args` straight to a safari.js function, with no schema in between,
 * and those functions write the values into `do JavaScript` and AppleScript source. An agent copies
 * such values from pages, so one that closes its literal runs as code. Sixteen of them were closed
 * one by one on 2026-10-10 and others stayed open, so this looks at all of them: it loads the whole
 * of safari.js with every way out of the process replaced, calls each function that takes an object
 * of arguments, and gives each argument in turn a value that holds an `@`. No script may have an `@`
 * outside a string, so a value that got out leaves a script that cannot be parsed, wherever in it
 * the value landed and whether or not that part would have run.
 *
 * Run:  node --test test/argument-injection.test.mjs
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { randomBytes, randomUUID } from "node:crypto";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import * as validators from "../injected-validators.js";
import * as escapes from "../injected-escape.js";
import * as fields from "../sensitive-fields.js";

const file = new URL("../safari.js", import.meta.url);
const source = readFileSync(file, "utf8");

// Bare, after a closing quote of either kind, after the backslash that defeats an escape of the quote
// alone, and behind a line separator: JSON.stringify leaves that one in its string, and the step that
// puts a script on one line took what follows it for a comment, with the quote that closes the string.
const HOSTILE = ["0 @", "'@", "\\'@", '"@', '\\"@', "\u2028//@", "\u2029//@"];

// The two arguments that are a script, or a list of them, by definition.
const IS_CODE = new Set(["evaluate.script", "runScript.steps"]);

// Arguments that hold their values deeper than a plain string.
const SHAPES = {
  fields: (v) => [{ selector: v, value: v }],
  response: (v) => ({ status: v, body: v, contentType: v }),
  state: (v) => ({ cookies: v, localStorage: { [v]: v }, sessionStorage: { [v]: v } }),
  properties: (v) => [v],
  modifiers: (v) => [v],
};
const shaped = (param, value) => (SHAPES[param] ? SHAPES[param](value) : value);
// A limit of "7" written behind the clock is a limit in the far future, so the limits are numbers.
const harmless = (param) => (param === "modifiers" ? ["cmd"] : /timeout/i.test(param) ? 7 : shaped(param, "7"));

// What a page may answer, for the functions that read one script's answer to build the next.
const ANSWERS = ["ok", '{"id":"mcp1","tag":"DIV","kind":"value","next":"a","caret":1,"x":1,"y":1}'];

const AsyncFunction = (async () => {}).constructor;
const parses = (script) => {
  for (const body of [script, `return (${script}\n)`]) {
    try { new AsyncFunction(body); return true; } catch { /* a statement list or an expression */ }
  }
  return false;
};
// The library that draws a picture is half a megabyte, goes out with every picture, and is the same each time: read once.
const readOnce = new Map();
const gotOut = (kind, script) => {
  if (readOnce.has(script)) return readOnce.get(script);
  const out = kind === "page" ? !parses(script) : script.replace(/"(?:[^"\\]|\\[^])*"/g, "").includes("@");
  if (script.length > 100_000) readOnce.set(script, out);
  return out;
};

// Every function whose first parameter is an object of arguments, with their names.
const TOOLS = [...source.matchAll(/^(?:export )?async function (\w+)\(\{([^}]*)\}/gm)].map(([, name, params]) => ({
  name,
  params: params.split(",").map((p) => p.trim().match(/^\w*/)[0]).filter((p) => p && !p.startsWith("_")),
}));
// And the ones that take a URL as it is.
const TAKE_URL = ["navigate", "navigateAndRead", "newTab"];

let taken = [];
let answer = "";
let clock = 0;

// The functions that carry a script out of safari.js, and those that wait for Safari, replaced by
// ones that keep the script. Of two functions with one name in a function body, the later counts.
const REPLACED = `
  const asThePageGetsIt = (js) => _doJSLiteral(js).replace(/\\\\([^])/g, "$1");
  async function runJS(js) { return take("page", asThePageGetsIt(js)); }
  async function runJSLarge(js) { return take("page", asThePageGetsIt(js)); }
  async function _inTab(tab, js, { then } = {}) {
    if (then) take("applescript", then("tab 1 of window id 1"));
    return take("page", asThePageGetsIt(js));
  }
  async function osascript(script) { return take("applescript", script); }
  async function osascriptFast(script) { return take("applescript", script); }
  async function _withTargetTabFronted(fn) { return fn(); }
  async function _sessionTab() { return { idx: 1 }; }
  async function _getSafariWindowGeometry() { return { windowId: 1, x: 0, y: 0, width: 1000, height: 800 }; }
  async function ensureHelpers() {}
  async function assertScreenUnlocked() {}
  async function refreshTargetWindow() {}
  function getTargetWindowRef() { return "window id 1"; }
  function startHelper() {}
`;

const child = () => {
  const stream = { on() {}, write() {}, end() {} };
  return { on: (event, done) => { if (event !== "error") setImmediate(done, 0); }, unref() {}, kill() {}, stdin: stream, stdout: stream, stderr: stream };
};
const world = {
  ...validators, ...escapes, ...fields,
  take: (kind, script) => { taken.push([kind, String(script)]); return typeof answer === "function" ? answer(String(script)) : answer; },
  // Nothing here starts a process or writes a file.
  execFile: child, spawn: child, spawnSync: () => ({ stdout: "", status: 0 }), promisify: () => async () => ({ stdout: "", stderr: "" }),
  readFile: async () => Buffer.from("x"), writeFile: async () => {}, unlink: async () => {}, appendFile: async () => {}, mkdir: async () => {},
  existsSync: () => true, readFileSync, realpathSync: (p) => p, statSync: () => ({ size: 1, isFile: () => true, isDirectory: () => false }),
  openSync: () => 0, readSync: () => 0, closeSync() {},
  tmpdir, homedir, join, dirname, basename, resolvePath: resolve, fileURLToPath, createRequire, randomBytes, randomUUID,
  currentSessionId: () => "test", allowUserTabs: () => false,
  process: { env: {}, on() {}, pid: 1, ppid: 1, platform: "darwin", argv: [], execPath: process.execPath, versions: process.versions },
  console: { log() {}, warn() {}, error() {} },
  // A wait ends at once, and each look at the clock is three seconds later, so a poll soon gives up.
  setTimeout: (done) => setImmediate(done), clearTimeout() {}, setInterval: () => ({ unref() {} }), clearInterval() {},
  Date: class extends Date { static now() { return (clock += 3000); } },
};
const names = [...TOOLS.map((t) => t.name), ...TAKE_URL, "_pinWindowFromLocus", "nativeClick"];
const safari = new Function(...Object.keys(world), `${source
  .replace(/^import [^;]*;\n/gm, "")
  .replace(/^export \{[^}]*\};\n/gm, "")
  .replace(/^export (?=async |function |const |let )/gm, "")
  .replaceAll("import.meta.url", JSON.stringify(file.href))}
${REPLACED}
return { ${names.join(", ")} };`)(...Object.values(world));

// None, one, two or all of the other arguments: which of them are there decides the path taken.
function* companions(others) {
  yield [];
  yield others;
  for (const a of others) {
    yield [a];
    for (const b of others) if (a < b) yield [a, b];
  }
}

test("a value that closes its literal is caught, and an escaped one is not", () => {
  for (const value of HOSTILE) {
    assert.ok(gotOut("page", `(function(){return function(){return [${value}]}})()`), value);
    assert.ok(!gotOut("page", `(function(){return '${escapes.escJsSingleQuote(value)}'})()`), value);
    assert.ok(!gotOut("applescript", `set x to "${escapes.escAppleScriptString(value)}"`), value);
  }
  assert.ok(gotOut("page", `f('${"'@"}')`) && gotOut("page", `f('${"\\'@".replace(/'/g, "\\'")}')`));
  assert.ok(gotOut("applescript", `set x to "${'"@'}"`));
});

test("the last step before Safari, which puts a script on one line, opens no string again", () => {
  const asThePageGetsIt = (js) => escapes.doJavaScriptLiteral(js).replace(/\\([^])/g, "$1");
  for (const value of [...HOSTILE, "a\n// b", "a\r// b", "// b", "http://a.example/", "\\"]) {
    for (const literal of [JSON.stringify(value), `'${escapes.escJsSingleQuote(value)}'`]) {
      for (const script of [`return [${literal}, "behind it"]`, `\n  // a comment of ours\n  return [\n  ${literal},\n\t// and one more\n  "behind it"]`]) {
        const line = asThePageGetsIt(script);
        assert.doesNotMatch(line, /[\n\r\u2028\u2029]/);
        assert.deepEqual(new Function(line)(), [value, "behind it"], JSON.stringify(script));
      }
    }
  }
  // Nobody writes this step a second time: four copies of it had the same hole.
  assert.ok(!source.includes(String.raw`\s*\/\/`), "safari.js takes comments out of a script by itself: use doJavaScriptLiteral");
});

test("no argument of any tool leaves its string in the script built from it", async () => {
  const out = new Map();
  const reached = new Set();
  const look = async (label, call) => {
    for (answer of ANSWERS) {
      taken = [];
      await call().catch(() => {});
      for (const [kind, script] of taken) {
        if (!script.includes("@")) continue;
        reached.add(label.split(".")[0]);
        if (gotOut(kind, script)) out.set(label, kind);
      }
    }
  };
  for (const { name, params } of TOOLS) {
    for (const param of params) {
      if (IS_CODE.has(`${name}.${param}`)) continue;
      const others = params.filter((p) => p !== param);
      for (const value of HOSTILE) {
        for (const present of companions(others)) {
          const args = Object.fromEntries(present.map((p) => [p, harmless(p)]));
          args[param] = shaped(param, value);
          await look(`${name}.${param}`, () => safari[name](args));
        }
      }
    }
  }
  for (const name of TAKE_URL) {
    for (const value of HOSTILE) await look(`${name}.url`, () => safari[name](`https://a.example/${value}`));
  }
  // The rest take numbers, a file path or code. Fewer than this and the harness stopped reaching them.
  assert.ok(reached.size >= 40, `a value of only ${reached.size} functions reached a script`);
  assert.deepEqual([...out], [], "these arguments reach a script outside a string: escape them or pass them through Number()");
});

// One script finds the element and says what it is, and the next one is built from that answer. What the page says there is
// no safer than an argument: an element's id is whatever somebody could write into the page.
test("nothing that a page answers leaves its string in the script that follows", async () => {
  const said = (value) => JSON.stringify({
    id: value, tmp: true, tag: value, text: value, kind: "value", next: value, caret: value, url: value, title: value, marker: value, index: value,
    x: value, y: value, left: value, top: value, width: value, height: value, dpr: value,
  });
  const out = new Set();
  let followed = 0;
  for (const { name, params } of TOOLS) {
    if (name === "evaluate" || name === "runScript") continue; // their script is the caller's
    for (const value of HOSTILE) {
      answer = said(value);
      for (const present of [params, ...params.map((p) => [p]), ...params.map((p) => [p, ...params.filter((q) => /^(value|text|doubleClick)$/.test(q) && q !== p)])]) {
        taken = [];
        await safari[name](Object.fromEntries(present.map((p) => [p, harmless(p)]))).catch(() => {});
        for (const [kind, script] of taken) {
          if (!script.includes("@")) continue;
          followed += 1;
          if (gotOut(kind, script)) out.add(name);
        }
      }
    }
  }
  assert.ok(followed > 0, "no script was built from an answer: the harness stopped reaching them");
  assert.deepEqual([...out], [], "these put what the page answered into a script outside a string");
});

// To find the window of a tab, the server asks Safari for a list: for each window its id, and the address and the title of a tab.
// A page chooses its title, and Safari hands on the control characters U+001E and U+001F in it (read in Safari 27.3), which
// separated that list once. So a title could write a row with an "id" of its own, and that id was a piece of the next AppleScript.
test("a page's title is no window", async () => {
  const url = "https://a.example/";
  const marked = (title) => title.includes("RAN");
  for (const title of ["\u001e(RAN)\u001f" + url + "\u001fx\u001f1", "\u001e(RAN)\u001f" + url + "\u001fx\u001f3\u001e", "x\u001f3\u001e5 RAN\u001f" + url + "\u001fx\u001f3"]) {
    for (const screenGeom of [undefined, { sx: 0, sy: 90, oh: 800, ih: 710 }]) {
      // Answers as AppleScript would, with the separators that the script itself names.
      answer = (script) => {
        const named = (text) => (/^\(ASCII character (\d+)\)$/.exec(text) ? String.fromCharCode(Number(text.match(/\d+/)[0])) : text.slice(1, -1));
        const row = /\(id of w as text\) & (\S+|\(ASCII character 31\)) & \((?:URL of t|item 1 of b) as text\).* & (\S+|\(ASCII character 30\))\n/.exec(script);
        if (!row) return "1";
        const [field, end] = [named(row[1]), named(row[2])];
        // The page moved on since the extension said where it is, so its own row does not carry that address, and the forged one does.
        const windows = [[77, `${url}#later`, title, 3], [78, "https://b.example/", "B", 2]];
        return windows.map(([id, address, name, count]) => (script.includes("bounds of w") ? [id, id === 77 ? 0 : 500, 0] : [id, address, name, count]).join(field) + end).join("");
      };
      taken = [];
      const found = await safari._pinWindowFromLocus({ url, title: "", index: 1, windowTabCount: 3, screenGeom });
      assert.deepEqual(found, { winRef: "window id 77", winId: 77, tabIndex: 1 }, JSON.stringify(title));
      await safari.nativeClick({ selector: "#a", locus: { url, title: "", index: 1, windowTabCount: 3, screenGeom } }).catch(() => {});
      assert.deepEqual(taken.filter(([, script]) => marked(script)), [], "the title stands in a script");
    }
  }
  answer = "";
});
