/**
 * What the face tests share: a window with the extension's plain scripts in it, a fake Safari around them, a clock that
 * is moved by hand, and a server that speaks the control channel with the real server's own signing code.
 *
 * `fetch` is a function here and never touches the network, so no test can reach a Safari MCP that runs on this Mac.
 */
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { JSDOM } from "jsdom";
import { createChallengeStore, hmacHex, issueChallenge, verifyRequest } from "../src/bridge-challenge.js";
import { messages, NOW, SAMPLES } from "../scripts/preview-popup.mjs";

export const TOKEN = "a1".repeat(32);
export const OTHER_TOKEN = "b2".repeat(32);
export const read = (path) => readFileSync(new URL(`../extension/${path}`, import.meta.url), "utf8");
export const manifest = JSON.parse(read("manifest.json"));

/** The status of one of the states in scripts/preview-popup.mjs. */
export function sampleStatus(name) {
  const sample = SAMPLES.find((one) => one.name === name);
  assert.ok(sample?.status, `no state is called "${name}"`);
  return structuredClone(sample.status);
}
export const RESTING = SAMPLES[0].status;

const contexts = new WeakMap(); // window -> where its scripts run
export function plainWindow(html = "<!doctype html><title></title>") {
  const dom = new JSDOM(html, { runScripts: "outside-only", url: "safari-web-extension://test/popup/popup.html" });
  contexts.set(dom.window, dom.getInternalVMContext());
  return dom.window;
}

/** Runs code as one more plain script of the page: in the scope all of them share, where declaring a name twice is an error. */
export const runCode = (window, code, filename) => new vm.Script(code, { filename }).runInContext(contexts.get(window));
export const run = (window, ...paths) => { for (const path of paths) runCode(window, read(path), `extension/${path}`); };

// ---------- time ----------

// Everything that waits only for promises is done after a few turns of the event loop.
export async function settle() {
  for (let turn = 0; turn < 6; turn += 1) await new Promise((resolve) => setImmediate(resolve));
}

/** Replaces a window's timers. Nothing passes by itself: `pass(ms)` runs what becomes due, in order. */
export function clock(window, start = NOW) {
  let now = start;
  let ids = 0;
  const timers = new Map();
  const add = (every) => (run, ms = 0, ...values) => {
    timers.set(++ids, { at: now + Math.max(0, Number(ms) || 0), run: () => run(...values), every: every ? Math.max(1, ms) : 0 });
    return ids;
  };
  window.Date.now = () => now;
  window.setTimeout = add(false);
  window.setInterval = add(true);
  window.clearTimeout = window.clearInterval = (id) => { timers.delete(id); };
  return {
    now: () => now,
    timers: () => timers.size,
    async pass(ms) {
      const end = now + ms;
      await settle();
      for (;;) {
        const [id, next] = [...timers].filter(([, timer]) => timer.at <= end).sort((a, b) => a[1].at - b[1].at || a[0] - b[0])[0] || [];
        if (!next) break;
        now = Math.max(now, next.at);
        if (next.every) next.at = now + next.every;
        else timers.delete(id);
        next.run();
        await settle();
      }
      now = end;
    },
  };
}

// ---------- the server ----------

const CONTROL = "/control/v1/";
const aborted = () => Object.assign(new Error("The operation was aborted."), { name: "AbortError" });

/**
 * mode     "new" | "old" (no control routes, as before this release) | "off" (nobody listens)
 * order    called with the path of every POST; it may change the status
 * connect  what /connect answers: 200, or 403 for a profile this server does not want
 */
export function fakeServer({ token = TOKEN, port = 9224, status = RESTING, mode = "new", order = () => {}, connect = 200 } = {}) {
  const keys = { "/challenge": token, [`${CONTROL}challenge`]: hmacHex(token, "safari-mcp-control-v1") };
  const open = new Set(); // questions that are held until something changes
  const server = {
    mode, status: structuredClone(status), order, connect, asked: [], sent: [], refuse: false, nonces: createChallengeStore(),
    /** What the server does when it starts again: it no longer knows the nonces it gave out. */
    restart() { server.nonces = createChallengeStore(); },
    /** Something a person could see changed. */
    change(changes) {
      server.status = { ...server.status, ...structuredClone(changes), rev: server.status.rev + 1 };
      server.release();
    },
    /** The time is up for everything that is held. */
    release() { for (const answer of [...open]) answer(); },
    held: () => open.size,
    /** What the toolbar button and the popover asked for, without the background's own traffic. */
    control: () => server.asked.filter((one) => one.includes(CONTROL)).map((one) => one.replace(CONTROL, "")),
    async fetch(address, init = {}) {
      if (init.signal?.aborted) throw aborted();
      const url = new URL(address);
      if (url.protocol !== "http:") return new Response("", { status: 404 });
      if (server.mode === "off" || Number(url.port) !== port) throw new TypeError("Load failed");
      const control = url.pathname.startsWith(CONTROL);
      const method = init.method || "GET";
      server.asked.push(`${method} ${url.pathname}`);
      server.sent.push({ address, headers: Object.fromEntries(new Headers(init.headers)) });
      if (control && server.mode === "old") return new Response("Not found", { status: 404 });
      if (url.pathname in keys) {
        return Response.json(issueChallenge(server.nonces, keys[url.pathname], url.searchParams.get("c"), port));
      }
      const headers = new Headers(init.headers);
      const signed = verifyRequest(server.nonces, control ? keys[`${CONTROL}challenge`] : token, {
        nonce: headers.get("X-Safari-MCP-Nonce"), proof: headers.get("X-Safari-MCP-Proof"),
        workerId: headers.get("X-Safari-MCP-Worker"), port, method, path: url.pathname,
      });
      if (!signed || server.refuse) return Response.json({ error: "Unauthorized" }, { status: 401 });
      if (!control) return bridge(url.pathname, init.signal);
      const [, name, value] = /^([a-z-]+)(?:\/(.*))?$/.exec(url.pathname.slice(CONTROL.length)) || [];
      if (name === "watch" && Number(value) === server.status.rev) await hold(init.signal);
      const done = method === "POST" ? server.order(url.pathname.slice(CONTROL.length), server) : true;
      return Response.json(server.status, { status: done === false ? 409 : 200 });
    },
  };
  function hold(signal) {
    return new Promise((resolve, reject) => {
      const answer = () => { open.delete(answer); resolve(); };
      open.add(answer);
      signal?.addEventListener("abort", () => {
        open.delete(answer);
        reject(aborted());
      });
    });
  }
  // The routes the background uses, as far as a connection without a command needs them.
  async function bridge(path, signal) {
    if (path === "/poll") {
      await hold(signal);
      return new Response(null, { status: 204, headers: server.mode === "old" ? {} : { "X-Safari-MCP-Control-Rev": String(server.status.rev) } });
    }
    return Response.json({}, { status: path === "/connect" ? server.connect : 200 });
  }
  return server;
}

// ---------- Safari ----------

// The same results as WebCrypto without its threads, so that "everything has settled" is a fact and not a guess.
const subtle = {
  importKey: async (_format, bytes) => Buffer.from(bytes),
  sign: async (_name, key, bytes) => Uint8Array.from(createHmac("sha256", key).update(bytes).digest()).buffer,
};

export function event() {
  const listeners = [];
  return {
    listeners,
    addListener: (listener) => { listeners.push(listener); },
    fire: (...values) => listeners.map((listener) => listener(...values)),
  };
}

function area(kept) {
  return {
    kept,
    get: async (keys) => Object.fromEntries([keys].flat().filter((key) => key in kept).map((key) => [key, structuredClone(kept[key])])),
    set: async (values) => { for (const [key, value] of Object.entries(values)) kept[key] = structuredClone(value); },
    remove: async (keys) => { for (const key of [keys].flat()) delete kept[key]; },
  };
}

/**
 * The part of the `browser` object these scripts use.
 * `session: null` is a Safari without storage.session; `background` answers runtime.sendMessage.
 * `sites` true, false (nobody has been asked yet) or "denied" (no, in Safari's settings); `grant` what the person says.
 */
export function fakeBrowser({
  lang = "en", local = {}, session = {}, sites = true, tabs = [], background = () => undefined, grant = true, native = undefined,
} = {}) {
  const button = { icon: null, title: null, badge: null, calls: [], opened: 0 };
  const menu = [];
  const alarms = {};
  const browser = {
    button, menu, set: alarms, sent: [], sites, asked: 0,
    /** An alarm that rings once is gone when it has rung. */
    ring: (name) => { delete alarms[name]; browser.alarms.onAlarm.fire({ name }); },
    storage: { local: area(local), ...(session && { session: area(session) }) },
    i18n: { getMessage: messages(lang) },
    runtime: {
      getURL: (path) => `safari-web-extension://test/${path}`,
      getManifest: () => manifest,
      sendMessage: async (message) => {
        browser.sent.push(structuredClone(message));
        return background(message);
      },
      ...(native && { sendNativeMessage: native }),
      onMessage: event(), onConnect: event(), onStartup: event(), onInstalled: event(),
    },
    permissions: {
      contains: async ({ origins }) => {
        assert.deepEqual([...origins], ["*://*/*"], "WebKit does not recognise <all_urls> in a permission it stored");
        return browser.sites === true;
      },
      // Safari asks the person only for what the manifest names, letter by letter, and no more once its settings say no.
      // In both cases it answers yes and gives nothing (measured in WebKit).
      request: async ({ origins }) => {
        if (browser.sites === "denied" || !origins.every((one) => manifest.host_permissions.includes(one))) return true;
        browser.asked += 1;
        browser.sites = grant;
        return grant;
      },
      onAdded: event(), onRemoved: event(),
    },
    tabs: { query: async () => tabs, get: async (id) => tabs.find((tab) => tab.id === id), onRemoved: event(), onUpdated: event(), onCreated: event(), onActivated: event(), onReplaced: event() },
    windows: { getAll: async () => [], onRemoved: event(), onFocusChanged: event(), onCreated: event() },
    webNavigation: { onCreatedNavigationTarget: event() },
    scripting: {},
    alarms: {
      create: (name, options) => { alarms[name] = { ...options }; },
      clear: async (name) => { delete alarms[name]; return true; },
      onAlarm: event(),
    },
    action: {
      setIcon: async ({ path }) => { button.icon = path; button.calls.push("icon"); },
      setTitle: async ({ title }) => { button.title = title; button.calls.push("title"); },
      setBadgeText: async ({ text }) => { button.badge = text; button.calls.push("badge"); },
      setBadgeBackgroundColor: async () => { button.calls.push("color"); },
      openPopup: async () => { button.opened += 1; },
    },
    menus: {
      removeAll: async () => { menu.length = 0; },
      create: (item) => { menu.push({ ...item }); return item.id; },
      onClicked: event(),
    },
    commands: { onCommand: event() },
  };
  return browser;
}

function equip(window, browser, server) {
  Object.defineProperty(window.crypto, "subtle", { value: subtle });
  Object.assign(window, { browser, chrome: browser, fetch: server.fetch, Response, Headers });
  // Scripts that log only add noise to a test run.
  window.console.log = window.console.warn = () => {};
  return clock(window);
}

/** The background page: every script of the manifest, in its order, in one scope. */
export async function backgroundPage({ server = fakeServer(), browser = fakeBrowser({ local: { mcpPairedBridgeTokenV1: TOKEN } }), scripts = manifest.background.scripts } = {}) {
  const window = plainWindow("<!doctype html>");
  const time = equip(window, browser, server);
  run(window, ...scripts);
  await time.pass(0); // the scripts put their first steps off with a timer of 0 ms
  return {
    window, browser, server, time, button: browser.button,
    /** A message to the background; resolves to the first answer a listener gives. */
    message: async (note, sender = {}) => Promise.race(browser.runtime.onMessage.fire(note, sender, () => {}).filter((answer) => answer?.then).concat(settle())),
  };
}

/** The popover, opened from popup.html with the scripts that page names. */
export async function popover({ server = fakeServer(), browser = fakeBrowser({ local: { mcpPairedBridgeTokenV1: TOKEN } }), language } = {}) {
  const html = read("popup/popup.html");
  const window = plainWindow(html);
  const time = equip(window, browser, server);
  if (language) Object.defineProperty(window.navigator, "language", { value: language });
  const page = { window, browser, server, time, document: window.document, closed: false };
  window.close = () => { page.closed = true; };
  const paths = [...html.matchAll(/<script defer src="([^"]+)"><\/script>/g)].map(([, path]) => new URL(path, "http://x/popup/").pathname.slice(1));
  assert.ok(paths.length >= 5, "popup.html names its scripts");
  run(window, ...paths);
  await settle();
  const shown = (selector) => {
    const element = page.document.querySelector(selector);
    return element && !element.closest("[hidden]") ? element.textContent : "";
  };
  return Object.assign(page, {
    shown,
    sentence: () => shown(".sentence"),
    detail: () => shown(".detail"),
    /** Every button a person can see, by its words. */
    buttons: () => [...page.document.querySelectorAll("button")].filter((one) => !one.closest("[hidden]")).map((one) => one.textContent),
    async press(words) {
      const button = [...page.document.querySelectorAll("button")].find((one) => !one.closest("[hidden]") && one.textContent === words);
      assert.ok(button, `no button says "${words}"; there are: ${page.buttons().join(", ")}`);
      button.click();
      await settle();
    },
    async key(key, { target = page.document.activeElement || page.document.body, code = "", ...more } = {}) {
      const event = new window.KeyboardEvent("keydown", { key, code, bubbles: true, cancelable: true, ...more });
      target.dispatchEvent(event);
      await settle();
      return event;
    },
  });
}
