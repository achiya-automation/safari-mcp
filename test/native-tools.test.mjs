#!/usr/bin/env node
/**
 * safari_native_click, safari_native_hover, safari_native_type and safari_native_keyboard on a Mac
 * where Safari does not let AppleScript run page scripts, as every new Mac does.
 *
 * They read and prepare the page through the extension and send real input. macOS hands real input
 * to a window, so what these tests hold is where it ends up: in the session's tab, or nowhere. The
 * whole of safari.js runs here over a Safari of windows, tabs and real DOM pages, and only its ways
 * out of the process are replaced. The stand-ins deliver input the way macOS does. A key goes to the
 * window in front, whatever window it names; a hover to the window it names; a press to the first
 * element with that id in any window. In each of these windows it reaches the selected tab.
 *
 * Run:  node --test --test-force-exit test/native-tools.test.mjs
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { JSDOM } from "jsdom";
import { fakeWindows, TAB } from "./fake-windows.mjs";
import { answerMarkerScan, isMarkerScan, scriptWindowRef } from "./fake-safari-scripts.mjs";
import { wholeSafari } from "./whole-safari.mjs";

const OURS = 7; // the extension's id for the session's tab
const SHOP = "https://shop.example/cart";
const MARKER = "MCP_sess0001_mine";
const COPIED = "what the user copied";

// Every page has the same elements with the same ids: the user may look at the same site.
function page(url) {
  const { window } = new JSDOM(`<body><form><button type="button" id="go">Buy</button><input id="email" value="ab"></form>
    <div id="note" tabindex="0" contenteditable="true">draft</div></body>`, { url, runScripts: "outside-only", pretendToBeVisual: true });
  window.Element.prototype.scrollIntoView = () => {};
  window.Element.prototype.getBoundingClientRect = () => ({ left: 10, top: 20, right: 110, bottom: 70, x: 10, y: 20, width: 100, height: 50 });
  window.document.elementFromPoint = () => window.document.getElementById("go");
  return window;
}
function tab(id, url, title = `Tab ${id}`) {
  let made; // a page is built when something looks at it
  return Object.defineProperty(TAB(id, url, title), "page", { get: () => (made ??= page(url)) });
}

const REPLACED = `
  function startHelper() {}
  async function osascript(script) { return app.apple(script); }
  async function isSafariRunning() { return true; }
  async function isScreenLocked() { return app.locked; }
  async function appleScriptJSAllowed() { return app.setting; }
  async function refreshTargetWindow() {}
  async function saveFrontmostApp() { return "com.apple.Safari"; }
  async function _helperGetFrontApp() { return null; }
  async function _helperAxDomOnce(id, action, value) { return app.press(id, action, value); }
  async function _helperNativeKeyboardRaw(key, flags) { return app.key([...flags, key].join("+")); }
  async function _helperNativeHover(x, y, windowId) { return app.hover(windowId); }
  async function _saveClipboard() { return app.clipboard; }
  async function _pbcopy(text) { app.clipboard = text; app.copies.push(text); }
`;

/**
 * A Mac with the user's windows on it. Without other wishes: one window that shows the user's mail,
 * the session's tab behind it, and a second window. `setting` is the hidden Safari switch.
 */
function mac({ profile = "", setting = false, locked = false, ...options } = {}) {
  const app = fakeWindows({
    session: OURS, profile,
    windows: [
      { id: 11, current: 1, profile, tabs: [tab(1, "https://mail.example/"), tab(OURS, SHOP), tab(3, "https://news.example/")] },
      { id: 22, current: 1, profile, bounds: [300, 125, 1500, 925], tabs: [tab(4, "https://bank.example/")] },
    ],
    ...options,
  });
  Object.assign(app, { setting, locked, events: [], clipboard: COPIED, copies: [], shownBefore: app.shows() });
  const inFront = (id) => app.selected(id);

  app.press = (id, action, value) => app.step(action, () => {
    if (app.denied) throw new Error(app.denied);
    for (const w of [...app.windows].sort((a, b) => (b.id === app.front) - (a.id === app.front))) {
      const { id: tabId, page: view } = inFront(w.id);
      const el = view.document.getElementById(id);
      if (!el) continue;
      app.events.push(`${action} ${el.tagName} in ${tabId}`);
      const send = (Kind, ...types) => types.forEach((type) => el.dispatchEvent(new Kind(type, { bubbles: true, cancelable: true, composed: true })));
      if (action === "value") {
        el.focus();
        send(view.InputEvent, "beforeinput");
        el.value = value;
        send(view.InputEvent, "input");
      } else send(view.MouseEvent, "mousedown", "mouseup", "click");
      return "AXPress on AXButton";
    }
    throw new Error("ax-dom-not-found (visited 90 nodes)");
  });
  app.key = (keys) => app.step("key", () => { app.events.push(`key ${keys} in ${inFront(app.front).id}`); return "sent"; });
  app.hover = (windowId) => app.step("hover", () => { app.events.push(`hover in ${inFront(windowId).id}`); return "sent"; });

  const windowOf = (ref) => app.window(ref === "front window" ? app.front : /\d+/.exec(ref)[0]);
  app.other = (script) => {
    let hit;
    const is = (re) => (hit = re.exec(script));
    if (is(/^tell application "Safari"\n {2}set b to bounds of (.+)\n {2}set wid to id of (.+)\n/)) {
      const w = windowOf(hit[1]);
      assert.equal(hit[1], hit[2]);
      return app.step(`measure ${w.id}`, () => [...w.bounds, w.id].join(","));
    }
    // The other proof, for a Mac where the switch is on: the marker in the page.
    if (!app.setting) app.log.push("a page script from AppleScript");
    assert.ok(app.setting, `this Safari runs no page script for AppleScript:\n${script}`);
    if (isMarkerScan(script)) {
      const w = windowOf(scriptWindowRef(script));
      return app.step("scan", () => answerMarkerScan(script, { windowId: w.id, tabs: w.tabs, pageOf: (t) => ({ name: t.id === OURS ? MARKER : "" }) }));
    }
    if (is(/ to tell (window id \d+) to return \(index of current tab\) as text$/)) return String(windowOf(hit[1]).current);
    if (is(/ to tell (window id \d+) to set current tab to tab (\d+)$/)) {
      return app.step(`select ${hit[2]} by its marker`, () => { windowOf(hit[1]).current = Number(hit[2]); return ""; });
    }
    if (is(/set w to front window\n[^]* is not "1" then return "tab"\n/)) {
      return app.step("check by the marker", () => (inFront(app.front).id === OURS ? String(app.front) : "tab"));
    }
    throw new Error(`the fake Safari does not answer this script:\n${script}`);
  };

  const safari = wholeSafari({
    app, replaced: REPLACED, env: profile ? { SAFARI_PROFILE: profile } : {},
    give: "nativeClick, nativeHover, nativeType, nativeKeyboard, withPageRoute, state: _st",
  });
  Object.assign(safari.state(), { hasOwnedTab: true, activeTabIndex: 2, activeTabURL: SHOP, activeTabMarker: MARKER });

  // What index.js puts around a tool: its page scripts, and the question where its tab stands, go to
  // the extension, which knows the tab by its id wherever it is.
  app.call = (tool, id = OURS) => safari.withPageRoute({
    run: async (script) => app.step(/__mcpAx = \{/.test(script) ? "stamp" : "page script", () => {
      if (app.gone) return new Promise(() => {}); // the page is on its way to another address
      const mine = app.windows.flatMap((w) => w.tabs).find((t) => t.id === id);
      return String(mine.page.eval(script) ?? "");
    }),
    locate: async () => { app.session = id; return app.ask(); },
  }, () => tool(safari));
  return app;
}

const TOOLS = {
  native_click: { call: (s) => s.nativeClick({ selector: "#go" }), lands: ["press BUTTON in 7"], nothing: "Nothing was clicked" },
  native_hover: { call: (s) => s.nativeHover({ selector: "#go" }), lands: ["hover in 7"], nothing: "Nothing was hovered" },
  "native_type into a field": { call: (s) => s.nativeType({ selector: "#email", value: "X" }), lands: ["value INPUT in 7"], nothing: "Nothing was typed" },
  "native_type into an editor": { call: (s) => s.nativeType({ selector: "#note", value: "X" }), lands: ["key cmd+9 in 7"], nothing: "Nothing was typed", keys: true },
  native_keyboard: { call: (s) => s.nativeKeyboard({ key: "enter" }), lands: ["key 36 in 7"], nothing: "No key was sent", keys: true },
};
const EACH = Object.entries(TOOLS);
const KEYS = EACH.filter(([, tool]) => tool.keys);
const NAMED = EACH.filter(([, tool]) => !tool.keys); // these name their window or their element

const settled = () => new Promise(setImmediate); // what a call leaves running has run
const refusal = async (promise) => {
  let said;
  try { said = await promise; } catch (err) { return err.message; }
  assert.fail(`it was not refused, and said: ${said}`);
};
const switches = (app) => app.log.filter((line) => /^(select|give back)/.test(line));
function untouched(app, name) {
  assert.deepEqual(app.events, [], `${name} sent something`);
  assert.deepEqual(app.shows(), app.shownBefore, `${name} left another tab on show`);
  assert.equal(app.clipboard, COPIED, `${name} left something on the clipboard`);
}

// ---------- it reaches the session's tab ----------

for (const profile of ["", "Work"]) {
  test(`${profile ? "in a profile" : "without a profile"}, each tool acts in the session's tab, and the user's tab is on show again`, async () => {
    for (const [name, tool] of EACH) {
      const app = mac({ profile });
      await app.call(tool.call);
      assert.deepEqual(app.events, tool.lands, name);
      assert.deepEqual(switches(app), ["select 2 in 11", "give back 1 in 11"], name);
      assert.deepEqual(app.shows(), app.shownBefore, name);
      assert.equal(app.clipboard, COPIED, name);
    }
  });
}

test("a session's tab that is on show stays there, and nothing is switched", async () => {
  for (const [name, tool] of EACH) {
    const app = mac();
    app.window(11).current = 2;
    await app.call(tool.call);
    assert.deepEqual(app.events, tool.lands, name);
    assert.deepEqual([switches(app), app.shows()], [[], { 11: 2, 22: 1 }], name);
  }
});

test("with another window in front, a click, a hover and a field's text still reach the session's tab", async () => {
  // The window in front shows a page with the same ids. A press goes to the first element that has
  // the id, so with the page's own id it would land there.
  for (const [name, tool] of NAMED) {
    const app = mac({ front: 22 });
    await app.call(tool.call);
    assert.deepEqual(app.events, tool.lands, name);
    assert.equal(app.front, 22, "the user's window stays in front");
  }
});

test("the page's own handlers see the id they know, and it stays", async () => {
  const app = mac();
  const { document } = app.window(11).tabs[1].page;
  const seen = [];
  for (const type of ["mousedown", "click", "beforeinput", "input"]) document.addEventListener(type, (e) => seen.push(`${type} ${e.target.id}`), true);
  await app.call((s) => s.nativeClick({ selector: "#go" }));
  await app.call((s) => s.nativeType({ selector: "#email", value: "X" }));
  assert.deepEqual(seen, ["mousedown go", "click go", "beforeinput email", "input email"]);
  assert.deepEqual([...document.querySelectorAll("[id]")].map((el) => el.id), ["go", "email", "note"]);

  // No event arrived at all: the id goes back anyway.
  app.denied = "ax-dom-not-found (visited 90 nodes)";
  assert.match(await refusal(app.call((s) => s.nativeClick({ selector: "#go" }))), /^Nothing was clicked: Safari's accessibility tree does not hold this element/);
  await settled();
  assert.deepEqual([...document.querySelectorAll("[id]")].map((el) => el.id), ["go", "email", "note"]);
});

test("a click that opens another page does not keep the user's tab away until that page answers", async () => {
  const app = mac();
  app.after(/^press$/, () => { app.gone = true; });
  assert.match(await app.call(TOOLS.native_click.call), /^Native clicked: BUTTON "Buy"/);
  assert.deepEqual([app.events, app.shows()], [["press BUTTON in 7"], app.shownBefore]);
});

test("text goes in at the caret, and the caret ends up behind it", async () => {
  const app = mac();
  const field = app.window(11).tabs[1].page.document.getElementById("email");
  field.setSelectionRange(1, 1);
  await app.call((s) => s.nativeType({ selector: "#email", value: "-X-" }));
  assert.deepEqual([field.value, field.selectionStart, field.selectionEnd], ["a-X-b", 4, 4]);
});

test("an element is found by its ref, its text or a point as well", async () => {
  for (const target of [{ ref: "3_1" }, { text: "Buy" }, { x: 15, y: 25 }]) {
    const app = mac();
    app.window(11).tabs[1].page.document.getElementById("go").setAttribute("data-mcp-ref", "3_1");
    assert.match(await app.call((s) => s.nativeClick(target)), /^Native clicked: BUTTON "Buy"/);
    assert.deepEqual(app.events, ["press BUTTON in 7"], JSON.stringify(target));
  }
});

// ---------- nothing is sent ----------

test("a key is not sent while another window is in front, and the clipboard is left alone", async () => {
  for (const [name, tool] of KEYS) {
    const app = mac({ front: 22 });
    const said = await refusal(app.call(tool.call));
    assert.ok(said.startsWith(`${tool.nothing}: another Safari window (id 22) is in front of this session's (id 11)`), said);
    assert.match(said, /safari_press_key/);
    untouched(app, name);
    assert.deepEqual(app.copies, [], `${name} put the text on the clipboard`);
  }
});

test("nothing is sent when the user picks another tab right before it, and their choice stays", async () => {
  const last = { native_click: "stamp", "native_type into a field": "stamp", native_hover: "measure 11", "native_type into an editor": "measure 11", native_keyboard: "measure 11" };
  for (const [name, tool] of EACH) {
    const app = mac();
    app.after(new RegExp(`^${last[name]}$`), () => { app.window(11).current = 3; });
    const said = await refusal(app.call(tool.call));
    assert.ok(said.startsWith(`${tool.nothing}: another tab is selected in this session's window`), said);
    assert.deepEqual([app.events, app.shows()], [[], { 11: 3, 22: 1 }], name);
    assert.equal(app.clipboard, COPIED, name);
  }
});

test("a tab that moved to another window after the question is followed, and a key is held back there", async () => {
  for (const [name, tool] of EACH) {
    const app = mac();
    app.after(/^list/, () => { app.window(22).tabs.push(...app.window(11).tabs.splice(1, 1)); });
    if (tool.keys) {
      assert.match(await refusal(app.call(tool.call)), /another Safari window \(id 11\) is in front of this session's \(id 22\)/, name);
      untouched(app, name);
    } else {
      await app.call(tool.call);
      assert.deepEqual([app.events, app.shows()], [tool.lands, app.shownBefore], name);
    }
  }
});

test("two windows with the same page and nothing to tell them apart: nothing is switched or sent", async () => {
  const twin = (id, other, mine) => ({ id, current: 1, tabs: [tab(other, "https://mail.example/", "Mail"), tab(mine, SHOP, "Cart")] });
  for (const [name, tool] of EACH) {
    const app = mac({ windows: [twin(11, 1, 5), twin(22, 2, OURS)] });
    const said = await refusal(app.call(tool.call));
    assert.ok(said.startsWith(`${tool.nothing}: two Safari windows show this page`), said);
    untouched(app, name);
    assert.deepEqual(switches(app), [], name);
  }
});

test("on a locked screen nothing happens at all, before the page is touched", async () => {
  for (const [name, tool] of EACH) {
    const app = mac({ locked: true });
    assert.match(await refusal(app.call(tool.call)), /^SCREEN_LOCKED/, name);
    untouched(app, name);
    assert.deepEqual(app.log, [], name);
  }
});

test("what is wrong with the call itself is said while the user's tab is still in place", async () => {
  const wrong = [
    [(s) => s.nativeClick({ selector: "#gone" }), "Nothing was clicked: Element not found: #gone"],
    [(s) => s.nativeHover({ ref: "9_9" }), "Nothing was hovered: Element not found: ref=9_9"],
    [(s) => s.nativeType({ selector: "#gone", value: "X" }), "Nothing was typed: Element not found: #gone"],
    [(s) => s.nativeKeyboard({ key: "hyper" }), 'No key was sent: nativeKeyboard: unsupported key "hyper"'],
    [(s) => s.nativeClick({}), "Nothing was clicked: it needs a selector, text, ref, or x/y coordinates"],
  ];
  for (const [call, starts] of wrong) {
    const app = mac();
    const said = await refusal(app.call(call));
    assert.ok(said.startsWith(starts), said);
    untouched(app, starts);
    assert.deepEqual(switches(app), [], starts);
  }
});

test("without the permission for real input it says who can give it, and gives the tab back", async () => {
  const app = mac();
  app.denied = "accessibility-not-granted";
  assert.match(await refusal(app.call(TOOLS.native_click.call)), /^Nothing was clicked: macOS does not let safari-helper act in Safari yet\. .*Accessibility > safari-helper/);
  assert.deepEqual(switches(app), ["select 2 in 11", "give back 1 in 11"]);
  assert.deepEqual(app.shows(), app.shownBefore);
});

// ---------- the second click of a double click ----------

test("a double click is two presses and the page's dblclick; one that stopped halfway says so", async () => {
  const app = mac();
  const button = app.window(11).tabs[1].page.document.getElementById("go");
  const seen = [];
  for (const type of ["click", "dblclick"]) button.addEventListener(type, (e) => seen.push(`${type} ${e.target.id}`));
  assert.match(await app.call((s) => s.nativeClick({ selector: "#go", doubleClick: true })), /^Native double-clicked: BUTTON/);
  assert.deepEqual(app.events, ["press BUTTON in 7", "press BUTTON in 7"]);
  assert.deepEqual(seen, ["click go", "click go", "dblclick go"]);

  const half = mac();
  half.after(/^press$/, () => { half.window(11).current = 3; });
  const said = await refusal(half.call((s) => s.nativeClick({ selector: "#go", doubleClick: true })));
  assert.match(said, /^One click reached BUTTON, and the double click was not completed: another tab is selected/);
  assert.deepEqual(half.events, ["press BUTTON in 7"]);
});

// ---------- the ways of proof ----------

test("without an answer from the extension the marker proves the tab, where AppleScript may read it", async () => {
  for (const extension of ["off", "old", new Error("extension is busy")]) {
    for (const [name, tool] of EACH) {
      const app = mac({ extension, setting: true });
      await app.call(tool.call);
      assert.deepEqual([app.events, app.shows()], [tool.lands, app.shownBefore], name);
      assert.ok(app.log.includes("select 2 by its marker"), name);
    }
  }
});

test("where it may not, the refusal says what is missing on the extension's side", async () => {
  const says = [["off", /the Safari extension is not connected/], ["old", /too old to say where its tab is. Update the Safari MCP app/], [new Error("extension is busy"), /did not say where this session's tab is \(extension is busy\)/]];
  for (const [extension, what] of says) {
    for (const [name, tool] of EACH) {
      const app = mac({ extension });
      const said = await refusal(app.call(tool.call));
      assert.ok(said.startsWith(`${tool.nothing}: `), said);
      assert.match(said, what);
      untouched(app, name);
      assert.deepEqual([switches(app), app.log.includes("a page script from AppleScript")], [[], false], name);
    }
  }
});

test("a receipt whose tab is closed keeps its own words", async () => {
  const app = mac({ extension: new Error("Tab safety: this receipt's tab is closed."), setting: true });
  assert.equal(await refusal(app.call(TOOLS.native_keyboard.call)), "Tab safety: this receipt's tab is closed.");
  untouched(app, "native_keyboard");
});

// ---------- two sessions at once ----------

test("two sessions that send a key at the same moment each reach their own tab", async () => {
  const app = mac();
  await Promise.all([OURS, 3].map((id) => app.call((s) => s.nativeKeyboard({ key: "enter" }), id)));
  assert.deepEqual(app.events, ["key 36 in 7", "key 36 in 3"]);
  assert.deepEqual(switches(app), ["select 2 in 11", "give back 1 in 11", "select 3 in 11", "give back 1 in 11"]);
});

// ---------- the call in index.js ----------

const INDEX = readFileSync(new URL("../index.js", import.meta.url), "utf8");
const cut = (start, end) => {
  const from = INDEX.indexOf(start);
  const to = INDEX.indexOf(end, from + start.length);
  assert.ok(from >= 0 && to > from, `index.js has no ${start}`);
  return INDEX.slice(from, to);
};

function calls({ profile = false, verified = true } = {}) {
  const sent = [];
  const waited = [];
  let route = null;
  const env = {
    _RECEIPT_PARAM: "receipt schema", _refuseUnnamedTab() {}, _assertTabOwnership() {}, _receiptToken: (value) => `token of ${value}`,
    _explicitReceipt: (args) => (args?.receipt ? { receipt: args.receipt } : {}), _getActiveReceipt: () => "R1", _noOwnershipCheck: new Set(),
    _preferAppleScript: profile, _extensionConnected: true, _primaryHasExtension: false, _profileExtensionVerified: verified,
    _waitForVerifiedProfileExtension: async (ms) => { waited.push(ms); return verified; },
    SESSION_ID: "S", currentSessionId: () => "c",
    sendToExtension: async (type, payload, ms) => { sent.push({ type, ...payload, ms }); return { index: 2 }; },
    safari: { withPageRoute: (given, run) => { route = given; return run(); }, hasOwnedTab: () => true, isTabFromExtension: () => true, appleScriptJSAllowed: async () => false },
    console: { error() {} },
  };
  const { _asPageTool } = new Function(...Object.keys(env), `${cut("const _PAGE_TOOLS = new Map(", "\n// SAFARI_MCP_TOOLS (idea from PR #204")}
    return { _asPageTool };`)(...Object.values(env));
  return { sent, waited, asTool: (name) => _asPageTool(name, ["what it does", { key: "a key" }, async () => "done"]), route: () => route };
}

test("the native tools take a receipt, and the extension is asked where that receipt's tab stands", async () => {
  for (const name of ["safari_native_click", "safari_native_hover", "safari_native_keyboard", "safari_native_type"]) {
    const app = calls();
    const [, schema, handler] = app.asTool(name);
    assert.deepEqual(schema, { key: "a key", receipt: "receipt schema" }, name);
    assert.equal(await handler({ receipt: "R9" }), "done");
    assert.deepEqual(await app.route().locate(5000), { index: 2 }, name);
    const [{ ms, ...question }] = app.sent;
    assert.deepEqual(question, { type: "get_tab_locus", receipt: "token of R9", sessionId: "S:c" }, name);
    assert.ok(ms > 4000 && ms <= 5000, `the question may take what the caller gives it, not ${ms} ms`);
  }
});

test("a profile waits for its own extension, and without it no other one is asked", async () => {
  for (const verified of [true, false]) {
    const app = calls({ profile: true, verified });
    await app.asTool("safari_native_click")[2]({});
    assert.deepEqual(await app.route().locate(5000), verified ? { index: 2 } : null);
    assert.deepEqual([app.waited, app.sent.length], [[5000], verified ? 1 : 0]);
  }
});

// ---------- the switch itself ----------

test("asking Safari whether AppleScript may run page scripts does not open a Safari that is closed", async () => {
  for (const running of [true, false]) {
    const ran = [];
    const { allowed } = wholeSafari({
      running, replaced: "function startHelper() {}\nasync function isSafariRunning() { return running; }",
      give: "allowed: appleScriptJSAllowed", promisify: () => async (command) => { ran.push(command); throw new Error("execution error: Safari got an error (8)"); },
    });
    assert.equal(await allowed(), running ? false : null);
    assert.deepEqual(ran, running ? ["osascript"] : []);
  }
});
