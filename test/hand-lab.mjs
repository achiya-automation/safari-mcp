/**
 * One page, and every way by which a click or a text gets into it. Not a test file itself.
 *
 * extension/hand.js says once what a person's hand does, and each way has it done somewhere else: by the bridge in the
 * page, by the page itself when the bridge is gone, in a frame, in the page's own world for what stands in a closed
 * shadow root, and by AppleScript where there is no extension. handLab(way, html) puts the same page into one of these
 * places. `run` is the command as background.js has it, or the function of safari.js.
 *
 * jsdom has no layout. Here every element that is drawn has a box: the one its `data-box="left top width height"` says,
 * else the one around what it holds, else a row of its own.
 */
import { readFileSync } from "node:fs";
import { JSDOM, VirtualConsole } from "jsdom";
import { wholeSafari } from "./whole-safari.mjs";

const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");
const BACKGROUND = read("../extension/background.js");
const CONTENT = read("../extension/content.js");
const HAND = read("../extension/hand.js");
const BRIDGE = HAND + read("../extension/command-content.js");
const ADDRESS = "https://shop.test/start";
const moment = (ms = 1) => new Promise((resolve) => setTimeout(resolve, ms));

export const WAYS = ["the bridge", "the bridge is gone", "a frame", "a closed shadow root", "AppleScript"];

// ---------- what jsdom lacks ----------

const shadows = new WeakMap(); // every shadow root, closed ones too

function outOf(node) {
  return node.parentElement || node.getRootNode().host || null;
}

// Only what an attribute says: jsdom takes a millisecond and more for every getComputedStyle.
function isDrawn(el) {
  for (let at = el; at; at = outOf(at)) if (at.hidden || at.style?.display === "none") return false;
  return el.isConnected;
}

function everyElement(root) {
  return [...root.querySelectorAll("*")].flatMap((el) => [el, ...(shadows.has(el) ? everyElement(shadows.get(el)) : [])]);
}

function boxOf(el) {
  const nothing = { left: 0, top: 0, width: 0, height: 0 };
  if (!isDrawn(el)) return nothing;
  const given = el.getAttribute("data-box");
  if (given) {
    const [left, top, width, height] = given.split(" ").map(Number);
    return { left, top, width, height };
  }
  const within = [...el.children, ...(shadows.get(el)?.children || [])].map(boxOf).filter((box) => box.width && box.height);
  if (!within.length) return { left: 10, top: 10 + 25 * everyElement(el.ownerDocument).indexOf(el), width: 100, height: 20 };
  const left = Math.min(...within.map((box) => box.left)), top = Math.min(...within.map((box) => box.top));
  return {
    left, top, width: Math.max(...within.map((box) => box.left + box.width)) - left,
    height: Math.max(...within.map((box) => box.top + box.height)) - top,
  };
}

function textOf(node) {
  if (node.nodeType === 3) return node.data.replace(/[ \t\r\n]+/g, " ");
  if (node.nodeType !== 1 || /^(?:SCRIPT|STYLE)$/.test(node.nodeName) || !isDrawn(node)) return "";
  return node.nodeName === "BR" ? "\n" : [...node.childNodes].map(textOf).join("");
}

function layOut(view) {
  view.PointerEvent ||= view.MouseEvent;
  const { attachShadow } = view.Element.prototype;
  view.Element.prototype.attachShadow = function (options) {
    const root = attachShadow.call(this, options);
    shadows.set(this, root);
    return root;
  };
  view.Element.prototype.scrollIntoView = function () {};
  view.Element.prototype.getBoundingClientRect = function () {
    const { left, top, width, height } = boxOf(this);
    return { left, top, width, height, x: left, y: top, right: left + width, bottom: top + height };
  };
  Object.defineProperty(view.HTMLElement.prototype, "innerText", { configurable: true, get() { return textOf(this).trim(); } });
  const topmost = function (x, y) {
    return [...this.querySelectorAll("*")].reverse().find((el) => {
      const box = boxOf(el);
      return el.style?.pointerEvents !== "none" && x >= box.left && x < box.left + box.width && y >= box.top && y < box.top + box.height;
    }) || null;
  };
  view.Document.prototype.elementFromPoint = topmost;
  view.ShadowRoot.prototype.elementFromPoint = topmost;
}

// ---------- the extension ----------

/** Every function of background.js by its name, and the commands that `handleCommand` knows. */
const FUNCTIONS = new Map([...BACKGROUND.matchAll(/^(?:async )?function (\w+)\([^]*?\n\}\n/gm)].map(([source, name]) => [name, source]));

function commandCase(name) {
  const start = BACKGROUND.indexOf(`\n    case "${name}":`) + 1;
  if (!start) throw new Error(`background.js has no command ${name}`);
  return BACKGROUND.slice(start, start + 4 + BACKGROUND.slice(start + 4).search(/\n {4}(?:case "|default:|\/\/ --- )/) + 1);
}

/** A window as the extension's own world has it: what a page has put on its own is not there, and the other way round. */
export function ownWorld(view) {
  return new Proxy({}, {
    get(own, key) {
      if (key in own) return own[key];
      const value = /^(?:__|mcp)/.test(String(key)) ? undefined : view[key];
      return typeof value === "function" && !value.prototype ? value.bind(view) : value;
    },
  });
}

function extension(top, frames, bridge) {
  const nothing = { addListener() {}, removeListener() {} };
  top.browser = {
    runtime: { connect: () => ({ postMessage() {}, disconnect() {}, onDisconnect: nothing }), onMessage: nothing, sendMessage: async () => ({ owned: false }) },
    storage: { local: { get: async () => ({ mcpEnabled: false }), set: async () => {} }, onChanged: nothing },
  };
  top.eval(`(function (window) { ${BRIDGE} })`)(ownWorld(top));
  const over = (value) => (value === undefined ? value : JSON.parse(JSON.stringify(value))); // Safari copies what crosses
  const tab = { id: 1, url: ADDRESS, status: "complete" };
  const browser = {
    tabs: {
      get: async () => tab,
      sendMessage: async (_tab, message) => new Promise((answer, fail) => {
        if (!bridge) return fail(new Error("Could not establish connection. Receiving end does not exist."));
        if (!top.__mcpContentCommandState.listener(over(message), {}, (said) => answer(over(said)))) answer(undefined);
      }),
    },
    scripting: {
      executeScript: async ({ target, world, func, args = [] }) => Promise.all(frames
        .filter(({ frameId }) => target.allFrames || (target.frameIds || [0]).includes(frameId))
        .map(async ({ frameId, view }) => {
          const seen = world === "ISOLATED" ? ownWorld(view) : view;
          try {
            const run = view.eval(`(function (window) { return (${func}); })`)(seen);
            return { frameId, result: over(await run(...over(args.filter((value) => value !== undefined)))) };
          } catch (error) {
            return { frameId, error: String(error?.message || error) };
          }
        })),
    },
  };
  const given = {
    browser, targetTab: tab, tabId: tab.id, sessionId: "lab", sleep: moment, console: { ...console, warn() {}, error() {} },
    _helpersInjected: new Map(), _injectionBlockedTabs: new Set(), _keptOut: [], _REFUSED: /does not have access/, MAIN_WORLD_INJECT_MS: 3000,
    _PAGE_ANSWER_MS: 10000, _PAGE_SILENT: "(the page is not answering)", crypto: globalThis.crypto, _whoseFrame() {},
    getActiveTab: async () => tab, waitForTabLoad: async () => {}, _ask: (question) => question(),
    _followed: async (_tab, { to }) => `Navigated to: ${to}`,
  };
  const functions = HAND + [...FUNCTIONS].filter(([name]) => !(name in given)).map(([, source]) => source).join("");
  const known = {};
  return async (type, payload = {}) => {
    known[type] ||= new Function(...Object.keys(given), "command", "payload",
      `${functions}\nreturn (async () => { switch (command) { ${commandCase(type)} } })();`);
    const answer = await known[type](...Object.values(given), type, { ...payload });
    await moment(); // what is only scheduled comes right behind the answer
    return answer;
  };
}

// ---------- the server's own way ----------

const OWN = {
  click: "click", fill: "fill", type_text: "typeText", press_key: "pressKey", hover: "hover", double_click: "doubleClick",
  right_click: "rightClick", clear_field: "clearField", scroll: "scroll", scroll_to: "scrollTo",
};

function appleScript(top) {
  const safari = wholeSafari({ replaced: "", give: ["withPageRoute", ...Object.values(OWN)].join() });
  return (type, payload = {}) => safari.withPageRoute({ run: async (script) => top.eval(script) }, () => safari[OWN[type]](payload));
}

// ---------- the page ----------

/**
 * @param {string} way  one of WAYS
 * @param {string} html  the page, or what stands in the frame or in the shadow root
 */
export function handLab(way, html) {
  const left = [];
  const virtualConsole = new VirtualConsole();
  virtualConsole.on("jsdomError", (error) => { if (/Not implemented: navigation/i.test(error.message || "")) left.push(error.message); });
  const around = { "a frame": "<iframe></iframe>", "a closed shadow root": "<sealed-box></sealed-box>" }[way] || html;
  const { window: top } = new JSDOM(`<body>${around}</body>`, { url: ADDRESS, pretendToBeVisual: true, runScripts: "outside-only", virtualConsole });
  layOut(top);
  top.eval(CONTENT); // at document_start, so that it hears of closed shadow roots
  let place = top.document;
  const frames = [{ frameId: 0, view: top }];
  if (way === "a frame") {
    const view = /** @type {any} */ (top.document.querySelector("iframe").contentWindow);
    layOut(view);
    view.document.body.innerHTML = html;
    place = view.document;
    frames.push({ frameId: 7, view });
  } else if (way === "a closed shadow root") {
    place = top.eval(`document.querySelector("sealed-box").attachShadow({ mode: "closed" })`);
    place.innerHTML = html;
  }
  const seen = [];
  return {
    /** What the page has heard, once `hears` was asked for it. */
    seen,
    /** How often the page was left. */
    left,
    window: frames.at(-1).view,
    /** The element that a selector means here, also in the frame or in the closed root. */
    $: (selector) => /** @type {any} */ (place.querySelector(selector)),
    $$: (selector) => /** @type {any[]} */ ([...place.querySelectorAll(selector)]),
    /** Writes down each of these events on these elements: "click #buy". */
    hears(selector, ...types) {
      for (const el of place.querySelectorAll(selector)) {
        for (const type of types) el.addEventListener(type, () => seen.push(`${type} ${el.id ? `#${el.id}` : el.localName}`));
      }
    },
    /** The tab stands behind another one from now on. Safari tells of a focus that moves there by focusin and focusout alone. */
    behind() {
      for (const { view } of frames) {
        view.document.hasFocus = () => false;
        for (const type of ["focus", "blur"]) view.addEventListener(type, (event) => { if (event.isTrusted) event.stopImmediatePropagation(); }, true);
      }
    },
    run: way === "AppleScript" ? appleScript(top) : extension(top, frames, way !== "the bridge is gone"),
    close() {
      try { top.__mcpContentCommandState?.cleanup?.(); } catch {}
      try { top.__mcpKeepaliveState?.cleanup?.(); } catch {}
      top.close();
    },
  };
}

/** The same page in each way: `work(lab, way)`. */
export async function inEveryWay(html, work, ways = WAYS) {
  for (const way of ways) {
    const lab = handLab(way, html);
    try { await work(lab, way); } catch (error) {
      error.message = `${way}: ${error.message}`;
      throw error;
    } finally { lab.close(); }
  }
}
