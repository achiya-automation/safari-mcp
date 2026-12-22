/**
 * A Mac with Safari windows, tabs and DOM pages on it, and the whole of safari.js over them. Only
 * what leaves the process is replaced, and the stand-ins act the way macOS and Safari do. A key goes
 * to the window in front, whatever window it names; a hover to the window it names; a press to the
 * first element with that id in any window. In each of these windows it reaches the selected tab.
 *
 * `app.call(tool)` runs a function of safari.js the way index.js does: its page scripts, and the
 * question where its tab stands, go to the extension, which knows the tab by its id wherever it is.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";
import { fakeWindows, TAB } from "./fake-windows.mjs";
import { answerMarkerScan, isMarkerScan, scriptWindowRef } from "./fake-safari-scripts.mjs";
import { wholeSafari } from "./whole-safari.mjs";

export const OURS = 7; // the extension's id for the session's tab
export const SHOP = "https://shop.example/cart";
export const COPIED = "what the user copied";
const MARKER = "MCP_sess0001_mine";

// Every page has the same elements with the same ids: the user may look at the same site.
function page(url) {
  const { window } = new JSDOM(`<body><form><button type="button" id="go">Buy</button><input id="email" value="ab"></form>
    <div id="note" tabindex="0" contenteditable="true">draft</div></body>`, { url, runScripts: "outside-only", pretendToBeVisual: true });
  window.Element.prototype.scrollIntoView = () => {};
  window.Element.prototype.getBoundingClientRect = () => ({ left: 10, top: 20, right: 110, bottom: 70, x: 10, y: 20, width: 100, height: 50 });
  window.document.elementFromPoint = () => window.document.getElementById("go");
  return window;
}
export function tab(id, url, title = `Tab ${id}`) {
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
export function mac({ profile = "", setting = false, locked = false, ...options } = {}) {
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
    if (is(/^tell application "Safari" to set bounds of (.+) to \{(-?\d+(?:, ?-?\d+){3})\}$/)) {
      const w = windowOf(hit[1]);
      return app.step(`resize ${w.id}`, () => { w.bounds = hit[2].split(",").map(Number); return ""; });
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
    give: "nativeClick, nativeHover, nativeType, nativeKeyboard, resizeWindow, emulate, resetEmulation, withPageRoute, state: _st",
  });
  app.safari = safari;
  Object.assign(safari.state(), { hasOwnedTab: true, activeTabIndex: 2, activeTabURL: SHOP, activeTabMarker: MARKER });

  // What index.js puts around a tool: its page scripts, and the question where its tab stands, go to
  // the extension, which knows the tab by its id wherever it is.
  app.call = (tool, id = OURS) => safari.withPageRoute({
    run: async (script) => app.step(/__mcpAx = \{/.test(script) ? "stamp" : "page script", () => {
      if (app.gone) return new Promise(() => {}); // the page is on its way to another address
      if (app.refuses) throw new Error("this page's Content-Security-Policy refuses every script but its own, so nothing was done.");
      const mine = app.windows.flatMap((w) => w.tabs).find((t) => t.id === id);
      return String(mine.page.eval(script) ?? "");
    }),
    locate: async () => { app.session = id; return app.ask(); },
  }, () => tool(safari));
  return app;
}

// ---------- the call in index.js ----------

const INDEX = readFileSync(new URL("../index.js", import.meta.url), "utf8");
const cut = (start, end) => {
  const from = INDEX.indexOf(start);
  const to = INDEX.indexOf(end, from + start.length);
  assert.ok(from >= 0 && to > from, `index.js has no ${start}`);
  return INDEX.slice(from, to);
};

/**
 * The way of a tool through index.js, over an extension that answers every command with `reply`:
 * what is sent to it, and the route that a tool of safari.js gets.
 */
export function calls({ profile = false, verified = true, reply = { index: 2 } } = {}) {
  const sent = [];
  const waited = [];
  let route = null;
  const env = {
    _RECEIPT_PARAM: "receipt schema", _refuseUnnamedTab() {}, _assertTabOwnership() {}, _receiptToken: (value) => `token of ${value}`,
    _explicitReceipt: (args) => (args?.receipt ? { receipt: args.receipt } : {}), _getActiveReceipt: () => "R1", _noOwnershipCheck: new Set(),
    _preferAppleScript: profile, _extensionConnected: true, _primaryHasExtension: false, _profileExtensionVerified: verified,
    _waitForVerifiedProfileExtension: async (ms) => { waited.push(ms); return verified; },
    SESSION_ID: "S", currentSessionId: () => "c", _commandTimeouts: { evaluate: 30000 }, extensionOrFallback() {},
    sendToExtension: async (type, payload, ms) => { sent.push({ type, ...payload, ms }); return reply; },
    safari: { withPageRoute: (given, run) => { route = given; return run(); }, hasOwnedTab: () => true, isTabFromExtension: () => true, appleScriptJSAllowed: async () => false },
    console: { error() {} },
  };
  const { _asPageTool } = new Function(...Object.keys(env), `${cut("function _pageRefusedScripts(", "\n// The cookie / localStorage / sessionStorage tools")}
    ${cut("const _PAGE_TOOLS = new Map(", "\n// SAFARI_MCP_TOOLS (idea from PR #204")}
    return { _asPageTool };`)(...Object.values(env));
  return { sent, waited, asTool: (name) => _asPageTool(name, ["what it does", { key: "a key" }, async () => "done"]), route: () => route };
}
