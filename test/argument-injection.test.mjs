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
import { AsyncLocalStorage } from "node:async_hooks";
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { randomBytes, randomUUID } from "node:crypto";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import * as validators from "../src/injected-validators.js";
import * as escapes from "../src/injected-escape.js";
import * as fields from "../src/sensitive-fields.js";
import * as nativeWindow from "../src/native-window.js";

const file = new URL("../safari.js", import.meta.url);
const source = readFileSync(file, "utf8");

// Bare, after a closing quote of either kind, and after the backslash that defeats an escape of
// the quote alone.
const HOSTILE = ["0 @", "'@", "\\'@", '"@', '\\"@'];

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
const harmless = (param) => (param === "modifiers" ? ["cmd"] : shaped(param, "7"));

// What a page may answer, for the functions that read one script's answer to build the next.
const ANSWERS = ["ok", '{"id":"mcp1","tag":"DIV","kind":"value","next":"a","caret":1,"x":1,"y":1}'];

const AsyncFunction = (async () => {}).constructor;
const parses = (script) => {
  for (const body of [script, `return (${script}\n)`]) {
    try { new AsyncFunction(body); return true; } catch { /* a statement list or an expression */ }
  }
  return false;
};
const gotOut = (kind, script) => (kind === "page"
  ? !parses(script)
  : script.replace(/"(?:[^"\\]|\\[^])*"/g, "").includes("@"));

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
  async function runJS(js) { return take("page", js); }
  async function runJSLarge(js) { return take("page", js); }
  async function _inTab(tab, js, { then } = {}) {
    if (then) take("applescript", then("tab 1 of window id 1"));
    return take("page", js);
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
  ...validators, ...escapes, ...fields, ...nativeWindow,
  take: (kind, script) => { taken.push([kind, String(script)]); return answer; },
  // Nothing here starts a process or writes a file.
  execFile: child, spawn: child, spawnSync: () => ({ stdout: "", status: 0 }), promisify: () => async () => ({ stdout: "", stderr: "" }),
  readFile: async () => Buffer.from("x"), writeFile: async () => {}, unlink: async () => {}, appendFile: async () => {}, mkdir: async () => {},
  existsSync: () => true, readFileSync, realpathSync: (p) => p, statSync: () => ({ size: 1, isFile: () => true, isDirectory: () => false }),
  openSync: () => 0, readSync: () => 0, closeSync() {},
  tmpdir, homedir, join, dirname, basename, resolvePath: resolve, fileURLToPath, createRequire, randomBytes, randomUUID, AsyncLocalStorage,
  currentSessionId: () => "test", allowUserTabs: () => false,
  process: { env: {}, on() {}, pid: 1, ppid: 1, platform: "darwin", argv: [], execPath: process.execPath, versions: process.versions },
  console: { log() {}, warn() {}, error() {} },
  // A wait ends at once, and each look at the clock is three seconds later, so a poll soon gives up.
  setTimeout: (done) => setImmediate(done), clearTimeout() {}, setInterval: () => ({ unref() {} }), clearInterval() {},
  Date: class extends Date { static now() { return (clock += 3000); } },
};
const names = [...TOOLS.map((t) => t.name), ...TAKE_URL];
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
