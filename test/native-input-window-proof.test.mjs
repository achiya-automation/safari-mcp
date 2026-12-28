#!/usr/bin/env node
/**
 * Native input, screenshots and save_pdf stay with the session's own tab, in the window its marker
 * proved it in.
 *
 * A step fronts the session's tab in its own window, and then: the captures measured, resized and
 * captured the target window, which is whatever window is in front, or the first of a profile's
 * windows; a key event or a click at a screen point went to the front window's selected tab, with
 * only the window checked, for keys alone, and not at all when Safari did not answer; and a
 * selection that could not be read let the step run in whatever tab was selected. Each one reached
 * a tab of the user's.
 *
 * The whole of safari.js runs here over a fake Safari with two windows, with nothing but its ways
 * out of the process replaced. The fake delivers a native event the way macOS does: to the tab
 * selected in the front window, whatever window the event names.
 *
 * Run:  node --test test/native-input-window-proof.test.mjs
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
import vm from "node:vm";
import * as validators from "../src/injected-validators.js";
import * as escapes from "../src/injected-escape.js";
import * as extensionOnly from "../src/extension-only.js";
import * as fields from "../src/sensitive-fields.js";
import * as givenFile from "../src/give-file.js";
import * as inPageScripts from "../src/in-page.js";
import * as clipboard from "../src/clipboard.js";
import * as nativeWindow from "../src/native-window.js";

const file = new URL("../safari.js", import.meta.url);
const source = readFileSync(file, "utf8");

const MINE = 11; // the window the session's tab is in
const THEIRS = 22; // another one: the user's, or the first of the profile's
const MARKER = "MCP_sess0001_mine";

// ---------- a Safari with two windows ----------

// `front` is the front window's id and `current` the index of a window's selected tab. The session's
// tab is behind another one of its window, or `onShow` in it.
// `after` is a [pattern, action]: the action runs once, right after the first script or command
// that matches, so the user can move their windows between two of them. `deaf` matches the scripts
// Safari never answers.
function fakeSafari({ profile = null, front = MINE, onShow = false, windowCapture = true, sheet = true, deaf = null, after = null } = {}) {
  const tab = (url, name = "") => ({ url, name });
  const app = {
    front, resized: [], captures: [], events: [], typed: [], overlay: false,
    windows: [
      { id: MINE, bounds: "0,25,1200,825", current: onShow ? 2 : 1, tabs: [tab("mail"), tab("ours", MARKER)] },
      { id: THEIRS, bounds: "300,125,1500,925", current: 3, tabs: [tab("draft"), tab("bank"), tab("news")] },
    ],
  };
  const windowOf = (ref) => app.windows.find((w) => (ref === "front window" ? w.id === app.front : ref === `window id ${w.id}` || ref === `(first window whose id is ${w.id})`));
  const selected = (w) => w.tabs[w.current - 1];
  const element = { getAttribute: () => null, setAttribute() {}, scrollIntoView() {}, style: {}, getBoundingClientRect: () => ({ left: 10, top: 20, x: 10, y: 20, width: 100, height: 50 }) };
  // The page scripts of an upload run in give-file.test.mjs. Here the page has a field, which can lie over everything.
  const ofUpload = {
    placeForFile: () => ({ how: "itself", on: "INPUT#f", field: "INPUT#f", accept: "", off: false, had: [] }),
    layField: () => { app.overlay = true; return { x: 60, y: 45 }; },
    liftField: () => { app.overlay = false; return { took: app.typed.length, holds: app.typed.length }; },
  };
  const inPage = (t, js) => {
    const [, script] = /function (placeForFile|layField|liftField)\(/.exec(js) || [];
    if (script) return JSON.stringify(ofUpload[script]());
    const out = vm.runInNewContext(js, {
      window: { name: t.name, outerHeight: 900, innerHeight: 810, devicePixelRatio: 2 },
      document: { body: {}, documentElement: { scrollHeight: 2400, scrollWidth: 1200 }, activeElement: { tagName: "DIV", focus() {} }, querySelector: () => element },
    });
    if (typeof out?.then !== "function") return String(out ?? "");
    out.then(null, () => {});
    return "[object Promise]"; // `do JavaScript` does not wait for one
  };
  const capture = (id) => {
    if (id && !windowCapture) throw new Error("could not create image from window");
    const w = id ? app.windows.find((x) => x.id === Number(id)) : windowOf("front window");
    app.captures.push(`${id ? "" : "screen: "}${selected(w).url}`);
    return "";
  };
  const answer = (script) => {
    let hit;
    const is = (re) => (hit = script.match(re));
    if (is(/screencapture (?:-l(\d+) -o )?-x /)) return capture(hit[1]);
    if (is(/set _hadSheet to .+\n(.*)/)) { // System Events types the path, and Return twice
      if (!sheet && /^\s*if not _hadSheet then return/.test(hit[1])) return "sheet=false";
      app.typed.push(sheet ? "the dialog" : selected(windowOf("front window")).url);
      return `sheet=${sheet}`;
    }
    if (is(/repeat with w in every window/)) return `${THEIRS},${MINE},`; // the profile's windows
    if (is(/^tell application "Safari" to do JavaScript "([^]*)" in tab (\d+) of (.+)$/)) {
      return inPage(windowOf(hit[3]).tabs[hit[2] - 1], hit[1].replace(/\\(["\\])/g, "$1"));
    }
    if (is(/set w to (.+)\n[^]*repeat with i from n to 1 by -1/)) { // the marker scan of one window
      const w = windowOf(hit[1]);
      return `${w.id}:${w.tabs.findIndex((t) => t.name === MARKER) + 1}`;
    }
    if (is(/in current tab of w\) is not "1"/)) { // which window is in front, and does it show our tab
      const w = windowOf("front window");
      return w.id === MINE && selected(w).name !== MARKER ? "tab" : String(w.id);
    }
    if (is(/ to tell (.+) to return \(index of current tab\)/)) return String(windowOf(hit[1]).current);
    if (is(/ to tell (.+) to set current tab to tab (\d+)$/)) { windowOf(hit[1]).current = Number(hit[2]); return ""; }
    if (is(/set b to bounds of (.+)/)) { const w = windowOf(hit[1]); return `${w.bounds},${w.id}`; }
    if (is(/to return \(?id of (front window|window id \d+)/)) return String(windowOf(hit[1]).id);
    if (is(/to return bounds of (.+)$/)) return windowOf(hit[1]).bounds;
    if (is(/to set bounds of (.+) to \{([^}]*)\}$/)) {
      const w = windowOf(hit[1]);
      w.bounds = hit[2];
      app.resized.push(w.id);
      return "";
    }
    throw new Error(`the fake Safari does not answer this script:\n${script}`);
  };
  const step = (what, run) => {
    if (deaf?.test(what)) throw new Error("AppleEvent timed out. (-1712)");
    try { return run(); } finally {
      if (after?.[0].test(what)) { const [, act] = after; after = null; act(app); }
    }
  };
  app.script = async (script) => step(script, () => answer(script));
  app.exec = async (cmd, args = []) => step(`${cmd} ${args.join(" ")}`, () => {
    if (cmd.endsWith("screencapture")) capture(args[0].startsWith("-l") ? args[0].slice(2) : null);
    return { stdout: "", stderr: "" };
  });
  app.event = (kind) => { app.events.push(`${kind} in ${selected(windowOf("front window")).url}`); return "sent"; };
  app.target = profile ? `window id ${THEIRS}` : "front window";
  return app;
}

// ---------- the whole of safari.js over it ----------

// Of two functions with one name in a function body, the later counts.
const REPLACED = `
  async function osascript(script) { return app.script(script); }
  async function osascriptFast(script) { return app.script(script); }
  async function ensureHelpers() {}
  async function isScreenLocked() { return false; }
  async function refreshTargetWindow() {}
  function getTargetWindowRef() { return app.target; }
  function startHelper() {}
  async function saveFrontmostApp() { return "com.apple.Safari"; }
  async function _helperGetFrontApp() { return null; }
  async function _helperNativeKeyboardRaw(key) { return app.event("key " + key); }
  async function _helperNativeClickRaw(x, y) { return app.event("click at " + x + "," + y); }
  async function holdClipboard() { return { async lend() {}, async taken() {}, async giveBack() {} }; }
`;

function session(options = {}) {
  const app = fakeSafari(options);
  const world = {
    app, ...validators, ...escapes, ...fields, ...nativeWindow, ...extensionOnly, ...givenFile, ...inPageScripts, ...clipboard,
    execFile() {}, spawn() {}, spawnSync() {}, promisify: () => app.exec,
    readFile: async (path, as) => (as ? "no drawing code" : Buffer.alloc(200, "x")), writeFile: async () => {}, unlink: async () => {}, appendFile: async () => {}, mkdir: async () => {},
    existsSync: () => true, readFileSync, realpathSync: (p) => p, statSync: () => ({ size: 1, isFile: () => true, isDirectory: () => false }),
    openSync: () => 0, readSync: () => 0, closeSync() {},
    tmpdir, homedir, release: () => "24.6.0", join, dirname, basename, resolvePath: resolve, fileURLToPath, createRequire, randomBytes, randomUUID, AsyncLocalStorage,
    currentSessionId: () => "test", allowUserTabs: () => false,
    process: { env: options.profile ? { SAFARI_PROFILE: options.profile } : {}, on() {}, pid: 1, ppid: 1, platform: "darwin", argv: [], versions: {} },
    console: { log() {}, warn() {}, error() {} },
    // Short waits pass at once. The polls and the deadlines, a second and up, never come.
    setTimeout: (done, ms) => (ms < 1000 ? setImmediate(done) : 0), clearTimeout() {}, setInterval: () => ({ unref() {} }), clearInterval() {},
  };
  const safari = new Function(...Object.keys(world), `${source
    .replace(/^import [^;]*;\n/gm, "")
    .replace(/^export \{[^}]*\};\n/gm, "")
    .replace(/^export (?=async |function |const |let )/gm, "")
    .replaceAll("import.meta.url", JSON.stringify(file.href))}
${REPLACED}
return { nativeKeyboard, nativeType, screenshot, screenshotElement, savePDF, uploadFile, state: _st };`)(...Object.values(world));
  Object.assign(safari.state(), { hasOwnedTab: true, activeTabIndex: 2, activeTabURL: "ours", activeTabMarker: MARKER });
  return { app, safari };
}

const KEYS = {
  native_keyboard: (s) => s.nativeKeyboard({ key: "enter" }),
  "native_type into an editor": (s) => s.nativeType({ value: "hello" }),
};
const UPLOAD = "the file dialog of upload_file";
const INPUTS = { ...KEYS, [UPLOAD]: (s) => s.uploadFile({ selector: "#f", filePath: "/tmp/a.png", forceNative: true }) };
// Enter, Cmd+V, and the middle of the file input in the session's window: its corner, its toolbar, its box.
const EVENTS = { native_keyboard: "key 36 in ours", "native_type into an editor": "key 9 in ours", [UPLOAD]: "click at 60,160 in ours" };
const CAPTURES = {
  "a screenshot": (s) => s.screenshot(),
  "a full-page screenshot": (s) => s.screenshot({ fullPage: true }),
  "an element screenshot": (s) => s.screenshotElement({ selector: "#hero" }),
  save_pdf: (s) => s.savePDF({ path: "/tmp/out.pdf" }),
};
const EXACT = {
  "a screenshot with exact": (s) => s.screenshot({ exact: true }),
  "an element screenshot with exact": (s) => s.screenshotElement({ selector: "#hero", exact: true }),
};
const outcome = async (call) => { try { return String(await call()); } catch (e) { return e.message; } };
const bringTheirs = (app) => { app.front = THEIRS; };
const FRONTED = /to set current tab to tab 2$/; // the session's tab was just selected
const MEASURED = /window\.outerHeight/; // the last thing read from the page before an event

function assertGivenBack(app, name, { onShow = false } = {}) {
  assert.deepEqual(app.windows.map((w) => [w.current, w.bounds]), [[onShow ? 2 : 1, "0,25,1200,825"], [3, "300,125,1500,925"]],
    `${name}: a window kept another tab or another size`);
  assert.equal(app.overlay, false, `${name}: the page's file field was left lying over the page, where it takes the user's clicks`);
}

// ---------- what reaches the session's tab ----------

for (const profile of [null, "Work"]) {
  const mode = profile ? "in a profile with two windows" : "without a profile";

  test(`${mode}, native input reaches the session's tab and the selection is handed back`, async () => {
    for (const [name, call] of Object.entries(INPUTS)) {
      const { app, safari } = session({ profile });
      const said = await outcome(() => call(safari));
      assert.deepEqual(app.events, [EVENTS[name]], `${name}: ${said}`);
      assertGivenBack(app, name);
    }
  });

  test(`${mode}, a capture shows the session's tab and resizes only its window`, async () => {
    for (const [captures, onShow] of [[CAPTURES, true], [EXACT, false]]) {
      for (const [name, call] of Object.entries(captures)) {
        const { app, safari } = session({ profile, onShow, front: profile ? THEIRS : MINE });
        const said = await outcome(() => call(safari));
        assert.deepEqual(app.captures, ["ours"], `${name}: ${said}`);
        assert.ok(app.resized.every((id) => id === MINE), `${name} resized a window that is not the session's`);
        assertGivenBack(app, name, { onShow });
      }
    }
  });

  test(`${mode}, a tab behind another one is not captured, and no window changes`, async () => {
    for (const [name, call] of Object.entries(CAPTURES)) {
      const { app, safari } = session({ profile, front: profile ? THEIRS : MINE, after: [FRONTED, () => assert.fail(`${name} took the user's tab away`)] });
      // The page is asked to draw itself, which this one cannot (screenshot-tab-guard has one that can).
      assert.match(await outcome(() => call(safari)), /^the page could not load the code it draws itself with$/, name);
      assert.deepEqual([app.captures, app.resized], [[], []], name);
      assertGivenBack(app, name);
    }
  });
}

test("a screenshot shows the session's tab when the user brings another window forward meanwhile", async () => {
  const { app, safari } = session({ after: [FRONTED, bringTheirs] });
  await safari.screenshot({ exact: true });
  assert.deepEqual(app.captures, ["ours"]);
  assertGivenBack(app, "screenshot");
});

// ---------- what is refused ----------

test("native input is refused while another window is in front", async () => {
  for (const profile of [null, "Work"]) {
    for (const [name, call] of Object.entries(INPUTS)) {
      const { app, safari } = session({ profile, after: [MEASURED, bringTheirs] });
      assert.match(await outcome(() => call(safari)), /another Safari window \(id 22\) is in front/, name);
      assert.deepEqual([app.events, app.typed], [[], []], `${name} reached the user's page`);
      assert.equal(app.front, THEIRS, "the user's window was moved");
      assertGivenBack(app, name);
    }
  }
});

test("a key is refused when the user picks another tab in the session's window meanwhile", async () => {
  for (const [name, call] of Object.entries(KEYS)) {
    const { app, safari } = session({ after: [MEASURED, (a) => { a.windows[0].current = 1; }] });
    assert.match(await outcome(() => call(safari)), /another tab is selected/, name);
    assert.deepEqual(app.events, [], `${name} reached the user's tab`);
  }
});

test("a key is refused when Safari does not say which window is in front", async () => {
  for (const [name, call] of Object.entries(KEYS)) {
    // Of the scripts that name the front window, only the check right before the event.
    const { app, safari } = session({ deaf: /set w to front window\n(?![^]*repeat with i)|\(id of front window\)/ });
    assert.match(await outcome(() => call(safari)), /could not check which Safari window is in front/, name);
    assert.deepEqual(app.events, [], `${name} was sent unchecked`);
    assertGivenBack(app, name);
  }
});

test("nothing is typed when the file dialog never opened", async () => {
  const { app, safari } = session({ sheet: false });
  assert.match(await outcome(() => INPUTS[UPLOAD](safari)), /the OS file dialog never opened/);
  assert.deepEqual(app.typed, [], "the path and two Returns went into the page");
  assertGivenBack(app, UPLOAD);
});

test("nothing runs in the selected tab when the selection cannot be read", async () => {
  for (const [name, call] of Object.entries({ ...KEYS, ...CAPTURES })) {
    const { app, safari } = session({ deaf: /index of current tab/ });
    assert.match(await outcome(() => call(safari)), /could not read which tab is selected/, name);
    assert.deepEqual([app.events, app.captures], [[], []], `${name} ran in the user's tab`);
  }
});

test("where a window cannot be captured, the full-screen capture is refused with the user's window in front", async () => {
  // Safari 26 and up: the screen is captured instead and cut to the window's rectangle.
  for (const [exact, onShow] of [[false, true], [true, false]]) {
    const crop = session({ windowCapture: false, onShow });
    await outcome(() => crop.safari.screenshot({ exact }));
    assert.deepEqual(crop.app.captures, ["screen: ours"]);

    const { app, safari } = session({ windowCapture: false, onShow, after: [/devicePixelRatio/, bringTheirs] });
    assert.match(await outcome(() => safari.screenshot({ exact })), /another Safari window \(id 22\) is in front/);
    assert.deepEqual(app.captures, [], "the user's window was captured");
    assertGivenBack(app, "screenshot", { onShow });
  }
});
