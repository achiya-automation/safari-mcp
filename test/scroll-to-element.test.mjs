/**
 * safari_scroll_to_element {text} goes down until the words can be seen, for as long as the call says.
 *
 * Before: the whole search was one script in the page. Safari's answer to it was awaited for six seconds, so a longer one
 * ended with "injection stalled", was begun a second time beside itself and scrolled on after the answer. It took what to
 * scroll by a word in its class ("scroll-top", a link, was enough to scroll nothing), knew no other place than the first
 * such one, and called a text found that stood in a <script>, in a closed menu or as a piece of a longer number. Words
 * that the page is made of in two pieces ("Order " and "150") were never found.
 */
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";
import { startSafari } from "./fake-extension.mjs";
import { wholeSafari } from "./whole-safari.mjs";
import * as module from "../src/scroll-to-text.js";

const background = readFileSync(new URL("../extension/background.js", import.meta.url), "utf8");
const functionOf = (name) => background.slice(background.search(new RegExp(`^(async )?function ${name}\\(`, "m"))).split("\n}\n")[0] + "\n}";
const start = background.indexOf('    case "scroll_to_element": {');
const command = background.slice(start, background.indexOf("    // --- ", start));

/**
 * A page with a layout: blocks lie under each other, 20 pixels a line or as high as their style says, in a window of 1000 by
 * 600, and what has an `overflow-y` scrolls. `on(window)` is the page's own script.
 */
function paper(html, on = () => {}) {
  const { window } = new JSDOM(`<!doctype html><body>${html}</body>`, { url: "https://example.com/", runScripts: "outside-only" });
  const { document, Element, Range } = window;
  const root = document.documentElement;
  // Every style here is written on its element, so it is read once.
  const styles = new WeakMap();
  const css = (el) => {
    if (!styles.has(el)) styles.set(el, { fixed: el.style?.position === "fixed", none: el.style?.display === "none" || /^(script|style|template|noscript|head|option)$/.test(el.localName), room: Boolean(el.style?.overflowY), height: el.style?.height ? parseFloat(el.style.height) : null });
    return styles.get(el);
  };
  const isDrawn = (el) => !css(el).none && (!el.parentElement || isDrawn(el.parentElement));
  const long = (el) => {
    if (!el.childElementCount) return 20 * (el.localName === "pre" ? el.textContent.split("\n").length : Number(Boolean(el.textContent.trim())));
    let sum = 0;
    for (let child = el.firstElementChild; child; child = child.nextElementSibling) sum += high(child);
    return sum;
  };
  const high = (el) => (css(el).none || css(el).fixed ? 0 : css(el).height ?? long(el));
  const at = new WeakMap();
  const isRoom = (el) => el === root || css(el).room;
  const topOf = (el) => {
    if (el === root) return 0;
    const up = el.parentElement;
    if (up === root) return -(at.get(root) || 0);
    if (css(el).fixed) return 100;
    let top = topOf(up) - (at.get(up) || 0);
    for (let other = el.previousElementSibling; other; other = other.previousElementSibling) top += high(other);
    return top;
  };
  const box = (top, height, width = 200) => ({ left: 0, right: width, top, bottom: top + height, width, height, y: top });
  Element.prototype.getBoundingClientRect = function () { return isDrawn(this) ? box(topOf(this), css(this).fixed ? css(this).height : high(this)) : box(0, 0, 0); };
  Range.prototype.getBoundingClientRect = function () {
    const el = this.startContainer.parentElement;
    if (!isDrawn(el)) return box(0, 0, 0);
    return box(topOf(el) + (el.localName === "pre" ? 20 * this.startContainer.data.slice(0, this.startOffset).split("\n").length - 20 : 0), 20);
  };
  const room = (el) => (el === root ? 600 : css(el).height ?? long(el));
  const holds = (el) => (el === root ? long(document.body) : long(el));
  const put = (el, top) => {
    const to = Math.max(0, Math.min(top, holds(el) - room(el)));
    if (to === (at.get(el) || 0)) return;
    at.set(el, to);
    // The page hears of it a moment later, not in the middle of the script that scrolled it.
    setImmediate(() => (el === root ? window : el).dispatchEvent(new window.Event("scroll")));
  };
  Object.defineProperties(Element.prototype, {
    clientHeight: { get() { return isDrawn(this) ? room(this) : 0; } },
    clientWidth: { get() { return isDrawn(this) ? Number(this.dataset?.wide || 1000) : 0; } },
    scrollHeight: { get() { return isDrawn(this) ? Math.max(room(this), holds(this)) : 0; } },
    scrollTop: { get() { return at.get(this) || 0; }, set(top) { put(this, top); } },
  });
  // As in Safari, only what is told to is moved at once, and what holds more than it shows moves.
  Element.prototype.scrollBy = function ({ top, behavior }) { if (behavior === "instant" && isRoom(this)) put(this, this.scrollTop + top); };
  Element.prototype.scrollTo = function ({ top, behavior }) { if (behavior === "instant" && isRoom(this)) put(this, top); };
  window.scrollBy = (how) => root.scrollBy(how);
  Element.prototype.scrollIntoView = function ({ behavior }) {
    if (behavior !== "instant" || !isDrawn(this)) return;
    for (let up = this.parentElement; up; up = up.parentElement) {
      const mine = this.getBoundingClientRect(), its = up === root ? { top: 0, height: 600 } : up.getBoundingClientRect();
      if (isRoom(up)) put(up, up.scrollTop + mine.top + mine.height / 2 - its.top - its.height / 2);
    }
  };
  document.elementFromPoint = () => document.querySelector("[data-over]") || document.body;
  Object.assign(window, { innerHeight: 600, innerWidth: 1000 });
  on(window, { room, holds });
  /** Whether the element with this id can be seen. */
  window.shows = (id) => {
    const el = document.getElementById(id), { top, bottom } = el.getBoundingClientRect();
    for (let up = el.parentElement; up !== root; up = up.parentElement) {
      const its = up.getBoundingClientRect();
      if (up !== document.body && isRoom(up) && (top < its.top || bottom > its.bottom)) return false;
    }
    return top >= 0 && bottom <= 600;
  };
  return window;
}

/** `rows` lines "Order 1", "Order 2" and so on in `list`, and as many more whenever `scroller` is near its end, `waits` later. */
const loads = ({ rows = 40, last = Infinity, list = "list", scroller = null, waits = 0, late = null } = {}) => (window, { room, holds }) => {
  const el = window.document.getElementById(scroller) ?? window.document.documentElement;
  let n = 0;
  const more = () => {
    for (let i = 0; i < rows && n < last; i++) window.document.getElementById(list).insertAdjacentHTML("beforeend", `<p id="row${++n}">Order ${n}</p>`);
    if (late && window.clock.now >= late) window.document.getElementById(list).insertAdjacentHTML("beforeend", '<p id="late">Late</p>');
  };
  window.clock = { now: 0, later: [] };
  more();
  let asked = false;
  (el === window.document.documentElement ? window : el).addEventListener("scroll", () => {
    if (asked || el.scrollTop + room(el) < holds(el) - 200) return;
    if (!waits) return more();
    asked = true;
    window.clock.later.push([window.clock.now + waits, () => { asked = false; more(); }]);
  });
};

/** The extension's own command, over a page. Its time is the test's. `fails(look)`: an error for that look, if any. */
async function extensionScrolls(payload, window, fails = () => null) {
  const clock = window.clock ??= { now: 0, later: [] };
  let looks = 0;
  const execInTab = async (func, args) => {
    const failure = fails(++looks);
    if (failure) {
      clock.now += failure.after;
      throw new Error(`execInTab failed: ${failure.message}`);
    }
    // Safari hands a page function its arguments as JSON does, and gives a page that does not answer three seconds.
    const answer = window.eval(`(${func})`)(...JSON.parse(JSON.stringify(args, (_, value) => (value === undefined ? null : value))));
    assert.notEqual(typeof answer?.then, "function", "the page answers at once");
    return answer;
  };
  const sleep = async (ms) => {
    clock.now += ms;
    await new Promise(setImmediate);
    for (const due of clock.later.filter(([when]) => when <= clock.now)) {
      clock.later.splice(clock.later.indexOf(due), 1);
      due[1]();
    }
  };
  const run = new Function("execInTab", "sleep", "Date", "payload", "tabId",
    `${functionOf("lookForText")}\n${functionOf("goToText")}\nreturn (async () => { switch ("scroll_to_element") {\n${command}\n} })();`);
  const said = await run(execInTab, sleep, { now: () => clock.now }, payload, 1);
  return { said, tookMs: clock.now, looks };
}
const scrolls = async (text, window, more = {}) => (await extensionScrolls({ text, ...more }, window)).said;
const FOUND = (words) => `Found and scrolled to: "${words}"`;

test("the extension searches as long as the call says, and says how long that was", async () => {
  const endless = (late) => paper('<div id="list"></div>', loads({ late }));
  const short = await extensionScrolls({ text: "Late", timeout: 2000 }, endless(5000));
  assert.match(short.said, /^Timeout: text not found within 2000ms\. The page was not at its end yet: call again/);
  assert.equal(short.tookMs, 2000);
  const long = await extensionScrolls({ text: "Late", timeout: 12000 }, endless(9000));
  assert.equal(long.said, FOUND("Late"));
  assert.ok(long.tookMs >= 9000 && long.looks > 25, "one look after the other");
  // A server that names no time gets ten seconds, and an answer that says so.
  const usual = await extensionScrolls({ text: "Late" }, endless());
  assert.match(usual.said, /^Timeout: text not found within 10000ms/);
  assert.equal(usual.tookMs, 10000);
});

test("a page that was slow to answer is asked again, and a tab that is lost is not", async () => {
  const silent = { after: 6000, message: "injection stalled in both MAIN and ISOLATED worlds (the page is not answering)" };
  const page = () => paper('<p>First</p><p id="late">Late</p>');
  assert.equal((await extensionScrolls({ text: "Late", timeout: 20000 }, page(), (look) => look < 3 && silent)).said, FOUND("Late"));
  await assert.rejects(extensionScrolls({ text: "Late" }, page(), () => silent), /the page is not answering/, "nothing is known of the text");
  let asked = 0;
  await assert.rejects(extensionScrolls({ text: "Late" }, page(), (look) => { asked = look; return { after: 5, message: "No tab with id 7" }; }), /No tab with id 7/);
  assert.equal(asked, 1);
});

test("words that nobody sees do not count", async () => {
  const unseen = ['<script type="application/json">{"name":"Dana Levi"}</script>', "<style>/* Dana Levi */</style>", "<template><p>Dana Levi</p></template>", "<noscript>Dana Levi</noscript>",
    '<nav style="display:none"><a>Dana Levi</a></nav>', '<div style="visibility:hidden"><p>Dana Levi</p></div>', '<div style="overflow-x:hidden;overflow-y:hidden;height:0"><p>Dana Levi</p></div>',
    "<select><option>Dana Levi</option></select>"];
  const window = paper(`${unseen.join("")}<div style="height:3000px"></div><p id="dana">Dana Levi</p>`);
  assert.equal(await scrolls("Dana Levi", window), FOUND("Dana Levi"));
  assert.ok(window.shows("dana"));
  for (const one of unseen) {
    const said = await scrolls("Dana Levi", paper(`${one}<div style="height:3000px"></div>`));
    assert.match(said, /^Text not found: Dana Levi \(scrolled to the end\)\./, one);
    // What the page never draws is no news. What it only hides can be opened.
    assert.equal(/on the page, but hidden/.test(said), /^<(nav|div|select)/.test(one), one);
  }
});

test("it scrolls what scrolls, whatever its class is called", async () => {
  for (const [html, how] of [
    ['<a class="scroll-top" href="#">Top</a><div id="list"></div>', {}],
    ['<main id="main" style="height:600px;overflow-y:auto"><div id="list"></div></main>', { scroller: "main" }],
    ['<div id="side" data-wide="200" style="height:300px;overflow-y:auto"><div style="height:900px"></div></div><div id="main" data-wide="700" style="height:300px;overflow-y:auto"><div id="list"></div></div>', { scroller: "main" }],
    ['<div style="height:9000px">Behind it</div><div data-over style="position:fixed;height:400px"><div id="box" style="height:400px;overflow-y:auto"><div id="list"></div></div></div>', { scroller: "box" }],
  ]) {
    const window = paper(html, loads(how));
    assert.equal(await scrolls("Order 150", window), FOUND("Order 150"), html);
    assert.ok(window.shows("row150"), html);
  }
});

test("a list that keeps only the rows in view is gone through without a gap", async () => {
  const seen = new Set();
  const window = paper('<div id="grid" style="height:400px;overflow-y:auto"><div id="space"></div></div>', ({ document }) => {
    const grid = document.getElementById("grid"), space = document.getElementById("space");
    const draw = () => {
      const first = Math.floor(grid.scrollTop / 20);
      space.innerHTML = `<div style="height:${first * 20}px"></div>${Array.from({ length: 21 }, (_, i) => `<p id="row${first + i + 1}">Row ${first + i + 1} of it</p>`).join("")}<div style="height:${(980 - first) * 20}px"></div>`;
      for (let i = 1; i < 21; i++) seen.add(first + i);
    };
    draw();
    grid.addEventListener("scroll", draw);
  });
  assert.equal(await scrolls("Row 300 of it", window), FOUND("Row 300 of it"));
  assert.ok(window.shows("row300"));
  for (let row = 1; row < 300; row++) assert.ok(seen.has(row), `row ${row} was drawn`);
});

test("words are found the way the page shows them", async () => {
  const further = '<div style="height:3000px"></div>';
  for (const [html, text, told = text] of [
    ["<p>Order <!-- --> 150<!-- --> is ready</p>", "Order 150 is ready"],
    ["<p>The <b>sec</b>ond <i>part</i></p>", "The second part"],
    ["<table><tr><td>Order</td><td>150</td></tr></table>", "Order 150", "Order150"],
    ["<p>A sentence that\n     the source&nbsp;breaks</p>", "that the source breaks", "A sentence that the source breaks"],
    ["<p>Un&shy;believ&shy;able \u200f150\u200f</p>", "Unbelievable 150"],
    ['<button style="text-transform:uppercase">Save it</button>', "SAVE IT", "Save it"],
    [`<p>${"word ".repeat(60)}here it stands ${"word ".repeat(60)}</p>`, "here it stands", "...word word word here it stands word word word word"],
  ]) {
    assert.equal(await scrolls(text, paper(`${further}${html}`)), FOUND(told), html);
  }
  // The first ones are other orders, or other words.
  const window = paper(`<p>Order 1504</p><p>Order 2150</p><p>order 150</p>${further}<p id="it">Order 150</p>`);
  assert.equal(await scrolls("Order 150", window), FOUND("Order 150"));
  assert.ok(window.shows("it"));
  // Far down in one long block.
  const log = paper(`<div id="box" style="height:300px;overflow-y:auto"><pre>${Array.from({ length: 900 }, (_, i) => `line ${i + 1} of it`).join("\n")}</pre></div>`);
  assert.match(await scrolls("line 640 of it", log), /^Found and scrolled to: "\.\.\.line 639 of it line 640 of it/);
  assert.equal(log.document.getElementById("box").scrollTop, 639 * 20 + 10 - 150);
});

test("a list at its end gets three seconds for more, and then the answer says what is known", async () => {
  const slow = paper('<div id="list"></div>', loads({ waits: 2500 }));
  assert.equal(await scrolls("Order 90", slow), FOUND("Order 90"));
  const { said, tookMs } = await extensionScrolls({ text: "Order 90", timeout: 30000 }, paper('<div id="list"></div>', loads({ last: 80 })));
  assert.equal(said, "Text not found: Order 90 (scrolled to the end).");
  assert.ok(tookMs >= 3000 && tookMs < 5000, `${tookMs} ms`);
  assert.equal((await extensionScrolls({ text: "Order 90", timeout: 500 }, paper("<p>Short</p>"))).tookMs, 500, "never longer than the call says");
  const middle = paper('<div id="list"></div>', loads({ last: 80 }));
  middle.document.documentElement.scrollTop = 500;
  assert.match(await scrolls("Order 90", middle), /\(scrolled to the end\)\. The search went down from where the page stood\./);
});

test("a place that no scrolling reaches leaves the page where it was", async () => {
  const window = paper('<nav style="position:fixed;height:20px"><a>Contact us</a></nav><div id="list"></div>', loads({ last: 200 }));
  const { getBoundingClientRect } = window.Range.prototype;
  window.Range.prototype.getBoundingClientRect = function () {
    const box = getBoundingClientRect.call(this);
    return this.startContainer.data === "Contact us" ? { ...box, left: -300, right: -100 } : box;
  };
  assert.match(await scrolls("Contact us", window), /^Text not found: Contact us \(scrolled to the end\)\. These words are on the page, but hidden/);
  assert.equal(window.document.documentElement.scrollTop, 200 * 20 - 600);
});

test("a selector is gone to at once, and a hidden element is said to be hidden", async () => {
  const window = paper('<div style="height:3000px"></div><p id="last">Last</p>');
  assert.equal((await extensionScrolls({ selector: "#last" }, window)).said, "Scrolled to: P");
  assert.ok(window.shows("last"));
  window.Element.prototype.checkVisibility = () => false;
  assert.match((await extensionScrolls({ selector: "#last" }, window)).said, /^Not found in sight: #last is on the page, but hidden/);
});

test("the extension's two functions are those of scroll-to-text.js", () => {
  for (const name of ["lookForText", "goToText"]) assert.equal(functionOf(name), String(module[name]), name);
  // Without the extension the page's one goes out as one line.
  assert.doesNotMatch(String(module.lookForText), /\/\/[^\n]*\n/);
});

test("without the extension the search is the same", async () => {
  const { withPageRoute, scrollToElement } = wholeSafari({ replaced: "", give: "withPageRoute, scrollToElement" });
  const on = (window) => (args) => withPageRoute({ run: async (code) => window.eval(code), locate: async () => ({}) }, () => scrollToElement(args));
  const window = paper('<script>"Order 90"</script><div id="list"></div>', loads());
  assert.equal(await on(window)({ text: "Order 90" }), FOUND("Order 90"));
  assert.ok(window.shows("row90"));
  const began = Date.now();
  assert.match(await on(paper('<div id="list"></div>', loads()))({ text: "it's \\ not \"here\"", timeout: 700 }), /^Timeout: text not found within 700ms/);
  assert.ok(Date.now() - began >= 700);
  await assert.rejects(on({ eval: () => "" })({ text: "Late", timeout: 100 }), /The page gave no answer, so nothing is known of the text/);
  assert.equal(await on(paper('<div style="height:3000px"></div><p id="last">Last</p>'))({ selector: "#last" }), "Scrolled to: P at y=580");
});

let s;
before(async () => { s = await startSafari({ sites: { "https://shop.test/list": { title: "List" } } }); });
after(() => s?.close());

test("the tool and the step of safari_run_script pass the time on to the extension", async () => {
  s.safari._scroll_to_element = () => 'Found and scrolled to: "x"';
  const { receipt } = JSON.parse((await s.call("safari_new_tab", { url: "https://shop.test/list" })).text);
  await s.call("safari_scroll_to_element", { receipt, text: "x", timeout: 1234 });
  await s.call("safari_scroll_to_element", { receipt, text: "x" });
  await s.call("safari_run_script", { receipt, steps: [
    { action: "scrollToElement", args: { text: "x", timeout: 1234 } }, { action: "scrollToElement", args: { text: "x" } }] });
  await s.call("safari_run_script", { receipt, steps: [{ do: "scroll_to_element", text: "x", timeout: 1234 }, { do: "scroll_to_element", text: "x" }] });
  assert.deepEqual(s.safari.sent("scroll_to_element").map(({ payload }) => payload.timeout), [1234, 10000, 1234, 10000, 1234, 10000]);
});

test("a search longer than one command may take goes on in the next one", async () => {
  const { receipt } = JSON.parse((await s.call("safari_new_tab", { url: "https://shop.test/list" })).text);
  const sent = () => s.safari.sent("scroll_to_element").filter(({ payload }) => payload.text === "far").map(({ payload }) => [payload.timeout, Boolean(payload.further)]);
  s.safari._scroll_to_element = (_tab, { timeout }) => `Timeout: text not found within ${timeout}ms. The page was not at its end yet: call again to go on from here.`;
  const { text } = await s.call("safari_scroll_to_element", { receipt, text: "far", timeout: 25000 });
  assert.match(text, /^Timeout: text not found within 25000ms\. /);
  assert.deepEqual(sent(), [[10000, false], [10000, true], [5000, true]]);
  s.safari._scroll_to_element = (_tab, { further, timeout }) => (further ? "Text not found: far (scrolled to the end)." : `Timeout: text not found within ${timeout}ms.`);
  assert.equal((await s.call("safari_scroll_to_element", { receipt, text: "far", timeout: 60000 })).text, "Text not found: far (scrolled to the end).");
  assert.equal(sent().length, 5);
});

test("a call that names nothing to scroll to is told so", async () => {
  const { receipt } = JSON.parse((await s.call("safari_new_tab", { url: "https://shop.test/list" })).text);
  const before = s.safari.sent("scroll_to_element").length;
  for (const args of [{}, { text: "  " }]) {
    const { text, isError } = await s.call("safari_scroll_to_element", { receipt, ...args });
    assert.ok(isError);
    assert.match(text, /Nothing was scrolled: say what to scroll to, with `selector` or `text`/);
  }
  assert.equal(s.safari.sent("scroll_to_element").length, before);
});
