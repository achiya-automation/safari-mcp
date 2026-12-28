// The whole extension background in a vm, against a fake Safari and a bridge written for the test.
// Not a test file itself (its name does not end in .test.mjs).
//
// fakeSafari()      one Safari profile: windows, tabs, pages, storage, and what the extension left there
// startBridge()     the server's side of the bridge on a free port, with the real proof of the shared token
// startExtension()  extension/background.js and whatever else the manifest loads, in one context
//
// unload() ends the background as Safari does, and an event it had a listener for loads it again. The page
// it opens with browser.offscreen (popup/bell.html) is not the background's: it runs its own script and
// stays. Both reach the test's bridge and nothing else: their fetch refuses every other address.
//
// `safari.loses` takes answers away from the extension, and `safari.timersRest` its timers: both happen on a
// locked and busy Mac. `safari.hang(tabId)` is a page that never answers again.
import { createServer } from "node:http";
import { once } from "node:events";
import { randomBytes, randomUUID, webcrypto } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import vm from "node:vm";
import { createChallengeStore, hmacHex, issueChallenge, nonceIsCurrent, verifyRequest } from "../src/bridge-challenge.js";

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Polls until `test` is true. The limit is generous: a busy Mac pauses processes for seconds. */
export async function until(test, what = "the expected state", ms = 15000) {
  const end = Date.now() + ms;
  for (;;) {
    const value = await test();
    if (value) return value;
    if (Date.now() > end) throw new Error(`${what} did not happen within ${ms}ms`);
    await sleep(5);
  }
}

// ---------------------------------------------------------------------------------------------
// Safari

function event() {
  const all = new Set();
  return {
    addListener: (listener) => { all.add(listener); },
    removeListener: (listener) => { all.delete(listener); },
    hasListener: (listener) => all.has(listener),
    get size() { return all.size; },
    emit: (...args) => [...all].map((listener) => listener(...args)),
  };
}

// A page with just enough of a document for the functions the background injects. What kind of page
// it is stands in its address: "?says=Hi" its whole text, "?draws=300" the ms until it shows any,
// "?ready=300" the ms until its own document is complete (its pictures come after that, see "?load="),
// "?spins" a loading sign, "?picture" one picture, "?refuses=page" (or "all") a policy that lets no
// script string into the page's own world (or into the extension's beside it either), "?holds=<address>"
// another page inside this one, as often as wanted, "?hidden" a page that takes no room there, "?sealed" one
// that has no world of its own for a script (sandbox="", or the same in its policy), "?leads=<address>" one
// whose link leads there ("&stays": and Safari does not go; "&app": it is no link, the page goes there itself). `above`: the origins of the pages it stands in.
// What can become of an address instead of its page stands above load().
const NO_ACCESS = {
  tab: "Invalid call to scripting.executeScript(). This extension does not have access to this tab.",
  frame: "Failed to execute script. Extension does not have access to this frame.",
};
class HTMLElement {}
function makePage(url, above = []) {
  const listeners = new Map();
  const kind = new URLSearchParams(url.split("?")[1] || "");
  const box = { getBoundingClientRect: () => ({ width: 10, height: 10, left: 0, top: 0 }) };
  const frames = kind.getAll("holds").map((src) => {
    const side = /[?&]hidden/.test(src) ? 0 : 300;
    return { src, offsetWidth: side, offsetHeight: side, getBoundingClientRect: () => ({ width: side, height: side, left: 0, top: 0 }) };
  });
  const text = kind.has("says") ? kind.get("says") : "text of " + url + " ".repeat(60) + ".";
  const document = {
    title: "title of " + url, readyState: "complete", visibilityState: "visible",
    body: { innerText: kind.has("draws") ? "" : text },
    documentElement: Object.assign(new HTMLElement(), { outerHTML: "<html></html>" }),
    querySelector: () => null, getElementById: () => null,
    querySelectorAll: (selector) => [
      ...((kind.has("spins") && /spinner/.test(selector)) || (kind.has("picture") && /\bimg\b/.test(selector)) ? [box] : []),
      ...(/\biframe\b/.test(selector) ? frames : []),
    ],
    addEventListener: (type, listener) => { listeners.set(type, [...(listeners.get(type) || []), listener]); },
    removeEventListener: () => {},
    dispatchEvent(ev) {
      let prevented = false;
      for (const listener of listeners.get(ev.type) || []) listener({ ...ev, preventDefault: () => { prevented = true; } });
      return !prevented;
    },
  };
  if (kind.has("draws")) setTimeout(() => { document.body.innerText = text; }, Number(kind.get("draws")));
  const born = Date.now();
  const readyAfter = Number(kind.get("ready") || 1);
  const clock = {
    timeOrigin: born,
    now: () => Date.now() - born,
    getEntriesByType: () => [{ domContentLoadedEventEnd: clock.now() < readyAfter ? 0 : readyAfter }],
  };
  // A page without an address of its own has the origin of the page that made it.
  const origin = /^about:/.test(url) && above.length ? above[0] : new URL(url).origin;
  const [innerWidth, innerHeight] = kind.has("hidden") ? [0, 0] : [1200, 800];
  const made = (own, strings) => {
    const world = { document, location: { href: url, ancestorOrigins: above }, origin, innerWidth, innerHeight, performance: clock, Event, URL, HTMLElement, setTimeout, clearTimeout, console, ...own };
    world.window = world.top = world.self = world;
    return vm.createContext(world, { codeGeneration: { strings, wasm: false } });
  };
  const messages = [];
  const world = made({ messages, postMessage: (message) => messages.push(message) }, !kind.has("refuses"));
  // The extension's own world: the same document, and none of the page's variables.
  const beside = made({}, kind.get("refuses") !== "all");
  const inside = kind.getAll("holds").map((address) => makePage(address, [origin, ...above]));
  // Safari lets no script into a frame without an address of its own, or of a site that the person denies the
  // extension, nor into the page it shows itself when it could not open an address. A sealed one takes those of
  // the extension's own world.
  const shut = kind.has("fails") || kind.has("denied") || (above.length && !/^https?:/.test(url)) ? { MAIN: NO_ACCESS.frame, ISOLATED: NO_ACCESS.frame }
    : kind.has("sealed") ? { MAIN: "A JavaScript exception occurred" } : {};
  if (kind.has("fails")) document.title = "Failed to open page";
  // `documentId`: Safari's own name for this page, for as long as it is there.
  return { url, documentId: randomUUID(), world, beside, shut, leads: kind.get("leads"), moved: Number(kind.get("moved")), stays: kind.has("stays"), app: kind.has("app"), hears: kind.has("hears"), clicks: 0, blocked: null, ran: [], frames: inside.flatMap((page) => [page, ...page.frames]) };
}

/**
 * @param {object} [options]
 * @param {"granted"|"unknown"|"denied"} [options.sites]  what the person said about access to websites
 * @param {string} [options.siteWords]  how Safari wrote down that every website is allowed
 */
export function fakeSafari({ apiMs = 1, captureMs = 40, sites = "granted", siteWords = "*://*/*", offscreen = "works", bellPauses = [30, 60, 120, 240], loses = null } = {}) {
  const tabs = new Map();
  const windows = new Map(); // id -> { id, focused }
  const pages = new Map(); // tab id -> page
  const events = {
    onUpdated: event(), onRemoved: event(), onActivated: event(), onCreated: event(), storageChanged: event(),
    onAlarm: event(), permissionAdded: event(), permissionRemoved: event(),
    onMessage: event(), onConnect: event(), onStartup: event(), onInstalled: event(),
  };
  // The background that is loaded, how to load it again, and whom it may reach: startExtension() fills
  // these in. `heard`: the events that load it when it is not there. `deaf`: how many of the next messages
  // are lost, as when they come while Safari unloads it.
  const background = { running: null, start: null, bridges: [], heard: new Set(), deaf: 0 };
  const rouse = (name) => {
    if (background.running || !background.heard.has(name)) return null;
    background.start();
    return background.running;
  };
  for (const [name, shared] of Object.entries(events)) {
    shared.addListener((...args) => { for (const call of rouse(name)?.hears(name) || []) call(...args); });
  }
  const kept = { local: {}, session: {}, page: new Map(), scripts: new Map(), alarms: new Map(), bell: null };
  const seen = {
    asked: [], captures: 0, windowsCreated: 0, writes: [], lastTabClosed: 0, loads: 0, maxLoads: 0,
    badges: [], reloads: [], focused: [], selected: [], injected: [], bells: 0, loaded: 0, reloaded: 0,
    calls: {}, // how often each function of tabs and windows was called, by the extension or by a test
    visits: {}, // how often each address was asked for in a tab that was sent there
  };
  let access = sites;
  let takenBack = () => false; // see safari.takeBack
  let nextTab = 100;
  let nextWindow = 1;
  let person = false; // true while a test acts as the person, for `seen`

  const wait = (ms = apiMs) => sleep(ms);
  const inWindow = (windowId) => [...tabs.values()].filter((tab) => tab.windowId === windowId);
  // Without access Safari hands over a tab without its address and title.
  const copy = (tab) => ({
    ...tab, index: inWindow(tab.windowId).indexOf(tab),
    ...((access === "granted" && !takenBack(tab.url)) || tab.own ? {} : { url: "", title: "" }),
  });
  const need = (id) => {
    const tab = tabs.get(id);
    if (!tab) throw new Error("Invalid call to tabs: no tab " + id);
    return tab;
  };
  // While the person has not decided, Safari opens its question and the call waits for the answer.
  const asks = async (call) => {
    if (access !== "unknown") return;
    seen.asked.push(call);
    await until(() => access !== "unknown", "an answer to Safari's question", 60000);
  };
  const select = (id) => {
    const tab = need(id);
    if (tab.active) return;
    for (const other of inWindow(tab.windowId)) other.active = other.id === id;
    seen.selected.push({ tab: id, person });
    events.onActivated.emit({ tabId: id, windowId: tab.windowId });
  };
  const openWindow = ({ focused = false } = {}) => {
    const id = nextWindow++;
    windows.set(id, { id, focused });
    return id;
  };
  const openTab = ({ url = "about:blank", active = false, windowId = [...windows.keys()][0], openerTabId, index } = {}) => {
    const tab = { id: nextTab++, windowId, url, title: "", status: "complete", active: false, openerTabId };
    ways.set(tab.id, { back: [], on: [] });
    if (/^safari-web-extension:/.test(url)) tab.own = true;
    tabs.set(tab.id, tab);
    // What can become of an address shows only in a tab that is sent there.
    if (/^(?:about:blank)?$/.test(url)) empty(tab);
    else if (BECOMES.test(url)) { empty(tab); load(tab, url); } else {
      pages.set(tab.id, makePage(url));
      tab.title = pages.get(tab.id).world.document.title;
    }
    if (index === 0) for (const [id, other] of [...tabs]) if (other !== tab) { tabs.delete(id); tabs.set(id, other); } // before all others
    if (active || inWindow(windowId).length === 1) select(tab.id);
    return tab;
  };
  // A tab without a page: nothing in it tells why, and no script goes in.
  const empty = (tab) => {
    Object.assign(tab, { url: "", title: "", own: false });
    pages.set(tab.id, { ...makePage("about:blank"), refused: NO_ACCESS.tab });
  };
  // "?answers=900" in an address: the site takes 900 ms to answer ("?answers=never": it does not), and the tab,
  // which is loading, shows until then what it showed before. "?load=300": from then on the page loads for 300 ms.
  // "?fails": Safari cannot open the address, and shows a page of its own there. "?gives=nothing": the site answers
  // with a file that Safari downloads, or with nothing, and the tab stays as it was. "?denied": the person does not
  // allow the extension on that site, and Safari shows it a tab without an address.
  const BECOMES = /[?&](?:answers=|fails\b|gives=nothing|denied\b)/;
  const ways = new Map(); // tab id -> the pages behind it and those before it
  const load = (tab, url, byScript) => {
    const mine = tab.going = {}; // a later address takes its place
    const says = (status) => { tab.status = status; events.onUpdated.emit(tab.id, { status }, copy(tab)); };
    if (pages.get(tab.id).stuck) return says("loading"); // Safari does not leave the page before it answers
    seen.visits[url] = (seen.visits[url] || 0) + 1;
    if (!BECOMES.test(url)) return arrive(tab, url, byScript);
    says("loading");
    const answers = /[?&]answers=(\w+)/.exec(url)?.[1] || "30";
    if (answers === "never") return undefined;
    setTimeout(() => {
      if (!tabs.has(tab.id) || tab.going !== mine) return undefined;
      if (/[?&]gives=nothing/.test(url)) return says("complete");
      if (/[?&]denied\b/.test(url)) { empty(tab); return says("complete"); }
      return arrive(tab, url, byScript);
    }, Number(answers));
    return undefined;
  };
  /** Shows the page of before, or the one after it, as it was left. */
  const turn = (id, from, to) => {
    const tab = need(id);
    const page = ways.get(id)[from].pop();
    if (!page) return;
    ways.get(id)[to].push(pages.get(id));
    pages.set(id, page);
    Object.assign(tab, { url: page.url, title: page.world.document.title, status: "complete" });
    events.onUpdated.emit(id, { url: tab.url, status: "complete" }, copy(tab));
  };
  // `history` of a page. Safari goes a moment after the script that asked for it has ended.
  // "?moved=2": a frame in it has been to two more places by itself, and going back brings the frame back first.
  const historyOf = (id) => ({ go: (step) => setTimeout(() => {
    if (!tabs.has(id)) return;
    const page = pages.get(id);
    if (step < 0 && page.moved > 0) page.moved -= 1;
    else turn(id, ...(step < 0 ? ["back", "on"] : ["on", "back"]));
  }, 1) });
  const arrive = (tab, url, byScript = false) => {
    const before = pages.get(tab.id);
    if (tab.url && tab.url !== url) Object.assign(ways.get(tab.id), { back: [...ways.get(tab.id).back, before], on: [] });
    tab.url = url;
    tab.own = /^safari-web-extension:/.test(url);
    before.closeDialog?.();
    pages.set(tab.id, { ...makePage(url), byScript });
    const finish = () => {
      tab.status = "complete";
      tab.title = pages.get(tab.id).world.document.title;
      events.onUpdated.emit(tab.id, { url, status: "complete" }, copy(tab));
    };
    const ms = Number(/[?&]load=(\d+)/.exec(url)?.[1] || 0);
    if (!ms) return finish();
    tab.status = "loading";
    tab.title = "";
    const mine = tab.loading = {};
    seen.loads += 1;
    seen.maxLoads = Math.max(seen.maxLoads, seen.loads);
    events.onUpdated.emit(tab.id, { url, status: "loading" }, copy(tab));
    setTimeout(() => {
      seen.loads -= 1;
      if (tab.loading === mine && tabs.has(tab.id)) finish();
    }, ms);
  };
  const removeTab = (id) => {
    const tab = need(id);
    const row = inWindow(tab.windowId);
    const left = row.filter((other) => other.id !== id);
    if (!left.length) { seen.lastTabClosed += 1; windows.delete(tab.windowId); }
    tabs.delete(id);
    pages.get(id)?.closeDialog?.();
    pages.delete(id);
    events.onRemoved.emit(id, { windowId: tab.windowId, isWindowClosing: !left.length });
    if (tab.active && left.length) select((row[row.indexOf(tab) + 1] || row[row.indexOf(tab) - 1]).id); // its neighbour
  };
  // A page has one thread: while a dialog is open in it, nothing that was sent to it runs.
  const onPage = async (tabId, act) => {
    if (pages.get(tabId)?.blocked) await pages.get(tabId).blocked;
    pages.get(tabId).beside.history = historyOf(tabId);
    return act(pages.get(tabId));
  };
  const dialog = (tabId) => {
    const page = pages.get(tabId);
    page.blocked = new Promise((resolve) => { page.closeDialog = () => { page.blocked = null; resolve(); }; });
  };
  const hang = (tabId) => Object.assign(pages.get(tabId), { blocked: new Promise(() => {}), stuck: true });
  const area = (name) => ({
    get: async (keys) => {
      await wait();
      const wanted = keys === null || keys === undefined ? Object.keys(kept[name])
        : typeof keys === "object" && !Array.isArray(keys) ? Object.keys(keys) : [].concat(keys);
      return Object.fromEntries(wanted.filter((key) => key in kept[name]).map((key) => [key, structuredClone(kept[name][key])]));
    },
    set: async (values) => {
      const copies = structuredClone(values);
      await wait();
      const changes = {};
      for (const [key, value] of Object.entries(copies)) {
        changes[key] = { oldValue: kept[name][key], newValue: value };
        seen.writes.push(key);
      }
      Object.assign(kept[name], copies);
      events.storageChanged.emit(changes, name);
    },
    remove: async (keys) => {
      await wait();
      for (const key of [].concat(keys)) delete kept[name][key];
    },
  });

  const browser = {
    tabs: {
      get: async (id) => { await wait(); need(id); await asks("tabs.get"); return copy(need(id)); },
      query: async (query = {}) => {
        await wait();
        await asks("tabs.query");
        return [...tabs.values()].filter((tab) => (query.windowId === undefined || tab.windowId === query.windowId)
          && (query.active === undefined || tab.active === query.active)).map(copy);
      },
      create: async (options) => { await wait(); return copy(openTab(options)); },
      update: async (id, change) => {
        await wait();
        const tab = need(id);
        // "&accept=200": Safari takes that long to say it will go there.
        await wait(Number(/[?&]accept=(\d+)/.exec(change.url || "")?.[1] || 0));
        if (change.active) select(id);
        if (change.url !== undefined) load(tab, change.url);
        return copy(tab);
      },
      remove: async (id) => { await wait(); removeTab(id); },
      reload: async (id) => { await wait(); seen.reloads.push(id); load(need(id), need(id).url); },
      // As WebKit does it: from a page that a script opened, past that one and past the page it came from, if there is one before.
      goBack: async (id) => {
        await wait();
        const behind = ways.get(id).back;
        let steps = 1;
        if (pages.get(id).byScript) {
          while (behind.at(-steps)?.byScript) steps += 1;
          steps = behind.length > steps ? steps + 1 : 1;
        }
        for (; steps > 0; steps -= 1) turn(id, "back", "on");
      },
      goForward: async (id) => { await wait(); turn(id, "on", "back"); },
      sendMessage: async (id, message) => {
        await wait();
        need(id);
        return onPage(id, (page) => {
          if (page.hears && message.type === "mcp-content-ping") return true;
          // Timers stand still in a sealed page, so its bridge never comes to a script it was handed.
          if (page.hears && message.type === "mcp-content-eval-once") return new Promise(() => {});
          if (message.type !== "mcp-content-click" || page.refused || page.shut.ISOLATED) return undefined; // nobody is there to hear it
          page.clicks += 1;
          // Safari follows a link by itself, a moment after the click has given its answer.
          if (page.leads && !page.stays) setTimeout(() => { if (pages.get(id) === page) load(tabs.get(id), page.leads, true); }, 5);
          const reply = { ok: true, result: page.leads && !page.app ? `__MCP_NAVIGATE__:${page.leads}\nA "Next"` : "Clicked: " + message.payload.selector };
          if (!page.dialogOnClick) return reply;
          dialog(id); // confirm() holds the page inside the handler, and the reply with it
          return page.blocked.then(() => reply);
        });
      },
      captureVisibleTab: async (windowId) => {
        await asks("tabs.captureVisibleTab");
        seen.captures += 1;
        await wait(captureMs);
        const shown = inWindow(windowId).find((tab) => tab.active);
        return "data:image/jpeg;base64," + Buffer.from("picture of tab " + shown.id).toString("base64");
      },
      onUpdated: events.onUpdated, onRemoved: events.onRemoved, onActivated: events.onActivated, onCreated: events.onCreated,
    },
    windows: {
      WINDOW_ID_NONE: -1,
      get: async (id, options = {}) => {
        await wait();
        if (options.populate) await asks("windows.get");
        if (!windows.has(id)) throw new Error("no window " + id);
        return { state: "normal", ...windows.get(id), ...(options.populate ? { tabs: inWindow(id).map(copy) } : {}) };
      },
      getAll: async (options = {}) => {
        await wait();
        if (options.populate) await asks("windows.getAll");
        return [...windows.values()].map((win) => ({ ...win, ...(options.populate ? { tabs: inWindow(win.id).map(copy) } : {}) }));
      },
      create: async ({ url, focused }) => {
        await wait(60);
        seen.windowsCreated += 1;
        const id = openWindow({ focused });
        const tab = openTab({ url, active: true, windowId: id });
        return { ...windows.get(id), tabs: [copy(tab)] };
      },
      update: async (id, change) => {
        await wait();
        if (!windows.has(id)) throw new Error("no window " + id);
        if (change.focused) {
          for (const win of windows.values()) win.focused = win.id === id;
          seen.focused.push(id);
        }
        if (change.state) windows.get(id).state = change.state;
        return { ...windows.get(id) };
      },
    },
    scripting: {
      executeScript: async ({ target, func, args = [], files, world = "ISOLATED" }) => {
        await wait();
        need(target.tabId);
        await asks("scripting.executeScript");
        if (takenBack(need(target.tabId).url)) throw new Error("Invalid call to scripting.executeScript(). This extension does not have access to this tab.");
        seen.injected.push({ tab: target.tabId, world, args, files });
        return onPage(target.tabId, async (page) => {
          if (page.refused) throw new Error(page.refused);
          if (files) {
            for (const file of files) safari.files[file]?.(page.beside || page.world, target.tabId);
            return [{ frameId: 0, result: null }];
          }
          if (page.slowMs) await sleep(page.slowMs);
          if (page.busy) await page.busy;
          const answers = [];
          for (const [frameId, shown] of [page, ...page.frames].entries()) {
            if (!target.allFrames && !(target.frameIds || [0]).includes(frameId)) continue;
            const { documentId } = shown;
            if (shown.shut[world]) { answers.push({ result: null, frameId, documentId, error: shown.shut[world] }); continue; }
            shown.ran.push(`${func.name || "a function"} in ${world}`);
            const run = vm.runInContext(`(${String(func)})`, world === "MAIN" ? shown.world : shown.beside);
            const running = run(...structuredClone(args));
            const result = await running;
            // What a page still works on when it goes away is gone with it, and Safari says nothing about it. When the whole
            // tab is closed it says this (measured in the WebKit of macOS 27.3).
            if (typeof running?.then === "function" && !tabs.has(target.tabId)) throw new Error("JavaScript execution returned a result of an unsupported type");
            if (typeof running?.then === "function" && pages.get(target.tabId) !== page) return new Promise(() => {});
            answers.push({ frameId, documentId, result: result === undefined ? null : structuredClone(result) });
          }
          if (world === "MAIN" && page.losesAnswers) return new Promise(() => {});
          return answers.reverse(); // Safari gives them as the frames finish, the page's own at any place
        });
      },
      registerContentScripts: async (scripts) => {
        await wait();
        for (const script of scripts) {
          if (kept.scripts.has(script.id)) throw new Error(`Duplicate script ID '${script.id}'`);
        }
        for (const script of scripts) kept.scripts.set(script.id, structuredClone(script));
      },
      unregisterContentScripts: async ({ ids } = {}) => {
        await wait();
        for (const id of ids || [...kept.scripts.keys()]) kept.scripts.delete(id);
      },
      getRegisteredContentScripts: async ({ ids } = {}) => {
        await wait();
        return structuredClone([...kept.scripts.values()].filter((script) => !ids || ids.includes(script.id)));
      },
    },
    permissions: {
      contains: async () => { await wait(); return access === "granted" && siteWords === "*://*/*"; },
      getAll: async () => { await wait(); return { permissions: ["tabs", "scripting"], origins: access === "granted" ? [siteWords] : [] }; },
      onAdded: events.permissionAdded, onRemoved: events.permissionRemoved,
    },
    offscreen: {
      createDocument: async (options) => {
        await wait();
        if (offscreen === "fails") throw new Error("Unable to create the offscreen document.");
        if (kept.bell) throw new Error("Only a single offscreen document may be created.");
        kept.bell = { ...options, close: runPage(options.url, { reach: background.bridges, tell: deliver, pauses: bellPauses }) };
        seen.bells += 1;
      },
      hasDocument: async () => { await wait(); return Boolean(kept.bell); },
      closeDocument: async () => {
        await wait();
        if (!kept.bell) throw new Error("No current offscreen document.");
        kept.bell.close();
        kept.bell = null;
      },
    },
    storage: { local: area("local"), session: area("session"), onChanged: events.storageChanged },
    alarms: {
      create: (name, options) => { kept.alarms.set(name, { name, ...options }); },
      clear: async (name) => { await wait(); return kept.alarms.delete(name); },
      get: async (name) => { await wait(); return kept.alarms.get(name); },
      getAll: async () => { await wait(); return [...kept.alarms.values()]; },
      onAlarm: events.onAlarm,
    },
    i18n: { getMessage: (key, values = []) => [key, ...[].concat(values)].join(" ") },
    action: {
      setBadgeText: async ({ text }) => { seen.badges.push(text); },
      setBadgeBackgroundColor: async () => {}, setIcon: async () => {}, setTitle: async () => {},
    },
  };

  if (offscreen === "missing") delete browser.offscreen; // Safari before 27.3

  /** A message to the background, which Safari loads for it when it is not there. */
  async function deliver(message, sender) {
    await wait();
    if (background.deaf > 0) { background.deaf -= 1; return new Promise(() => {}); }
    return (background.running || rouse("onMessage"))?.message(message, sender);
  }

  for (const part of ["tabs", "windows"]) {
    for (const [name, call] of Object.entries(browser[part])) {
      if (typeof call !== "function") continue;
      browser[part][name] = (...args) => {
        seen.calls[`${part}.${name}`] = (seen.calls[`${part}.${name}`] || 0) + 1;
        return call(...args);
      };
    }
  }
  const safari = {
    browser, tabs, windows, pages, events, kept, seen, dialog, hang, openWindow, openTab, background, deliver,
    files: {}, // name -> (world, tabId) => what the file does when it is put into a page
    /**
     * Set by a test, and asked at each call the extension makes, with a name such as "tabs.get" and the first thing
     * the call was given. What it returns says what becomes of the call: "answer", Safari does it and says nothing;
     * "question", Safari never hears of it; a number, the answer comes that many ms late; anything else, nothing is
     * lost.
     * @type {null | ((name: string, what: unknown) => "answer" | "question" | number | undefined | void)}
     */
    loses,
    /** Set by a test: no timer that the extension starts from now on fires. */
    timersRest: false,
    /** Safari unloads the background, as it does 30 seconds after the last event that it was given. */
    unload() {
      background.heard = new Set(Object.keys(events).filter((name) => background.running.hears(name).length));
      background.running.stop();
    },
    /**
     * The extension is started anew, after an update of the app or because the person switched it off and on. The pages
     * stay as they are, and every tab and every window has another number.
     */
    renew() {
      background.running?.stop();
      background.heard = new Set();
      kept.session = {};
      kept.alarms.clear();
      kept.bell?.close();
      kept.bell = null;
      const numbers = new Map([...windows.keys()].map((id) => [id, nextWindow++ + 1000]));
      for (const [id, win] of [...windows]) { windows.delete(id); windows.set(numbers.get(id), Object.assign(win, { id: numbers.get(id) })); }
      for (const [id, tab] of [...tabs]) {
        Object.assign(tab, { id: nextTab++, windowId: numbers.get(tab.windowId) });
        for (const all of [tabs, pages, ways]) { all.set(tab.id, all.get(id)); all.delete(id); }
      }
      background.start();
    },
    /** Safari quits. What was stored stays. The background, its alarms and the page of browser.offscreen do not. */
    quit() {
      background.running?.stop();
      background.heard = new Set();
      kept.alarms.clear();
      kept.bell?.close();
      kept.bell = null;
    },
    /** macOS takes the memory of the extension's process: its script and the page that rings are gone, and nobody is told. */
    die() {
      background.heard = new Set(Object.keys(events).filter((name) => background.running.hears(name).length));
      background.running.stop();
      kept.bell?.close();
      kept.bell = null;
    },
    /** Safari starts, and loads the background once in every profile. */
    launch() {
      background.start();
      events.onStartup.emit();
    },
    asPerson: (act) => { person = true; try { return act({ select, removeTab }); } finally { person = false; } },
    // The page changes its own address without a load, as single-page apps do. Safari says so later, or never.
    moveQuietly: (id, url) => { need(id).url = url; pages.get(id).world.location.href = url; },
    /** The person closes these websites to the extension in other words than they opened them: Safari goes on counting them as open. */
    takeBack: (which = () => false) => { takenBack = which; },
    decide: (answer) => {
      access = answer;
      const change = { origins: ["*://*/*"], permissions: [] };
      (answer === "granted" ? events.permissionAdded : events.permissionRemoved).emit(change);
    },
  };
  return safari;
}

/**
 * One of the extension's own pages, with its script and without anything to look at.
 * @param {string} name  below extension/
 * @param {{ reach: string[], tell: (message: any, sender: any) => Promise<any>, pauses: number[] }} options
 * @returns {() => void} closes it
 */
function runPage(name, { reach, tell, pauses }) {
  const folder = new URL(name, ROOT);
  const script = new URL(/<script src="([^"]+)"/.exec(readFileSync(folder, "utf8"))[1], folder);
  const pausesLine = /const PAUSES = \[[^\]]*\];/;
  const text = readFileSync(script, "utf8");
  if (!pausesLine.test(text)) throw new Error(`${script.pathname} has no PAUSES`);
  const gone = new AbortController();
  const world = vm.createContext({
    browser: { runtime: { sendMessage: async (message) => (gone.signal.aborted ? undefined : tell(message, { url: address(name) })) } },
    fetch: async (url, init = {}) => {
      if (!reach.some((base) => String(url).startsWith(base + "/"))) throw new TypeError("nothing listens at " + new URL(url).origin);
      return fetch(url, { ...init, signal: init.signal ? AbortSignal.any([init.signal, gone.signal]) : gone.signal });
    },
    setTimeout: (act, ms) => setTimeout(() => { if (!gone.signal.aborted) act(); }, ms).unref(), clearTimeout,
    AbortSignal, URL,
  });
  const quick = text.replace(pausesLine, `const PAUSES = [${pauses}];`).replace(/const ORDERS_MS = \d+;/, "const ORDERS_MS = 200;");
  vm.runInContext(quick, world, { filename: script.pathname });
  return () => gone.abort();
}

// ---------------------------------------------------------------------------------------------
// The server's side

/** The scripts that Safari has unloaded, by the id each of them gave itself. */
const unloaded = new Set();

/**
 * Hands out commands in the order they were sent, and never holds one back for its lane: what is
 * under test is that the extension keeps the order itself.
 *
 * @param {object} [options]
 * @param {number|null} [options.lanes]  what /connect answers; null = a server from before lanes
 * @param {string|null} [options.wake]   "legacy", "tab" or "bell"; null = a server from before the bell
 * @param {number} [options.port]        a server that comes back where another one was
 */
export async function startBridge({ lanes = 3, wake = "bell", profile = null, token = randomBytes(32).toString("hex"), holdMs = 400, port: wanted = 0, taken = false } = {}) {
  const store = createChallengeStore();
  // The control routes know another key, made from the same token.
  const controlKey = hmacHex(token, "safari-mcp-control-v1");
  const controlStore = createChallengeStore();
  const state = {
    lanes, wake, profile, holdMs, connects: [], beats: [], late: [], polls: 0, maxPolls: 0, refuse: null, actual: "",
    replyHeaders: {}, connectExtra: {}, requests: [], bells: [], bellSays: 0,
    ringsAgain: 0, // ms after which it rings again for a command that nobody has asked for. 0: it rings once
    slowBodies: [], // for the next commands handed out: ms between the head of the reply and its text
    taken, turnedAway: 0, // while `taken`, another script leads and this one is sent away
    silent: null, // the path of the requests that get no answer
  };
  const queue = [];
  const waiting = new Map(); // command id -> resolve
  const open = new Set(); // resolvers of the polls being held
  const rings = new Set();
  let nextId = 1;
  let worker = "";

  const read = async (req) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    return body;
  };
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, "http://127.0.0.1");
    const port = server.address().port;
    state.requests.push({ at: Date.now(), method: req.method, path: url.pathname });
    const answer = (status, body = null) => {
      if (res.destroyed || url.pathname === state.silent) return;
      res.writeHead(status, { "Content-Type": "application/json", ...state.replyHeaders });
      res.end(body === null ? undefined : JSON.stringify(body));
    };
    if (url.pathname === "/challenge") return answer(200, issueChallenge(store, token, url.searchParams.get("c"), port));
    if (url.pathname === "/control/v1/challenge") return answer(200, issueChallenge(controlStore, controlKey, url.searchParams.get("c"), port));
    if (url.pathname === "/bell") {
      const ctx = url.searchParams.get("ctx");
      const cap = hmacHex(token, `safari-mcp-bell-v1|${ctx}|${port}`);
      const on = url.searchParams.get("on");
      state.bells.push({ at: Date.now(), ctx, on, ok: url.searchParams.get("cap") === cap, url: url.href });
      if (state.wake === null) return answer(404);
      if (!/^[0-9a-f]{32}$/.test(ctx || "")) return answer(400);
      if (state.bellSays) return answer(state.bellSays);
      if (url.searchParams.get("cap") !== cap) return answer(401);
      if (state.wake !== "bell") return answer(200, { retire: true });
      if (on === "automation" && unheard()) return answer(200, { ring: 1 }); // it came between two requests
      const held = { on, ring: (n) => answer(200, { ring: n }), drop: () => res.destroy() };
      rings.add(held);
      const timer = setTimeout(() => answer(204), 50000);
      res.on("close", () => { clearTimeout(timer); rings.delete(held); });
      return undefined;
    }
    const signed = {
      nonce: req.headers["x-safari-mcp-nonce"], proof: req.headers["x-safari-mcp-proof"],
      workerId: req.headers["x-safari-mcp-worker"], port, method: req.method, path: url.pathname,
    };
    if (url.pathname === "/control/v1/status") {
      const known = nonceIsCurrent(controlStore, signed.nonce) && verifyRequest(controlStore, controlKey, signed);
      return known ? answer(200, { v: 1, state: "resting" }) : answer(401);
    }
    if (state.refuse === 401 || !nonceIsCurrent(store, signed.nonce) || !verifyRequest(store, token, signed)) return answer(401);
    // A server for one profile says that its place is taken when the profile is proven, any other at once.
    const sendAway = () => { state.turnedAway += 1; return answer(423, { status: "worker_lease_held" }); };
    if (url.pathname === "/connect") {
      state.connects.push(Object.fromEntries(url.searchParams));
      if (state.refuse) return answer(state.refuse);
      if (state.taken && !state.profile) return sendAway();
      if (!state.profile) worker = signed.workerId;
      return answer(200, {
        status: "connected", profile: state.profile, ...state.connectExtra,
        ...(state.lanes === null ? {} : { lanes: state.lanes }), ...(state.wake === null ? {} : { wake: state.wake }),
      });
    }
    if (url.pathname === "/verify-profile") {
      const { expectedProfile } = JSON.parse(await read(req));
      const actual = state.actual || expectedProfile;
      return answer(200, { match: actual === expectedProfile, actualProfile: actual });
    }
    if (url.pathname === "/extension-verified") {
      if (state.taken) return sendAway();
      worker = signed.workerId;
      return answer(200, { status: "verified" });
    }
    if (url.pathname === "/heartbeat") {
      const body = await read(req);
      state.beats.push({ at: Date.now(), running: body ? JSON.parse(body).running : null });
      return answer(200, {});
    }
    if (url.pathname === "/result") {
      const { id, result, error } = JSON.parse(await read(req));
      const resolve = waiting.get(id);
      waiting.delete(id);
      if (resolve) resolve({ result, error, at: Date.now() });
      else state.late.push({ id, result, error });
      return answer(resolve ? 200 : 409, {});
    }
    if (url.pathname === "/poll") {
      if (state.taken) return answer(423);
      if (signed.workerId !== worker) return answer(409);
      state.polls += 1;
      state.maxPolls = Math.max(state.maxPolls, state.polls);
      if (!queue.length) {
        await new Promise((resolve) => {
          const done = () => { clearTimeout(timer); open.delete(done); resolve(); };
          const timer = setTimeout(done, state.holdMs);
          open.add(done);
          res.on("close", done);
        });
      }
      state.polls -= 1;
      // Its script may be gone, and the end of its request not here yet. It takes no command with it.
      if (res.destroyed || unloaded.has(signed.workerId)) return res.destroy();
      if (!queue.length) return answer(204);
      const command = queue.shift();
      const slow = state.slowBodies.shift();
      if (!slow) return answer(200, command);
      res.writeHead(200, { "Content-Type": "application/json", ...state.replyHeaders });
      res.flushHeaders();
      await sleep(slow);
      res.end(JSON.stringify(command));
      return undefined;
    }
    return answer(404);
  });
  server.keepAliveTimeout = 60000;
  server.listen(wanted, "127.0.0.1");
  await once(server, "listening");
  const base = `http://127.0.0.1:${server.address().port}`;

  const unheard = () => queue.length > 0 && open.size === 0;
  const ring = (n = 1, on = null) => { for (const bell of [...rings]) if (!on || bell.on === on) bell.ring(n); };
  /** Queues a command; resolves to { result, error, ms }. */
  const send = (type, payload = {}, lane) => {
    const id = `c${nextId++}`;
    const started = Date.now();
    const reply = new Promise((resolve) => { waiting.set(id, resolve); }).then((answer) => ({ ...answer, ms: answer.at - started }));
    setTimeout(() => waiting.get(id)?.({ error: `the lab: nobody answered ${type} within a minute`, at: Date.now() }), 60000).unref();
    const { agent, job } = state; // who acts, as a server from the time of the pointer says it, and in which page of its list
    queue.push({ id, type, payload: { sessionId: "S", ...payload }, ...(lane === undefined ? {} : { lane }), ...(agent ? { agent, job } : {}) });
    for (const done of [...open]) done();
    const call = () => { if (unheard()) ring(1, "automation"); };
    setTimeout(call, 50);
    if (state.ringsAgain) {
      const again = setInterval(call, state.ringsAgain);
      reply.then(() => clearInterval(again));
    }
    return Object.assign(reply, { id });
  };
  return {
    base, token, controlKey, state, send, ring,
    polling: () => open.size > 0,
    held: () => rings.size,
    /** The held requests end without an answer, as when the server is replaced. */
    drop: () => { for (const bell of [...rings]) bell.drop(); },
    /** Opens a tab for a session and gives the way to send commands to it. */
    async open(sessionId, url, lane = sessionId) {
      const { result, error } = await send("new_tab", { url, sessionId }, lane);
      if (error) throw new Error(error);
      const { receipt } = result;
      return { sessionId, receipt, send: (type, extra = {}, itsLane = receipt) => send(type, { sessionId, receipt, ...extra }, itsLane) };
    },
    async stop() {
      server.closeAllConnections();
      server.close();
      await once(server, "close");
    },
  };
}

// ---------------------------------------------------------------------------------------------
// The extension

const ROOT = new URL("../extension/", import.meta.url);
const address = (path) => "safari-web-extension://0123ABCD-test/" + String(path).replace(/^\//, "");
export const manifest = () => JSON.parse(readFileSync(new URL("manifest.json", ROOT), "utf8"));

/** The background scripts as one text, for tests that change a line of it first or leave some of them out. */
export const backgroundSource = (names = manifest().background.scripts) => names
  .filter((name) => existsSync(new URL(name, ROOT)))
  .map((name) => readFileSync(new URL(name, ROOT), "utf8")).join("\n;\n");

/**
 * @param {object} options
 * @param {object} options.safari
 * @param {object[]} options.bridges  the first is the one this profile already knows, unless `known` is false
 * @param {Record<string, number|string>} [options.tune]  constants of the background to change, e.g. shorter waits
 */
export function startExtension(options) {
  const { safari, bridges, known = true, token = bridges[0]?.token, builtIn = "", tune = {}, source = backgroundSource(), life = new Map() } = options;
  let text = source.replace(/^const BRIDGE_PORTS = .*$/m, `const BRIDGE_PORTS = [${bridges.map((bridge) => new URL(bridge.base).port)}];`);
  for (const [name, value] of Object.entries(tune)) {
    const line = new RegExp(`^(const ${name.replace("$", "\\$")} = )[^;]+;`, "m");
    if (!line.test(text)) throw new Error(`background.js has no constant ${name}`);
    text = text.replace(line, `$1${value};`);
  }
  if (known && bridges[0]) safari.kept.local.mcpBridgeUrl = bridges[0].base;
  if (token) safari.kept.local.mcpPairedBridgeTokenV1 = token;

  let alive = true;
  let workerId = "";
  const timers = new Map(); // the ones that still run: id -> what stops it
  const log = [];
  const requests = [];
  const gone = new AbortController();
  const timer = (make, clear) => [
    (act, ms, ...args) => {
      const id = make(() => {
        if (make === setTimeout) timers.delete(id);
        if (alive) act(...args);
      }, ms);
      timers.set(id, clear);
      return id;
    },
    (id) => { timers.delete(id); clear(id); },
  ];
  const resting = (start) => (...args) => (safari.timersRest ? 0 : start(...args));
  const [startTimer, stopTimer] = timer(setTimeout, clearTimeout);
  const [startBeat, stopBeat] = timer(setInterval, clearInterval);
  // A listener of a background that is gone must not run, so each start has its own view of the events.
  const own = (shared) => {
    const mine = new Map();
    return {
      mine,
      addListener: (listener) => {
        const call = (...args) => (alive ? listener(...args) : undefined);
        mine.set(listener, call);
        shared.addListener(call);
      },
      removeListener: (listener) => { shared.removeListener(mine.get(listener)); mine.delete(listener); },
      hasListener: (listener) => mine.has(listener),
    };
  };
  const { events } = safari;
  const heard = Object.fromEntries(Object.entries(events).map(([name, all]) => [name, own(all)]));
  const listeners = {
    updated: heard.onUpdated, removed: heard.onRemoved, activated: heard.onActivated, created: heard.onCreated,
    storage: heard.storageChanged, alarm: heard.onAlarm, sitesAdded: heard.permissionAdded, sitesRemoved: heard.permissionRemoved,
    message: heard.onMessage, connect: heard.onConnect, startup: heard.onStartup, installed: heard.onInstalled,
  };
  let reloaded = null;
  // What is left of a background that is gone must not act: its calls do nothing and never come back.
  const living = (api, path = "") => new Proxy(api, {
    get(target, name) {
      const value = target[name];
      if (typeof value !== "function") {
        return value && typeof value === "object" && !value.addListener ? living(value, `${path}${String(name)}.`) : value;
      }
      return (...args) => {
        const lost = alive ? safari.loses?.(path + String(name), args[0]) : "question";
        if (lost === "question") return new Promise(() => {});
        const answer = value(...args);
        if (!lost) return answer;
        Promise.resolve(answer).catch(() => {}); // nobody hears of its error either
        return lost === "answer" ? new Promise(() => {}) : sleep(lost).then(() => (alive ? answer : new Promise(() => {})));
      };
    },
  });
  const shared = living(safari.browser);
  const browser = {
    ...shared,
    tabs: { ...shared.tabs, onUpdated: listeners.updated, onRemoved: listeners.removed, onActivated: listeners.activated, onCreated: listeners.created },
    storage: { ...shared.storage, onChanged: listeners.storage },
    alarms: { ...shared.alarms, onAlarm: listeners.alarm },
    permissions: shared.permissions && { ...shared.permissions, onAdded: listeners.sitesAdded, onRemoved: listeners.sitesRemoved },
    runtime: {
      id: "test", getURL: address,
      getManifest: () => manifest(), reload: () => { stop(); reloaded?.(); },
      onMessage: listeners.message, onConnect: listeners.connect, onStartup: listeners.startup, onInstalled: listeners.installed,
    },
  };
  const allowed = bridges.map((bridge) => bridge.base + "/");
  const request = async (url, init = {}) => {
    if (!alive) throw new TypeError("the background is gone");
    if (String(url) === browser.runtime.getURL("bridge-auth-token")) return new Response(builtIn, { status: builtIn ? 200 : 404 });
    if (!allowed.some((base) => String(url).startsWith(base))) throw new TypeError("nothing listens at " + new URL(url).origin);
    const headers = new Headers(init.headers || {});
    headers.set("Origin", "safari-web-extension://0123ABCD-test");
    workerId = headers.get("X-Safari-MCP-Worker") || workerId;
    const entry = { path: new URL(url).pathname, method: init.method || "GET", at: Date.now(), body: init.body };
    requests.push(entry);
    const response = await fetch(url, { ...init, headers, signal: init.signal ? AbortSignal.any([init.signal, gone.signal]) : gone.signal });
    entry.status = response.status;
    return response;
  };
  function stop() {
    alive = false;
    if (safari.background.running === extension) safari.background.running = null;
    for (const [id, clear] of timers) clear(id);
    timers.clear();
    unloaded.add(workerId);
    gone.abort();
    for (const view of Object.values(listeners)) for (const listener of [...view.mine.keys()]) view.removeListener(listener);
  }
  const said = (...args) => log.push(args.map(String).join(" "));
  const world = vm.createContext({
    browser, chrome: browser, fetch: request, crypto: webcrypto, addEventListener() {},
    TextEncoder, TextDecoder, URL, URLSearchParams, Headers, Request, Response, AbortController, Event, Blob, atob, btoa,
    AbortSignal: { timeout: (ms) => (safari.timersRest ? new AbortController().signal : AbortSignal.timeout(ms)) },
    setTimeout: resting(startTimer), clearTimeout: stopTimer, setInterval: resting(startBeat), clearInterval: stopBeat,
    structuredClone, performance,
    document: { readyState: "complete", addEventListener() {} },
    // The page of the background can load itself again. What it keeps in sessionStorage stays until Safari unloads it.
    location: { reload: () => { stop(); safari.seen.reloaded += 1; startExtension({ ...options, known: false, token: "", life }); } },
    sessionStorage: { getItem: (key) => life.get(key) ?? null, setItem: (key, value) => { life.set(key, String(value)); } },
    localStorage: {
      getItem: (key) => safari.kept.page.get(key) ?? null,
      setItem: (key, value) => { safari.kept.page.set(key, String(value)); },
      removeItem: (key) => { safari.kept.page.delete(key); },
    },
    console: { log: said, warn: said, error: said, debug: said },
  });
  world.self = world.window = world;
  const extension = {
    log, requests, listeners, stop,
    /** What it does with an event of that name, and how many of its timers run. */
    hears: (name) => [...heard[name].mine.values()],
    timers: () => timers.size,
    /** Reads an expression inside the background. */
    peek: (expression) => vm.runInContext(expression, world),
    /** A message from one of the extension's own pages, or from a page of a tab. */
    async message(message, sender = { url: browser.runtime.getURL("popup/popup.html") }) {
      for (const call of listeners.message.mine.values()) {
        let sent;
        const back = call(message, sender, (value) => { sent = { value }; });
        if (back && typeof back.then === "function") return back;
        if (sent) return sent.value;
      }
      return undefined;
    },
    alarm: (name) => { for (const call of [...listeners.alarm.mine.values()]) call({ name }); },
    onReload: (act) => { reloaded = act; },
  };
  Object.assign(safari.background, {
    running: extension, bridges: bridges.map((bridge) => bridge.base),
    start: () => startExtension({ ...options, known: false, token: "", life: new Map() }), // it finds the rest in storage
  });
  safari.seen.loaded += 1;
  vm.runInContext(text, world, { filename: "background.js" });
  return extension;
}

/**
 * A profile with the person's own page in front, a bridge and the extension connected to it.
 * `stored`: what an earlier background left in storage.local.
 */
export async function startLab({ bridge: bridgeOptions, safari: safariOptions, window = true, stored = {}, ...options } = {}) {
  const safari = fakeSafari(safariOptions);
  Object.assign(safari.kept.local, stored);
  const mine = window ? safari.openTab({ url: "https://person.example/", active: true, windowId: safari.openWindow({ focused: true }) }) : null;
  const bridge = await startBridge(bridgeOptions);
  let extension;
  try {
    extension = startExtension({ safari, bridges: [bridge], ...options });
  } catch (error) {
    await bridge.stop(); // or the open server would keep the test file running for ever
    throw error;
  }
  return {
    safari, bridge, mine,
    /** The background that runs now, or the one that ran last. */
    get extension() { extension = safari.background.running || extension; return extension; },
    connected: () => until(() => bridge.polling(), "the extension's first poll"),
    async stop() { safari.quit(); await bridge.stop(); },
  };
}
