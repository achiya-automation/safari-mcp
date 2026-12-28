/**
 * The whole server, called by a real MCP client, with a Safari that is not there.
 *
 * startSafari() runs this checkout's index.js from a copy, with a home folder of its own, free ports, and a stand-in for
 * every program through which the server could reach the Mac (the native helper, osascript, pgrep, open, ioreg,
 * screencapture, the clipboard): to it, Safari runs, and only the extension answers. A scripted extension connects to
 * the bridge as the real one does, takes one command at a time (several side by side with `lanes`), and answers for tabs
 * that live in this file. Its evaluate is the extension's own code, cut out of background.js, and its refusals are the
 * extension's own words.
 */
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { chmodSync, copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { freePort } from "./free-port.mjs";

const CHECKOUT = fileURLToPath(new URL("..", import.meta.url));
const background = readFileSync(join(CHECKOUT, "extension/background.js"), "utf8");
export const EXTENSION_BUILD = readFileSync(join(CHECKOUT, "src/worker-upgrade.js"), "utf8").match(/EXTENSION_BUILD = "([^"]+)"/)[1];
export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const originOf = (url) => { try { return new URL(url).origin; } catch { return ""; } };
const safeUrl = (url) => (/^https?:/.test(url) ? originOf(url) + new URL(url).pathname : url);

/** A refusal in the extension's own words: it fails here when those words change there. */
const refusal = (text) => {
  assert.ok(background.includes(text), `the extension no longer says: ${text}`);
  return new Error(text);
};

// ---------- the extension's evaluate, for real ----------

const TOP_LEVEL = new Map(); // every top-level function and one-line const of background.js, by name
for (const m of background.matchAll(/^(?:async )?function (\w+)\(|^const (\w+) = /gm)) {
  const name = m[1] || m[2];
  if (TOP_LEVEL.has(name)) continue;
  const end = m[1] ? background.indexOf("\n}\n", m.index) + 2 : background.indexOf("\n", m.index);
  TOP_LEVEL.set(name, background.slice(m.index, end));
}

function dependencies(source, provided) {
  const seen = new Set(provided);
  const out = [];
  const scan = (text) => {
    for (const [name, definition] of TOP_LEVEL) {
      if (seen.has(name) || !new RegExp(`\\b${name}\\b`).test(text)) continue;
      seen.add(name);
      out.push(definition);
      scan(definition);
    }
  };
  scan(source);
  return out.join("\n");
}

function extensionEvaluate(browser, budgetMs) {
  const start = background.indexOf('    case "evaluate": {');
  const end = background.indexOf("    // --- Screenshot ---", start);
  assert.ok(start >= 0 && end > start, "the extension's evaluate command moved");
  const command = background.slice(start, end);
  const provided = ["getActiveTab", "resolveFrameId", "EVAL_BUDGET_MS", "MAIN_WORLD_INJECT_MS"];
  return new Function("browser", ...provided,
    `${dependencies(command, provided)}
    return async (tabId, targetTab, payload) => { switch ("evaluate") {\n${command}\n} };`
  )(browser, async () => ({ id: 0 }), async (_tab, frame) => (Number.isInteger(frame) ? frame : 0), budgetMs, Math.min(3000, budgetMs));
}

// ---------- tabs ----------

/**
 * What an address shows. Every part is optional:
 *   title, text       what the page says (text may be a function of the tab)
 *   elements          { "#selector": { tag, text, value, options, href, popup, click(tab, safari) } }: a click on one with `href` opens it
 *   redirect          the page sends the tab on to this address
 *   loadMs            the page takes this long to arrive
 *   refuses           "scripts": a policy with no eval and no inline script (github.com); "eval": inline scripts still run
 *   stuck             true: the page answers nothing; "by the script": it answered until the script came; "heard late": the
 *                     same, but its answer is read only once the time of the script is over
 *   vars              variables of the page's own JavaScript
 */
const DEFAULT_PAGE = {};

export class FakeSafari {
  constructor({ sites = {}, budgetMs = 25_000, oldClose = false } = {}) {
    this.sites = sites;
    this.oldClose = oldClose; // an older build held close_tab to the receipt's origin
    this.tabs = [];
    this.commands = [];
    this.effects = []; // what page scripts recorded with __post()
    this.receipts = new Map(); // token → { tab, origin }
    this.current = new Map(); // session → tab
    this.storage = new Map(); // origin → what its pages keep in localStorage
    this.nextId = 1;
    this.before = null; // a test's hook: runs before each command, and may throw
    this.open("https://user.test/reading"); // the user's own tab, in front
    this._evaluate = extensionEvaluate({
      scripting: {
        executeScript: async ({ target, world = "ISOLATED", func, args = [] }) => {
          const on = this.tabs.find((tab) => tab.id === target.tabId);
          if (this.site(on.url).stuck) await new Promise(() => {});
          const context = this._worlds(on)[world];
          const result = await vm.runInContext(`(${func})`, context)(...args);
          return [{ frameId: 0, result: structuredClone(result) }];
        },
      },
      tabs: {
        sendMessage: async (tabId, message) => {
          const { stuck } = this.site(this.tabs.find((tab) => tab.id === tabId).url);
          if (!stuck) throw new Error("Could not establish connection. Receiving end does not exist.");
          if (message.type === "mcp-content-ping" && stuck === "heard late") await sleep(budgetMs + 20);
          if (message.type === "mcp-content-ping" && stuck !== true) return true;
          return new Promise(() => {});
        },
        query: async () => this.tabs,
      },
    }, budgetMs);
  }

  /** The tabs a session opened and has not closed: everything but the user's own. */
  get opened() { return this.tabs.filter((tab) => tab.session); }
  sent(type) { return this.commands.filter((command) => command.type === type); }

  site(url) {
    const [address] = url.split("#");
    return this.sites[address] || this.sites[address.split("?")[0]] || DEFAULT_PAGE;
  }

  open(url, session = null) {
    const tab = { id: this.nextId++, session, url: "about:blank", history: [], worlds: null, loading: null };
    this.tabs.push(tab);
    if (url) this.load(tab, url);
    return tab;
  }

  /** The address is accepted at once; the page, and where it sends the tab on to, may take a while. */
  load(tab, url) {
    const site = this.site(url);
    if (tab.url !== "about:blank") tab.history.push(tab.url);
    tab.url = url;
    tab.worlds = null;
    const arrive = () => {
      tab.loading = null;
      tab.worlds = null;
      if (site.redirect) tab.url = site.redirect;
    };
    tab.loading = null;
    if (site.loadMs) tab.loading = sleep(site.loadMs).then(() => { if (tab.url === url) arrive(); });
    else arrive();
  }

  title(tab) { return tab.loading ? "" : this.site(tab.url).title ?? `Title of ${safeUrl(tab.url)}`; }
  text(tab) {
    if (tab.loading) return "";
    const { text = `Text of ${safeUrl(tab.url)}` } = this.site(tab.url);
    return typeof text === "function" ? text(tab, this) : text;
  }
  element(tab, selector) { return tab.loading ? undefined : this.site(tab.url).elements?.[selector]; }

  // The page's own JavaScript world and the extension's world beside it, over one document.
  _worlds(tab) {
    if (tab.worlds) return tab.worlds;
    const safari = this;
    const { refuses, vars = {} } = this.site(tab.url);
    const url = tab.loading && !tab.history.length ? "about:blank" : tab.url; // what a new tab shows until its page arrives
    const element = (selector) => {
      const found = safari.element(tab, selector);
      return found ? {
        tagName: found.tag || "DIV", innerText: found.text || "", textContent: found.text || "", value: found.value,
        scrollIntoView() {}, click: () => { found.click?.(tab, safari); },
      } : null;
    };
    const document = Object.assign(new EventTarget(), {
      cookie: "seen=1",
      createElement: () => ({ textContent: "", nonce: "", remove() {} }),
      querySelector: (selector) => element(selector),
      querySelectorAll: (selector) => [element(selector)].filter(Boolean),
      documentElement: {
        appendChild: (script) => {
          if (refuses === "scripts") return;
          try { vm.runInContext(String(script.textContent), tab.worlds.MAIN); } catch (error) { if (error?.name !== "SyntaxError") throw error; }
        },
      },
    });
    Object.defineProperties(document, {
      title: { get: () => safari.title(tab) },
      readyState: { get: () => (tab.loading && url !== "about:blank" ? "loading" : "complete") },
      body: { value: { get innerText() { return safari.text(tab); } } },
    });
    const kept = this.storage.get(originOf(url)) || this.storage.set(originOf(url), new Map()).get(originOf(url));
    const localStorage = { getItem: (key) => kept.get(key) ?? null, setItem: (key, value) => { kept.set(key, String(value)); } };
    const world = (name, globals, strings) => {
      const context = vm.createContext({
        Event, console, crypto, clearTimeout, setTimeout: (run, ms, ...rest) => { const t = setTimeout(run, ms, ...rest); t.unref(); return t; },
        document, localStorage, location: { href: url, origin: originOf(url) }, __post: (what) => { safari.effects.push(`${name}:${what}`); }, ...globals,
      }, { codeGeneration: { strings } });
      context.window = context;
      return context;
    };
    tab.worlds = { MAIN: world("page", vars, !refuses), ISOLATED: world("beside", {}, true) };
    return tab.worlds;
  }

  // ---------- receipts ----------

  issue(tab, origin = originOf(tab.url)) {
    for (const [token, held] of this.receipts) if (held.tab === tab) this.receipts.delete(token); // the newest one only
    const token = randomBytes(24).toString("base64url");
    this.receipts.set(token, { tab, origin });
    return token;
  }

  _receiptOf(tab) {
    for (const [token, held] of this.receipts) if (held.tab === tab && held.origin === originOf(tab.url)) return token;
    return undefined;
  }

  _target(type, payload) {
    if (type === "new_tab" || type === "list_tabs") return null;
    if (payload.receipt) {
      const held = this.receipts.get(payload.receipt);
      if (!held) throw new Error("Tab safety: this extension has no record of that receipt. Open the tab again with safari_new_tab.");
      if (!this.tabs.includes(held.tab)) throw refusal("Tab safety: the receipt's tab is closed. Open a new one with safari_new_tab.");
      const mayMove = type === "get_tab_receipt" || (type === "close_tab" && !this.oldClose);
      if (!mayMove && held.origin !== originOf(held.tab.url)) throw refusal("Tab safety: receipt is not valid for this origin.");
      return held.tab;
    }
    return this.current.get(payload.sessionId) || this.tabs[0];
  }

  // ---------- commands ----------

  async handle(type, payload = {}) {
    this.commands.push({ type, payload, at: Date.now() });
    await this.before?.(type, payload);
    const tab = this._target(type, payload);
    const run = this[`_${type}`];
    if (!run) throw new Error(`Unknown command: ${type}`);
    const reads = ["read_page", "read_file", "get_source", "snapshot", "screenshot", "wait_for", "get_element", "query_all", "list_tabs", "new_tab", "get_tab_receipt", "extract_links", "list_frames"];
    if (tab && !reads.includes(type) && !payload.receipt && !tab.session) {
      throw new Error(`Tab safety: refusing "${type}" - not opened by this MCP session. Use safari_new_tab first or provide its receipt.`);
    }
    if (tab && payload.receipt) this.current.set(payload.sessionId, tab);
    return run.call(this, tab, payload);
  }

  _landed(tab) { return { title: this.title(tab), url: tab.url }; }
  _row(tab) {
    return { title: this.title(tab), safeUrl: safeUrl(tab.url), ...(this._receiptOf(tab) ? { receipt: this._receiptOf(tab) } : {}), tabIndex: this.tabs.indexOf(tab) + 1 };
  }

  async _new_tab(_none, { url = "", sessionId }) {
    const tab = this.open("", sessionId);
    this.current.set(sessionId, tab);
    // The receipt is for the address that was asked for; a redirect moves the tab on afterwards.
    const receipt = this.issue(tab, originOf(url));
    if (url) this.load(tab, url);
    return { title: "", safeUrl: safeUrl(url || "about:blank"), receipt, tabIndex: this.tabs.indexOf(tab) + 1 };
  }
  _close_tab(tab) {
    this.tabs.splice(this.tabs.indexOf(tab), 1);
    for (const [session, current] of this.current) if (current === tab) this.current.delete(session);
    return "Tab closed";
  }
  _switch_tab(tab, { index, receipt, sessionId }) {
    const target = receipt ? tab : this.tabs[index - 1];
    if (!target) return `Tab not found at index ${index}`;
    if (!target.session) throw new Error('Tab safety: refusing "switch_tab" - not opened by this MCP session. Use safari_new_tab first.');
    this.current.set(sessionId, target);
    return { ...this._row(target), owned: true };
  }
  _list_tabs() { return this.tabs.map((tab, i) => { const { tabIndex: _drop, ...row } = this._row(tab); return { index: i + 1, ...row, active: i === 0 }; }); }
  _get_tab_receipt(tab, { sessionId }) {
    if (!/^https?:/.test(tab.url)) throw refusal("Cannot issue a receipt for this tab URL");
    this.current.set(sessionId, tab);
    return { index: this.tabs.indexOf(tab) + 1, safeUrl: safeUrl(tab.url), receipt: this.issue(tab) };
  }
  _mark_tab() { return true; }

  async _navigate(tab, { url }) { this.load(tab, url); await tab.loading; return this._landed(tab); }
  async _navigate_and_read(tab, { url }) { await this._navigate(tab, { url }); return this._read_page(tab, {}); }
  async _go_back(tab) { const url = tab.history.pop(); if (url) { this.load(tab, url); tab.history.pop(); } await tab.loading; return this._landed(tab); }
  async _reload(tab) { this.load(tab, tab.url); tab.history.pop(); await tab.loading; return this._landed(tab); }

  _read_page(tab, { selector }) {
    if (!selector) return JSON.stringify({ title: this.title(tab), url: tab.url, text: this.text(tab) });
    const element = this.element(tab, selector);
    return element ? element.value || element.text || "" : `Element not found: ${selector}`;
  }
  _get_source(tab) { return `<html><title>${this.title(tab)}</title><body>${this.text(tab)}</body></html>`; }
  _snapshot(tab, { gen }) {
    const lines = Object.entries(this.site(tab.url).elements || {}).map(([, el], i) => `<${(el.tag || "div").toLowerCase()} ref="${gen}_${i}">${el.text || ""}</${(el.tag || "div").toLowerCase()}>`);
    return [`<main>${this.title(tab)}</main>`, ...lines].join("\n");
  }
  _get_element(tab, { selector }) {
    const element = this.element(tab, selector);
    return element ? JSON.stringify({ tag: element.tag || "DIV", text: element.text || "", visible: true }) : `Element not found: ${selector}`;
  }
  _query_all(tab, { selector }) {
    const element = this.element(tab, selector);
    return JSON.stringify(element ? [{ index: 0, tag: element.tag || "DIV", text: element.text || "" }] : []);
  }
  _extract_links() { return JSON.stringify([]); }
  _list_frames(tab) { return [{ index: 0, frameId: 0, url: tab.url, textLength: this.text(tab).length }]; }
  _screenshot() { return JPEG; }

  async _wait_for(tab, { selector, text, timeout = 10_000 }) {
    const deadline = Date.now() + timeout;
    while (Date.now() < deadline) {
      if (selector && this.element(tab, selector)) return `Found: ${selector}`;
      if (text && this.text(tab).includes(text)) return `Found text: ${text}`;
      await sleep(20);
    }
    return `TIMEOUT after ${timeout}ms waiting for ${selector ? `selector: ${selector}` : `text: ${text}`}`;
  }
  async _click(tab, { selector, text }) {
    const element = this.element(tab, selector) || Object.values(this.site(tab.url).elements || {}).find((el) => text && el.text === text);
    if (!element) return `Element not found: ${selector || text}`;
    element.click?.(tab, this);
    if (!element.href) return `Clicked: ${element.tag || "DIV"}`;
    this.load(tab, element.href);
    await tab.loading;
    return `Navigated to: ${element.href}`;
  }
  async _click_and_read(tab, { selector, text }) {
    const element = this.element(tab, selector) || Object.values(this.site(tab.url).elements || {}).find((el) => text && el.text === text);
    const said = await this._click(tab, { selector, text });
    if (!element) return said;
    await tab.loading;
    return JSON.stringify({ ...this._landed(tab), clicked: `${element.tag || "DIV"} "${element.text || ""}"`, text: this.text(tab) });
  }
  async _click_open_popup(tab, { selector, sessionId }) {
    const { popup } = this.element(tab, selector) || {};
    if (!popup) throw refusal("No HTTP(S) popup URL was captured; the one-shot click was not retried");
    return { clicked: true, popupOpened: true, ...await this._new_tab(null, { url: popup, sessionId }) };
  }
  _fill(tab, { selector, value }) {
    const element = this.element(tab, selector);
    if (!element) return `Element not found: ${selector}`;
    element.value = value;
    return `Filled: ${element.tag || "INPUT"}`;
  }
  _select_option(tab, { selector, value }) {
    const list = this.element(tab, selector);
    if (!list) return `Element not found: ${selector}`;
    if (!list.options.includes(value)) return `${refusal("Nothing was chosen: this list has no").message} "${value}". It has: ${list.options.join(" | ")}`;
    list.value = value;
    return `Selected: "${value}" (index ${list.options.indexOf(value)})`;
  }
  _press_key(tab, { key }) { return `Pressed: ${key}`; }
  _scroll(tab, { direction = "down", amount = 500 }) { return `Scrolled ${direction} ${amount}px`; }
}
// One pixel, a real JPEG header, so that its size can be read.
const JPEG = "/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AVN//2Q==";

// ---------- the extension's side of the bridge ----------

function connectExtension({ port, token, profile, safari, lanes }) {
  const newWorker = () => randomBytes(16).toString("hex");
  const headers = { Origin: "safari-web-extension://0123ABCD-test", "X-Safari-MCP-Token": token, "X-Safari-MCP-Worker": newWorker() };
  const line = new AbortController();
  const request = (method, path, body) => fetch(`http://127.0.0.1:${port}${path}`, {
    method, headers: { ...headers, ...(body ? { "Content-Type": "application/json" } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}),
    signal: line.signal,
  });
  const connect = async () => {
    const hello = await request("POST", `/connect?verifier=existing-tab-v1&protocol=popup-opener-lease-v2&build=${EXTENSION_BUILD}${lanes ? "&can=lanes" : ""}`);
    assert.equal(hello.status, 200, `the bridge refused the extension: ${hello.status}`);
    if (profile) assert.equal((await request("POST", "/extension-verified")).status, 200);
  };
  let stopped = false;
  // Side by side: one row for each lane, and a beat that names what runs.
  const rows = new Map();
  const running = new Set();
  let beat = null;
  const beside = (id, lane, work) => {
    running.add(id);
    beat ??= setInterval(() => { if (running.size) request("POST", "/heartbeat", { running: [...running] }).catch(() => {}); }, 5000).unref();
    rows.set(lane, (rows.get(lane) || Promise.resolve()).then(work).finally(() => running.delete(id)));
  };
  const loop = async (worker = headers["X-Safari-MCP-Worker"]) => {
    const isGone = () => stopped || worker !== headers["X-Safari-MCP-Worker"];
    while (!isGone()) {
      const answer = await request("GET", "/poll").catch(() => null);
      if (!answer) { if (stopped) return; await sleep(50); continue; }
      if (answer.status === 409) { await connect(); continue; }
      if (answer.status !== 200) continue;
      const { id, type, payload, lane } = await answer.json(); // a lane only where several run side by side
      const work = async () => {
        let reply;
        try {
          const result = await (type === "evaluate" ? evaluateFor(safari, payload) : safari.handle(type, payload));
          reply = { type: "response", id, result: result ?? null };
        } catch (error) {
          reply = { type: "response", id, error: String(error?.message || error) };
        }
        if (!isGone()) await request("POST", "/result", reply).catch(() => {});
      };
      if (lane) beside(id, lane, work);
      else await work();
    }
  };
  const start = () => { void loop(); };
  return {
    connect, start, stop: () => { stopped = true; },
    /** Safari itself is gone, and with it the request that was open. */
    die: () => { stopped = true; line.abort(); },
    /**
     * Safari took the background page and gave the extension a new one. What the old one had in hand is never answered.
     * Loading takes Safari a moment, so the server meets the new one after the last word of the old one.
     */
    restart: async () => { headers["X-Safari-MCP-Worker"] = newWorker(); await sleep(5); await connect(); start(); },
  };
}

// evaluate has the extension's own code behind it, which needs the tab it was given.
async function evaluateFor(safari, payload) {
  safari.commands.push({ type: "evaluate", payload, at: Date.now() });
  await safari.before?.("evaluate", payload);
  const tab = safari._target("evaluate", payload);
  if (!tab.session && !payload.receipt) throw new Error('Tab safety: refusing "evaluate" - not opened by this MCP session. Use safari_new_tab first or provide its receipt.');
  if (payload.receipt) safari.current.set(payload.sessionId, tab);
  return safari._evaluate(tab.id, { id: tab.id, url: tab.url }, payload);
}

// ---------- the server ----------

const STAND_INS = ["osascript", "pgrep", "open", "ioreg", "screencapture", "ps", "pbcopy", "pbpaste", "codesign", "sqlite3"];

/** This checkout, copied to `root` with stand-ins for every program it would call. */
function installServer(root) {
  const bin = join(root, "bin");
  const app = join(root, "app");
  mkdirSync(bin);
  mkdirSync(app);
  mkdirSync(join(root, "home"));
  for (const name of STAND_INS) {
    // To the server, Safari is running unless `closed` exists, the screen is unlocked unless `locked` does, and AppleScript
    // may run no script in a page, as on every new Mac.
    const says = {
      pgrep: `[ -e "${root}/closed" ] && exit 1; case "$*" in *Safari) echo 4242; exit 0 ;; esac; exit 1`,
      ps: `case "$*" in *lstart*) echo "Tue Dec 22 12:00:00 2026"; exit 0 ;; esac; exit 1`,
      ioreg: `[ -e "${root}/locked" ] && echo "<key>CGSSessionScreenIsLocked</key><true/>"; exit 0`,
      osascript: `case "$*" in *'do JavaScript "1" in document 1'*|*'then return (id of w as text) & "|"'*) ;; *) echo osascript >> "${root}/called" ;; esac
echo "execution error: Safari got an error: You must enable 'Allow JavaScript from Apple Events'. (8)" >&2; exit 1`,
    }[name] || `echo "${name}" >> "${root}/called"; exit 1`;
    writeFileSync(join(bin, name), `#!/bin/sh\n${says}\n`);
    chmodSync(join(bin, name), 0o755);
  }
  mkdirSync(join(app, "src"));
  for (const file of [...readdirSync(CHECKOUT), ...readdirSync(new URL("../src/", import.meta.url)).map((name) => `src/${name}`)]) {
    if (!/\.js$/.test(file) || file === "eslint.config.js") continue;
    // What reads a PDF reaches no Safari and nothing else of this Mac, and runs as it is.
    if (file === "src/pdf-text.js") { copyFileSync(join(CHECKOUT, file), join(app, file)); continue; }
    writeFileSync(join(app, file), readFileSync(join(CHECKOUT, file), "utf8")
      .replace(/"\/(?:usr\/s?bin|bin)\/(\w+)"/g, (path, name) => (STAND_INS.includes(name) ? JSON.stringify(join(bin, name)) : path))
      .replaceAll("/tmp/safari-mcp-profile.log", join(root, "profile.log")));
  }
  copyFileSync(join(CHECKOUT, "package.json"), join(app, "package.json"));
  for (const folder of ["extension", "skills"]) cpSync(join(CHECKOUT, folder), join(app, folder), { recursive: true });
  symlinkSync(join(CHECKOUT, "node_modules"), join(app, "node_modules"));
  writeFileSync(join(app, "safari-helper"), `#!/bin/sh\nwhile read -r line; do echo '{"error":"there is no Safari in this test"}'; done\n`);
  chmodSync(join(app, "safari-helper"), 0o755);
  return { app, bin };
}

const outcome = (reply) => ({
  ...reply,
  isError: Boolean(reply.isError),
  texts: reply.content.filter((block) => block.type === "text").map((block) => block.text),
  text: reply.content.find((block) => block.type === "text")?.text ?? "",
  images: reply.content.filter((block) => block.type === "image"),
});

/**
 * Starts the server and its Safari. `profile` names a Safari profile (SAFARI_PROFILE); `http` runs the shared daemon, whose
 * clients come from client(); `extension: false` leaves the bridge without an extension; `lanes` gives it one that runs
 * several commands side by side.
 */
export async function startSafari({ profile = "", http = false, extension = true, lanes = false, env = {}, ...options } = {}) {
  const root = mkdtempSync(join(tmpdir(), "safari-mcp-whole-"));
  const { app, bin } = installServer(root);
  const [port, wsPort, httpPort] = [await freePort(), await freePort(), await freePort()];
  const inherited = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("SAFARI_")));
  const serverEnv = {
    ...inherited, HOME: join(root, "home"), PATH: `${bin}:/usr/bin:/bin`, SAFARI_MCP_QUIET: "1",
    SAFARI_MCP_BRIDGE_PORT: String(port), SAFARI_MCP_BRIDGE_WS_PORT: String(wsPort),
    // On a busy Mac this extension can ask for its next command a moment late, and waking it goes through AppleScript.
    SAFARI_MCP_WAKE: "legacy",
    ...(profile ? { SAFARI_PROFILE: profile } : {}), ...(http ? { SAFARI_MCP_HTTP: "1", SAFARI_MCP_HTTP_PORT: String(httpPort) } : {}), ...env,
  };
  const safari = new FakeSafari(options);
  const clients = [];
  let log = "";
  let child = null;
  let worker = null;

  const until = async (what, ready) => {
    const deadline = Date.now() + 15_000;
    while (!ready()) {
      if (Date.now() > deadline || child?.exitCode != null) throw new Error(`${what} did not come:\n${log}`);
      await sleep(20);
    }
  };
  const client = async () => {
    const made = new Client({ name: "whole-server-test", version: "0.0.0" });
    await made.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${httpPort}/mcp`)));
    clients.push(made);
    return made;
  };
  const close = async () => {
    worker?.stop();
    await Promise.all(clients.map((one) => one.close().catch(() => {})));
    if (child && child.exitCode === null) {
      const gone = new Promise((resolve) => child.once("exit", resolve));
      child.kill("SIGTERM");
      await Promise.race([gone, sleep(3000).then(() => child.kill("SIGKILL"))]);
    }
    rmSync(root, { recursive: true, force: true, maxRetries: 3 });
  };

  try {
    let first;
    if (http) {
      const { spawn } = await import("node:child_process");
      child = spawn(process.execPath, [join(app, "index.js")], { cwd: app, env: serverEnv, stdio: ["ignore", "ignore", "pipe"] });
      child.stderr.on("data", (chunk) => { log += chunk; });
    } else {
      const transport = new StdioClientTransport({ command: process.execPath, args: [join(app, "index.js")], cwd: app, env: serverEnv, stderr: "pipe" });
      transport.stderr.on("data", (chunk) => { log += chunk; });
      first = new Client({ name: "whole-server-test", version: "0.0.0" });
      clients.push(first);
      await first.connect(transport);
    }
    await until("the extension bridge", () => log.includes(`listening on port ${port} (extension host)`));
    if (http) {
      await until("the MCP port", () => /HTTP/.test(log));
      first = await client();
    }
    if (extension) {
      const token = readFileSync(join(root, "home", ".safari-mcp-bridge-token"), "utf8").trim();
      worker = connectExtension({ port, token, profile, safari, lanes });
      await worker.connect();
      worker.start();
    }
    return {
      safari, client, close, root, port, restart: () => worker.restart(),
      /** The app that started the server quits: its end of the pipe closes, and the extension goes on working. The time
       *  until the server is gone, in ms. A shared daemon has no such pipe and gets a signal, as from launchd. */
      quit: async () => {
        const from = Date.now();
        if (!http) await first.close();
        else { const gone = new Promise((resolve) => child.once("exit", resolve)); child.kill("SIGTERM"); await gone; }
        return Date.now() - from;
      },
      /** The app crashes: both pipes are closed at once, and nobody is left to send a signal. The time as above. */
      crash: async () => {
        const from = Date.now();
        const server = first.transport._process;
        const gone = new Promise((resolve) => server.once("exit", resolve));
        server.stdout.destroy();
        server.stdin.destroy();
        await gone;
        return Date.now() - from;
      },
      /** A second server beside this one, as another app or another chat starts it. Its calls reach Safari through the first. */
      another: async () => {
        const transport = new StdioClientTransport({ command: process.execPath, args: [join(app, "index.js")], cwd: app, env: serverEnv, stderr: "pipe" });
        let said = "";
        transport.stderr.on("data", (chunk) => { said += chunk; });
        const made = new Client({ name: "another-app", version: "0.0.0" });
        clients.push(made);
        await made.connect(transport);
        if (worker) await until("the way through the first server", () => said.includes("proxy mode enabled"));
        return { client: made, quit: () => made.close(), log: () => said };
      },
      call: async (name, args = {}, by = first, options = undefined) => outcome(await by.callTool({ name, arguments: args }, undefined, options)),
      tools: async (by = first) => (await by.listTools()).tools,
      lock: (locked) => (locked ? writeFileSync(join(root, "locked"), "") : rmSync(join(root, "locked"), { force: true })),
      /** Safari unloaded the extension's background script, and nothing here can wake it. */
      extensionSleeps: () => worker.die(),
      /** The person quits Safari: its pages and its extension are gone. */
      quitSafari: () => { worker.die(); safari.tabs = []; writeFileSync(join(root, "closed"), ""); },
      /** The stand-ins that were called, the ways to the real Mac the server tried. Two things that touch nothing are left
       *  out: its question whether AppleScript may run page scripts, and its look for the profile's window. */
      called: () => (existsSync(join(root, "called")) ? readFileSync(join(root, "called"), "utf8").trim().split("\n") : []),
      log: () => log,
    };
  } catch (error) {
    await close();
    throw error;
  }
}
