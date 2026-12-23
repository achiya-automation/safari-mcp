// extension/presence.js on a page: the agent's pointer arrives where the click will land, says whose it is, asks the
// person when they are needed, and leaves the page as it was. The page is a jsdom document. What jsdom has no idea of
// (animations, popovers, layout) is a small stand-in here, and every animation ends at once.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";
import { ASK_MS } from "../jobs.js";
import { openRefBook } from "../snapshot-refs.js";

const read = (name) => readFileSync(new URL(`../extension/${name}`, import.meta.url), "utf8");
const PRESENCE = read("presence.js");
const COMMAND_CONTENT = read("hand.js") + read("command-content.js");
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(test, what) { // generous: a busy Mac pauses processes
  for (const end = Date.now() + 10000; !test(); await sleep(5)) if (Date.now() > end) throw new Error(`${what} did not happen`);
}

const PAGE = `<!doctype html><title>Shop</title>
<button id="buy" data-box="100,200,80,40">Buy</button>
<button id="far" data-box="100,2000,80,40" data-mcp-ref="4_7">Far away</button>
<input id="mail" data-box="300,100,400,30"><input id="city" data-box="300,150,400,30">
<textarea id="note" data-box="300,300,400,200"></textarea>
<button id="none" data-box="0,0,0,0">Not there</button>`;

/**
 * @param {object} [options]
 * @param {boolean} [options.visible]  whether the page is in view
 * @param {boolean} [options.still]    the person asked for less motion
 * @param {Record<string, number>} [options.times]  constants of the file to shorten
 * @param {(message: object) => any} [options.background]  answers what the page sends
 */
function open({ html = PAGE, visible = true, still = false, times = {}, background = () => ({ ok: true }) } = {}) {
  const { window } = new JSDOM(html, { url: "https://shop.example/", runScripts: "outside-only", pretendToBeVisual: true });
  const { document } = window;
  const page = { window, document, visible, focused: true, roots: [], moves: [], sent: [], scrolled: [], listeners: new Map() };

  Object.defineProperty(document, "visibilityState", { get: () => (page.visible ? "visible" : "hidden") });
  document.hasFocus = () => page.focused;
  Object.defineProperty(document.documentElement, "clientWidth", { get: () => 1000 });
  window.innerWidth = 1000;
  window.innerHeight = 700;
  window.matchMedia = (query) => ({ matches: still && /reduced-motion/.test(query) });

  // Layout: an element lies where its data-box says, and scrolling to it brings it to the middle.
  let shift = 0;
  window.Element.prototype.getBoundingClientRect = function () {
    const [left, top, width, height] = (this.getAttribute?.("data-box") || "0,0,0,0").split(",").map(Number);
    const y = top - (this.getRootNode() === document ? shift : 0);
    return { left, top: y, width, height, right: left + width, bottom: y + height, x: left, y };
  };
  window.Element.prototype.scrollIntoView = function (options) {
    page.scrolled.push({ id: this.id, options });
    const [, top, , height] = this.getAttribute("data-box").split(",").map(Number);
    shift = top + height / 2 - 350;
  };
  document.elementFromPoint = (x, y) => [...document.querySelectorAll("[data-box]")].find((one) => {
    const box = one.getBoundingClientRect();
    return x > box.left && x < box.right && y > box.top && y < box.bottom;
  }) || modals.findLast((one) => one.isConnected) || document.body;

  // A modal dialog: its backdrop lies over the page, the last one opened over the others.
  const modals = [];
  window.HTMLDialogElement.prototype.showModal = function () { this.setAttribute("open", ""); modals.push(this); };
  window.HTMLDialogElement.prototype.close = function () { this.removeAttribute("open"); modals.splice(modals.indexOf(this), 1); };

  // Movement
  const running = new Map();
  window.Element.prototype.animate = function (frames, options) {
    const one = { playState: "finished", finished: Promise.resolve(), cancel() { one.playState = "idle"; } };
    page.moves.push({ of: this.getAttribute("class"), frames, options });
    running.set(this, []);
    return one;
  };
  window.Element.prototype.getAnimations = function () { return running.get(this) || []; };

  // The shadow tree is closed, so the test keeps the key. A popover is a flag, which a move to another place takes away.
  const attach = window.Element.prototype.attachShadow;
  window.Element.prototype.attachShadow = function (init) {
    const root = attach.call(this, init);
    page.roots.push({ host: this, root, mode: init.mode });
    return root;
  };
  window.CSSStyleSheet = class { replaceSync(text) { this.text = text; } };
  const matches = window.Element.prototype.matches;
  const shown = new Map();
  window.Element.prototype.matches = function (selector) {
    if (selector === ":popover-open") return this.isConnected && shown.get(this) === this.parentNode;
    return selector === ":modal" ? modals.includes(this) : matches.call(this, selector);
  };
  window.HTMLElement.prototype.showPopover = function () { shown.set(this, this.parentNode); page.raised = (page.raised || 0) + 1; };
  window.HTMLElement.prototype.hidePopover = function () { shown.delete(this); };

  // A trusted event cannot be made, so the listeners are kept to be called with one.
  const listen = window.EventTarget.prototype.addEventListener;
  window.EventTarget.prototype.addEventListener = function (type, listener, ...rest) {
    const target = this ?? window; // called without one, it is the window's
    if (!page.listeners.has(target)) page.listeners.set(target, []);
    page.listeners.get(target).push({ type, listener });
    return listen.call(this, type, listener, ...rest);
  };
  const unlisten = window.EventTarget.prototype.removeEventListener;
  window.EventTarget.prototype.removeEventListener = function (type, listener, ...rest) {
    const mine = page.listeners.get(this ?? window) || [];
    const at = mine.findIndex((one) => one.type === type && one.listener === listener);
    if (at >= 0) mine.splice(at, 1);
    return unlisten.call(this, type, listener, ...rest);
  };

  const events = { addListener() {}, removeListener() {} };
  window.browser = {
    runtime: {
      connect: () => ({ postMessage() {}, disconnect() {}, onDisconnect: events }), onMessage: events,
      sendMessage: async (message) => {
        if (!/^mcpAsk/.test(message?.action || "")) return { owned: false };
        page.sent.push(message);
        return background(message);
      },
    },
    storage: { local: { get: async () => ({ mcpEnabled: false }), set: async () => {} }, onChanged: events },
  };
  window.eval(COMMAND_CONTENT);
  let source = PRESENCE;
  for (const [name, value] of Object.entries(times)) {
    assert.match(source, new RegExp(`const ${name} = \\d+;`));
    source = source.replace(new RegExp(`const ${name} = \\d+;`), `const ${name} = ${value};`);
  }
  window.eval(source);

  return Object.assign(page, {
    tell: (order) => window.__mcpPresence({ name: "Claude", ...order }),
    /** What is drawn inside the closed shadow tree. */
    drawn: () => { const last = page.roots.at(-1); return last?.host.isConnected ? last.root : null; },
    find: (selector) => page.drawn()?.querySelector(selector) ?? null,
    tip: () => {
      const at = (axis) => Number(/\((-?[\d.]+)px/.exec(page.find(`.${axis}`).style.transform)[1]);
      return { x: at("x"), y: at("y") };
    },
    trusted: (target, type, more = {}) => {
      for (const one of page.listeners.get(target) || []) if (one.type === type) one.listener({ isTrusted: true, type, ...more });
    },
    /** The person's own press on the word. The window hears of it first, and of the closed tree it sees only the host. */
    press: () => {
      const { host } = page.roots.at(-1);
      page.trusted(window, "click", { target: host, composedPath: () => [host, document.documentElement, document, window], stopImmediatePropagation() {} });
    },
    look: (visible) => { page.visible = visible; document.dispatchEvent(new window.Event("visibilitychange")); },
    /** The person's own scrolling, to so many pixels from the top. */
    scroll: (y) => { shift = y; },
    untouched: () => document.body.outerHTML,
  });
}

const SAYS = {
  lang: "en", dir: "ltr", needs: "\uE000Claude\uE001 is waiting for you.", what: "The code from your phone", when: "When it\u2019s done,",
  go: "let Claude go on", going: "\uE000Claude\uE001 goes on.", failed: "That didn\u2019t work.", ask: "a1b2c",
};
const text = (element) => element.textContent.replace(/\s+/g, " ").trim();

test("before a click the pointer stands on the thing itself, with the agent's name, and presses", async () => {
  const page = open();
  const before = page.untouched();
  const answer = await page.tell({ do: "point", how: "press", target: { selector: "#buy" } });
  assert.deepEqual({ ...answer }, { drawn: true, seen: true, x: 140, y: 220 });
  assert.deepEqual(page.tip(), { x: 140, y: 220 });
  assert.equal(page.find(".tag").textContent, "Claude");
  assert.equal(page.moves.filter((move) => move.of === "wave").length, 1, "one press, one ripple");
  assert.equal(page.untouched(), before, "nothing in the page itself changed");
  assert.equal(page.roots[0].mode, "closed");
  assert.equal(page.roots[0].host.parentElement, page.document.documentElement, "beside the body, not in it");
});

test("it aims with the search of the click itself: by ref, by words, by place", async () => {
  const page = open();
  await page.tell({ do: "point", how: "press", target: { text: "Buy" } });
  assert.deepEqual(page.tip(), { x: 140, y: 220 });
  await page.tell({ do: "point", how: "press", target: { x: 320, y: 110 } });
  assert.deepEqual(page.tip(), { x: 500, y: 115 }, "the middle of the field at that place, where the click goes");
  await page.tell({ do: "point", how: "press", target: { ref: "4_7" } });
  assert.deepEqual(page.tip(), { x: 140, y: 350 }, "scrolled into view first");
  assert.deepEqual(page.scrolled.map((one) => [one.id, one.options.behavior]), [["far", "instant"]], "and only that one was scrolled to");
});

test("a ref leads the pointer to the element that has it, and not to a copy that took its mark", async () => {
  for (const [order, target] of [["press", (ref) => ({ ref })], ["write", (ref) => ({ fields: [`[data-mcp-ref="${ref}"]`] })]]) {
    const page = open();
    const mine = page.document.getElementById("buy");
    const ref = page.window.eval(`(${openRefBook})(3, "")`)(mine);
    const copy = mine.cloneNode(true);
    copy.setAttribute("data-box", "100,400,80,40"); // and its own is 100,200,80,40
    mine.before(copy);
    mine.removeAttribute("data-mcp-ref");
    await page.tell({ do: "point", how: order, target: target(ref) });
    const { y } = page.tip();
    assert.ok(y > 200 && y < 240, `${order}: ${y}`);
  }
});

test("a thing that cannot be seen or found leaves the pointer where it was", async () => {
  const page = open();
  await page.tell({ do: "point", how: "press", target: { selector: "#buy" } });
  for (const target of [{ selector: "#none" }, { selector: "#nowhere" }, { selector: "[[" }]) {
    const answer = await page.tell({ do: "point", how: "press", target });
    assert.equal(answer.drawn, true);
    assert.deepEqual(page.tip(), { x: 140, y: 220 });
  }
  assert.equal(page.moves.filter((move) => move.of === "wave").length, 1);
});

test("while it writes, the pointer stays off the words and every field gets its ring", async () => {
  const page = open();
  await page.tell({ do: "point", how: "write", target: { fields: ["#mail", "#city", "#nowhere"] } });
  assert.equal(page.moves.filter((move) => move.of === "ring").length, 2);
  assert.ok(page.tip().y > 120, "held at the lower edge of the field");
  page.document.getElementById("note").focus();
  await page.tell({ do: "point", how: "write", target: { focused: true } });
  assert.equal(page.moves.filter((move) => move.of === "ring").length, 3, "typing goes to the field that has the focus");
});

test("a page nobody looks at gets nothing and holds nobody up; whoever comes to look sees the last place", async () => {
  const page = open({ visible: false });
  for (const target of [{ selector: "#mail" }, { selector: "#buy" }]) {
    assert.deepEqual({ ...await page.tell({ do: "point", how: "press", target }) }, { drawn: false, seen: false });
  }
  assert.equal(page.roots.length, 0, "not one element was made");
  page.look(true);
  await until(page.drawn, "drawing it");
  await sleep(20);
  assert.deepEqual(page.tip(), { x: 140, y: 220 });
  assert.equal(page.moves.filter((move) => move.of === "wave").length, 0, "that press was long ago");
});

test("whoever comes to look long after the last action finds an ordinary page", async () => {
  const page = open({ visible: false, times: { LEAVE_MS: 30 } });
  await page.tell({ do: "point", how: "press", target: { selector: "#buy" } });
  await sleep(50);
  page.look(true);
  await sleep(20);
  assert.equal(page.drawn(), null);
});

test("without orders it turns hollow, then leaves, and nothing of it stays behind", async () => {
  const page = open({ times: { REST_MS: 500, LEAVE_MS: 700 } });
  const its = () => (page.listeners.get(page.window) || []).filter((one) => /^(mousemove|resize|pagehide|pointerdown|dblclick)$/.test(one.type)).length;
  const before = page.document.documentElement.outerHTML;
  await page.tell({ do: "here", target: { selector: "#buy" } });
  assert.equal(its(), 5);
  const hollow = () => page.find(".me").classList.contains("hollow");
  assert.equal(hollow(), false);
  await until(hollow, "turning hollow");
  await until(() => !page.drawn(), "leaving");
  assert.equal(page.document.documentElement.outerHTML, before);
  assert.equal(its(), 0);
});

test("a question: one sentence with one word to press, and only a real press counts", async () => {
  const page = open({ times: { STEADY_MS: 0 } });
  const answer = await page.tell({ do: "here", state: "waiting", says: SAYS });
  assert.equal(answer.seen, true);
  const line = page.find(".line");
  assert.equal(text(line), "Claude is waiting for you. The code from your phone. When it\u2019s done, let Claude go on");
  assert.equal(line.getAttribute("role"), "status");
  assert.equal(page.find(".name").textContent, "Claude");
  const word = page.find("button");
  word.click(); // what a script of the page, or an agent, can do
  await sleep(5);
  assert.deepEqual(page.sent, []);
  page.press();
  await sleep(5);
  assert.deepEqual(page.sent.map((one) => ({ ...one })), [{ action: "mcpAskDoneV1", ask: "a1b2c" }]);
  assert.equal(text(page.find(".line")), "Claude goes on.");
});

test("a press that comes before the question can have been read is not an answer to it", async () => {
  const page = open({ times: { STEADY_MS: 300 } });
  await page.tell({ do: "here", state: "waiting", says: SAYS });
  page.press(); // the second click of a double click, or one that was meant for the page
  await sleep(5);
  assert.deepEqual(page.sent, []);
  await page.tell({ do: "here", state: "waiting", says: { ...SAYS } }); // the same question again is no new one
  await sleep(310);
  page.press();
  await sleep(5);
  assert.equal(page.sent.length, 1);
});

test("a press that did not arrive says so once, and can be tried again", async () => {
  const page = open({ background: () => ({ ok: false }), times: { STEADY_MS: 0 } });
  await page.tell({ do: "here", state: "waiting", says: SAYS });
  const word = page.find("button");
  for (const _ of [1, 2]) {
    page.press();
    await sleep(5);
  }
  assert.equal(page.sent.length, 2);
  assert.match(text(page.find(".line")), /When it\u2019s done, let Claude go on ?That didn\u2019t work\.$/, "the sentence with the word to press stays whole");
  assert.equal(word.disabled, false);
});

test("a press for a question that is over takes the sentence away, and says of nothing that it didn\u2019t work", async () => {
  const page = open({ background: () => ({ ok: false, over: true }), times: { REST_MS: 500, LEAVE_MS: 700, STEADY_MS: 0 } });
  await page.tell({ do: "here", state: "waiting", says: SAYS });
  page.press();
  await until(() => page.find(".line").hidden, "the end of the sentence");
  await until(() => !page.drawn(), "the pointer leaving, as nobody works here");
});

test("a question stays open while the agent reads on, in view or not, and ends when the agent goes on", async () => {
  const page = open();
  await page.tell({ do: "here", state: "waiting", says: SAYS });
  await page.tell({ do: "here" });
  assert.equal(page.find(".line").hidden, false);
  page.look(false);
  await page.tell({ do: "here", state: "waiting", says: SAYS });
  await page.tell({ do: "here" });
  page.look(true);
  await sleep(20);
  assert.equal(page.find(".line").hidden, false);
  await page.tell({ do: "here", state: "working" });
  assert.equal(page.find(".line").hidden, true);
});

test("a question that nobody takes back, as when the extension is switched off, leaves after the server has given it up", async () => {
  const page = open();
  const long = new Map(); // the timers of a minute and more, which no test waits for
  const { setTimeout: start, clearTimeout: stop } = page.window;
  page.window.setTimeout = (run, ms, ...rest) => {
    const id = start(run, ms, ...rest);
    if (ms >= 60000) long.set(id, { run, ms });
    return id;
  };
  page.window.clearTimeout = (id) => { long.delete(id); stop(id); };
  for (const _ of [1, 2]) await page.tell({ do: "here", state: "waiting", says: SAYS });
  const [{ run, ms }, ...others] = long.values();
  assert.deepEqual(others, [], "asked again, the time begins anew");
  assert.ok(ms > ASK_MS && ms < ASK_MS + 5 * 60000, `${ms}`);
  run();
  await until(() => !page.drawn(), "leaving");
});

test("the agent asks again about once a minute, and nothing on the page moves; another question is another sentence", async () => {
  const page = open({ times: { STEADY_MS: 0 } });
  const ask = (says = SAYS) => page.tell({ do: "here", state: "waiting", says });
  await ask();
  const [line, word] = [page.find(".line"), page.find("button")];
  const parts = [...line.childNodes];
  word.focus(); // with the keyboard, or VoiceOver
  assert.equal(page.roots[0].root.activeElement, word);
  await ask({ ...SAYS });
  assert.deepEqual([...line.childNodes], parts, "a screen reader would read it all again");
  assert.equal(page.roots[0].root.activeElement, word);
  assert.equal(page.raised, 1, "it is on top already, and going there again takes the keyboard away");
  await ask({ ...SAYS, ask: "d3e4f" });
  assert.notEqual(page.find("button"), word);
  // The same words after an answer are a new sentence.
  page.press();
  await until(() => text(line) === "Claude goes on.", "the answer");
  await ask({ ...SAYS, ask: "d3e4f" });
  assert.match(text(line), /^Claude is waiting for you\./);
});

test("a question that is asked again leaves the page where the person has scrolled it, also in other words or after a look elsewhere", async () => {
  const page = open();
  const ask = (more, selector = "#far") => page.tell({ do: "point", how: "write", target: { selector }, state: "waiting", says: { ...SAYS, ...more } });
  await ask();
  assert.deepEqual(page.scrolled.map((one) => one.id), ["far"], "the first time it shows the place");
  const [tip, moves] = [page.tip(), page.moves.length];
  page.scroll(0); // up again, to read
  await ask();
  await ask({ what: "Only the code" });
  assert.match(text(page.find(".line")), /Only the code\./);
  page.look(false);
  await ask({ what: "Only the code" });
  await page.tell({ do: "point", how: "press", target: { selector: "#buy" } }); // the agent looks around meanwhile
  page.look(true);
  await sleep(20);
  assert.equal(page.scrolled.length, 1, "nothing scrolls the page of a person who reads");
  assert.deepEqual([page.tip(), page.moves.length], [tip, moves], "and nothing moves on it");
  page.scroll(1900); // the thing is in the window again, a little lower
  await ask({ what: "Only the code" });
  assert.deepEqual([page.scrolled.length, page.tip().y > tip.y - 300 && page.tip().y !== tip.y], [1, true], "the pointer goes back to it");
  await ask({}, "#city");
  assert.deepEqual(page.scrolled.map((one) => one.id), ["far", "city"], "another field is another place");
});

test("whoever comes to a question is led to its place, whatever the agent did in the page since", async () => {
  const page = open({ visible: false });
  await page.tell({ do: "point", how: "write", target: { selector: "#far" }, state: "waiting", says: SAYS });
  await page.tell({ do: "here" });
  await page.tell({ do: "point", how: "press", target: { selector: "#buy" } });
  page.look(true);
  await until(() => page.scrolled.length, "the way there");
  assert.equal(page.scrolled[0].id, "far");
  assert.equal(page.find(".line").hidden, false);
});

test("words of an agent are words: no markup of theirs becomes part of the sentence", async () => {
  const page = open();
  await page.tell({ do: "here", name: "<b>x</b>", state: "waiting", says: { ...SAYS, what: "<img src=x onerror=alert(1)>" } });
  assert.equal(page.find("img"), null);
  assert.equal(page.find(".tag").childElementCount, 0);
  assert.match(text(page.find(".line")), /<img src=x onerror=alert\(1\)>/);
});

test("the box is as wide as its longest line, and measures again when its words change", async () => {
  const page = open();
  let longest = 350;
  page.window.Range.prototype.getBoundingClientRect = () => ({ width: longest });
  await page.tell({ do: "here", state: "waiting", says: SAYS });
  const line = page.find(".line");
  assert.equal(line.style.width, ""); // jsdom gives it no size, so there is nothing to spare
  line.setAttribute("data-box", "200,14,600,90");
  await page.tell({ do: "here", state: "waiting", says: SAYS });
  assert.equal(line.style.width, "391px"); // the words, 20 px at each side, and one for rounding
  longest = 560;
  await page.tell({ do: "here", state: "waiting", says: SAYS });
  assert.equal(line.style.width, "");
});

test("stopped by the person: hollow, and soon out of the way", async () => {
  const page = open({ times: { STOPPED_MS: 300 } });
  await page.tell({ do: "point", how: "press", target: { selector: "#buy" } });
  await page.tell({ do: "here", state: "stopped" });
  assert.equal(page.find(".me").classList.contains("hollow"), true);
  await until(() => !page.drawn(), "leaving");
});

test("a picture for the agent is taken without the pointer", async () => {
  const page = open();
  await page.tell({ do: "point", how: "press", target: { selector: "#buy" } });
  assert.match(page.drawn().adoptedStyleSheets[0].text, /\.away\{opacity:0!important\}/);
  const away = () => page.find(".all").classList.contains("away");
  await page.tell({ do: "away" });
  assert.equal(away(), true);
  assert.equal(page.find(".all").hidden, false, "taken away and put back, a sentence would be read out again");
  await page.tell({ do: "back" });
  assert.equal(away(), false);
  // Where macOS takes the picture, a script of the server asks for the same with an event, and hears whether it is drawn.
  const say = (what) => page.document.dispatchEvent(new page.window.Event(`safari-mcp-pointer-${what}`, { cancelable: true }));
  assert.equal(say("away"), false);
  assert.equal(away(), true);
  assert.equal(say("back"), true);
  assert.equal(away(), false);
  await page.tell({ do: "gone" });
  assert.equal(page.drawn(), null);
  assert.equal(say("away"), true, "nothing to wait for");
});

test("a page that comes into view only for a picture does not draw it there, and shows it to whoever comes to look", async () => {
  const page = open({ visible: false, times: { AWAY_MS: 200 } });
  await page.tell({ do: "point", how: "press", target: { selector: "#buy" } });
  await page.tell({ do: "away" });
  page.look(true);
  await page.tell({ do: "here", state: "waiting", says: SAYS }); // while the picture is taken
  await sleep(20);
  assert.equal(page.drawn(), null);
  page.look(false);
  await page.tell({ do: "back" });
  assert.equal(page.drawn(), null);
  page.look(true);
  assert.match(text(page.find(".line")), /^Claude is waiting for you\./);
  // Whoever took a picture may be gone before it says so.
  await page.tell({ do: "away" });
  await until(() => !page.find(".all").classList.contains("away"), "the pointer's return");
});

test("it steps aside for the person's own mouse, not for one that a script moves", async () => {
  const page = open();
  await page.tell({ do: "point", how: "press", target: { selector: "#buy" } });
  const faint = () => page.find(".me").classList.contains("faint");
  page.window.dispatchEvent(new page.window.MouseEvent("mousemove", { clientX: 142, clientY: 224 }));
  assert.equal(faint(), false);
  page.trusted(page.window, "mousemove", { clientX: 142, clientY: 224 });
  assert.equal(faint(), true);
  page.trusted(page.window, "mousemove", { clientX: 600, clientY: 600 });
  assert.equal(faint(), false);
});

test("under the person's mouse it is faint only while it stays there", async () => {
  const page = open();
  await page.tell({ do: "point", how: "press", target: { selector: "#buy" } });
  page.trusted(page.window, "mousemove", { clientX: 142, clientY: 224 });
  await page.tell({ do: "point", how: "press", target: { selector: "#buy" } });
  assert.equal(page.find(".me").classList.contains("faint"), true, "still under the mouse");
  await page.tell({ do: "point", how: "press", target: { selector: "#mail" } });
  assert.equal(page.find(".me").classList.contains("faint"), false, "it went on, and the mouse did not");
});

test("while the person types in the field it stands on, it hides, as the Mac's own pointer does", async () => {
  const page = open();
  const faint = () => page.find(".me").classList.contains("faint");
  const field = page.document.querySelector("#mail");
  await page.tell({ do: "point", how: "write", target: { selector: "#mail" } });
  field.focus();
  page.trusted(page.window, "keydown");
  assert.equal(faint(), false, "native keys of the agent are trusted too, and nobody waits for the person");

  await page.tell({ do: "point", how: "write", target: { selector: "#mail" }, state: "waiting", says: SAYS });
  field.dispatchEvent(new page.window.KeyboardEvent("keydown", { key: "4", bubbles: true }));
  assert.equal(faint(), false, "a key that a script presses");
  page.document.querySelector("#note").focus();
  page.trusted(page.window, "keydown");
  assert.equal(faint(), false, "they type somewhere else");
  field.focus();
  page.trusted(page.window, "keydown");
  assert.equal(faint(), true);
  await page.tell({ do: "point", how: "write", target: { selector: "#mail" }, state: "waiting", says: SAYS });
  assert.equal(faint(), true, "the agent asks again and the person is still typing");
  await page.tell({ do: "here", state: "working" });
  assert.equal(faint(), false, "the agent goes on");
});

test("a field low in the window comes to the middle when the person has to fill it", async () => {
  const page = open({ html: `<!doctype html><title>Code</title><input id="code" data-box="300,650,400,30">` });
  await page.tell({ do: "point", how: "write", target: { selector: "#code" } });
  assert.deepEqual(page.scrolled, [], "the agent writes there: nothing has to move");
  await page.tell({ do: "point", how: "write", target: { selector: "#code" }, state: "waiting", says: SAYS });
  assert.deepEqual(page.scrolled.map((one) => [one.id, one.options.block, one.options.behavior]), [["code", "center", "instant"]]);
  assert.ok(page.tip().y < 400, "and the pointer went with it");
});

test("whoever asked their Mac for less motion gets a pointer that is simply there", async () => {
  const page = open({ still: true });
  await page.tell({ do: "point", how: "press", target: { selector: "#buy" } });
  await page.tell({ do: "point", how: "press", target: { selector: "#mail" } });
  assert.deepEqual(page.tip(), { x: 500, y: 115 });
  assert.equal(page.moves.filter((move) => ["x", "y", "arrow"].includes(move.of)).length, 0);
});

test("the name hangs on the side that has room for it", async () => {
  const page = open({ html: `<button id="corner" data-box="960,660,40,40">Go</button>` });
  // jsdom has no layout, so the tag tells its size here.
  Object.defineProperty(page.window.HTMLElement.prototype, "offsetWidth", { get() { return this.className.includes("tag") ? 70 : 0; } });
  Object.defineProperty(page.window.HTMLElement.prototype, "offsetHeight", { get() { return this.className.includes("tag") ? 31 : 0; } });
  await page.tell({ do: "point", how: "press", target: { selector: "#corner" } });
  assert.deepEqual([...page.find(".tag").classList].sort(), ["left", "tag", "up"]);
});

test("on a page that enlarges itself the drawing keeps its size, so every place in it is one in the window", async () => {
  const page = open({ html: `<button id="buy" data-box="100,200,80,40">Buy</button><dialog id="in"></dialog>` });
  // jsdom knows nothing of `zoom`: here a box counts it as Safari does, its own and that of everything around it. That a
  // dialog grows into place (`transform`) counts too, but no longer for what lies on top of everything.
  let larger = 1.5;
  let growing = 1;
  const drawnAt = () => {
    const { host, root } = page.roots[0];
    return larger * (host.closest("dialog") ? 1.3 * (host.matches(":popover-open") ? 1 : growing) : 1) * (root.querySelector(".all").style.zoom || 1);
  };
  const { prototype } = page.window.Element;
  const box = prototype.getBoundingClientRect;
  prototype.getBoundingClientRect = function () {
    const width = this.className === "all" && Number(/\.all\{width:(\d+)px\}/.exec(page.roots[0].root.adoptedStyleSheets[0].text)?.[1]);
    return width ? { ...box.call(this), width: width * drawnAt() } : box.call(this);
  };
  const same = (what) => assert.ok(Math.abs(drawnAt() - 1) < 0.001, `${what}: ${drawnAt()}`);

  await page.tell({ do: "point", how: "press", target: { selector: "#buy" } });
  same("a page one and a half times as large");
  assert.deepEqual(page.tip(), { x: 140, y: 220 });
  larger = 0.8;
  page.window.dispatchEvent(new page.window.Event("resize"));
  same("another size in another window");
  page.document.getElementById("in").showModal();
  await page.tell({ do: "here", state: "waiting", says: SAYS });
  same("inside a dialog that is larger once more");
  page.document.getElementById("in").close();
  await sleep(0);
  same("on the page again");
  growing = 0.5;
  page.document.getElementById("in").showModal();
  await sleep(0);
  assert.equal(page.roots[0].host.parentNode.id, "in");
  same("inside a dialog that still grows into place");
});

test("a page that throws the pointer out, or opens a dialog over it, has it back on top with the next order", async () => {
  const page = open();
  await page.tell({ do: "point", how: "press", target: { selector: "#buy" } });
  page.roots[0].host.remove();
  await page.tell({ do: "point", how: "press", target: { selector: "#mail" } });
  assert.equal(page.roots.length, 1);
  assert.equal(page.roots[0].host.isConnected, true);
  assert.equal(page.raised, 2);
});

const SHOP = `<!doctype html><title>Shop</title><dialog id="in"><input id="mail" data-box="300,100,400,30"></dialog><dialog id="code"></dialog>`;

test("the word to press is inside the dialog that a page has open: outside of it a press would go to the page", async () => {
  const page = open({ html: SHOP, times: { STEADY_MS: 0 } });
  const [signIn, code] = ["in", "code"].map((id) => page.document.getElementById(id));
  signIn.showModal();
  await page.tell({ do: "point", how: "write", target: { selector: "#mail" } });
  const { host } = page.roots[0];
  assert.equal(host.parentNode, page.document.documentElement, "the pointer alone takes no presses and stays beside the body");
  await page.tell({ do: "here", state: "waiting", says: SAYS });
  assert.equal(host.parentNode, signIn);
  assert.equal(host.matches(":popover-open"), true);

  // The page opens another one from there, and closes both.
  code.showModal();
  await sleep(0);
  assert.equal(host.parentNode, code, "only the last one is alive");
  code.close();
  await sleep(0);
  assert.equal(host.parentNode, signIn);
  page.press();
  await until(() => page.find(".line").hidden, "the end of the sentence");
  assert.deepEqual(page.sent.map((one) => one.ask), ["a1b2c"]);
  assert.equal(host.parentNode, page.document.documentElement, "the question is over, and the dialog has only its own again");
});

test("a dialog that goes away with the sentence inside does not take the question along", async () => {
  const page = open({ html: SHOP });
  const signIn = page.document.getElementById("in");
  await page.tell({ do: "here", state: "waiting", says: SAYS });
  const { host } = page.roots[0];
  signIn.showModal(); // it opens after the question
  await sleep(0);
  assert.equal(host.parentNode, signIn);
  signIn.remove();
  await sleep(0);
  assert.equal(host.parentNode, page.document.documentElement);
  assert.equal(host.matches(":popover-open"), true);
});

test("the word stays within reach through every step of a sign-in, whatever the page does with its dialog", async () => {
  const steps = [1, 2, 3].map((n) => `<p>Step ${n}</p><input>`);
  const kinds = {
    "written anew for each step": { step: (dialog, n) => { dialog.innerHTML = steps[n]; } },
    "emptied first, and filled a moment later": { step: async (dialog, n) => { dialog.innerHTML = ""; await sleep(0); dialog.innerHTML = steps[n]; } },
    // As pages do that a server renders: what it did not send is taken out, and nothing else.
    "patched in place": { step: (dialog, n) => { dialog.querySelector("p").textContent = `Step ${n + 1}`; for (const other of [...dialog.children].slice(2)) other.remove(); } },
    "another one for each step": { step: (dialog, n) => { const next = dialog.cloneNode(); next.innerHTML = steps[n]; dialog.replaceWith(next); next.showModal(); return next; } },
    "in a component": { trees: 1 },
    "in a component of a component, that is thrown out at the end": { trees: 2, end: (dialog) => dialog.getRootNode().host.remove() },
  };
  for (const [kind, { step, trees = 0, end = (dialog) => dialog.close() }] of Object.entries(kinds)) {
    const page = open({ html: "<p>The shop</p>", times: { STEADY_MS: 0 } });
    let tree = page.document.body;
    for (let n = 0; n < trees; n++) tree = tree.appendChild(page.document.createElement("x-window")).attachShadow({ mode: "open" });
    let dialog = tree.appendChild(page.document.createElement("dialog"));
    dialog.innerHTML = steps[0];
    dialog.showModal();
    await page.tell({ do: "here", state: "waiting", says: SAYS });
    const { host } = page.roots.at(-1);
    assert.equal(host.parentNode, dialog, kind);
    for (const n of step ? [1, 2] : []) {
      dialog = await step(dialog, n) || dialog;
      await sleep(0);
      assert.equal(host.parentNode, dialog, `${kind}: step ${n + 1}`);
    }
    end(dialog);
    await sleep(0);
    assert.equal(host.parentNode, page.document.documentElement, `${kind}: signed in`);
    assert.equal(host.matches(":popover-open"), true, kind);
    page.press();
    await until(() => page.sent.length, `${kind}: the answer`);
    assert.deepEqual(page.sent.map((one) => one.ask), ["a1b2c"], kind);
  }
});

test("a page that throws it out every time gets its way, and is not fought for ever", async () => {
  const page = open({ times: { PUT_BACK: 4 } });
  let thrown = 0;
  new page.window.MutationObserver((changes) => {
    for (const { addedNodes } of changes) for (const node of addedNodes) if (node.localName === "safari-mcp-pointer") { thrown++; node.remove(); }
  }).observe(page.document, { subtree: true, childList: true });
  await page.tell({ do: "here", state: "waiting", says: SAYS });
  await sleep(20);
  assert.equal(page.roots[0].host.isConnected, false);
  assert.equal(thrown, 5, "once when it came, and then as often as it was put back");
  await page.tell({ do: "here", state: "waiting", says: SAYS });
  await sleep(20);
  assert.equal(thrown, 10, "each order tries again");
});

test("a page does not hear of a press on the word, so it can neither close its window nor swallow the press", async () => {
  const page = open();
  const heard = [];
  for (const type of ["pointerdown", "mousedown", "pointerup", "mouseup", "click", "dblclick"]) {
    page.document.addEventListener(type, (event) => { heard.push(type); event.stopImmediatePropagation(); }, { capture: true });
  }
  const touch = (element) => {
    for (const type of ["pointerdown", "mousedown", "pointerup", "mouseup", "click", "dblclick"]) {
      element.dispatchEvent(new page.window.MouseEvent(type, { bubbles: true, composed: true }));
    }
  };
  await page.tell({ do: "here", state: "waiting", says: SAYS });
  touch(page.find("button"));
  assert.deepEqual(heard, []);
  touch(page.document.getElementById("buy"));
  assert.equal(heard.length, 6, "of its own things it hears as before");
});

test("nor of the key that presses the word, whose end comes when the word is gone, and of every other key as before", async () => {
  const page = open();
  const heard = [];
  for (const type of ["keydown", "keypress", "keyup"]) page.document.addEventListener(type, (event) => heard.push(`${type} ${event.key}`));
  const key = (element, type, name) => element.dispatchEvent(new page.window.KeyboardEvent(type, { key: name, bubbles: true, composed: true }));
  await page.tell({ do: "here", state: "waiting", says: SAYS });
  for (const name of ["Enter", " "]) {
    key(page.find("button"), "keydown", name);
    key(page.find("button"), "keypress", name);
    key(page.document.body, "keyup", name);
  }
  assert.deepEqual(heard, []);
  for (const name of ["Tab", "Escape"]) key(page.find("button"), "keydown", name); // the way out of the sentence, and out of a window of the page's
  for (const type of ["keydown", "keyup"]) key(page.document.getElementById("mail"), type, "Enter");
  assert.deepEqual(heard, ["keydown Tab", "keydown Escape", "keydown Enter", "keyup Enter"]);
});

test("a search field that a script wakes with a key that has no name hears it, while the pointer is drawn and after the word was pressed", async () => {
  const page = open();
  const heard = [];
  const mail = page.document.getElementById("mail");
  for (const type of ["keydown", "keyup"]) mail.addEventListener(type, () => heard.push(type));
  const { Event, KeyboardEvent } = page.window;
  const wake = () => {
    heard.length = 0;
    for (const event of [new KeyboardEvent("keydown", { bubbles: true }), new KeyboardEvent("keyup", { bubbles: true }), new Event("keyup", { bubbles: true })]) mail.dispatchEvent(event);
    return heard;
  };
  await page.tell({ do: "point", how: "write", target: { selector: "#mail" } });
  assert.deepEqual(wake(), ["keydown", "keyup", "keyup"]);
  await page.tell({ do: "here", state: "waiting", says: SAYS });
  for (const type of ["keydown", "keyup"]) page.find("button").dispatchEvent(new KeyboardEvent(type, { key: "Enter", bubbles: true, composed: true }));
  assert.deepEqual(wake(), ["keydown", "keyup", "keyup"]);
});

test("put into the same page twice, there is still one pointer", async () => {
  const page = open();
  const first = page.window.__mcpPresence;
  page.window.eval(PRESENCE);
  assert.equal(page.window.__mcpPresence, first);
});
