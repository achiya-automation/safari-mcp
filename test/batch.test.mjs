#!/usr/bin/env node
/**
 * The parts of safari_run_script that need no server: when a page counts as ready, how often a wait looks, what a call
 * that stopped says, and who gets the three places for looks. A clock of its own makes the seconds pass at once.
 *
 * Run:  node --test test/batch.test.mjs
 */
import assert from "node:assert/strict";
import { AsyncLocalStorage } from "node:async_hooks";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { z } from "zod";
import { runBatch, runSteps } from "../src/batch.js";
import { describe } from "../src/describe.js";
import { createBatchHost } from "../src/host.js";
import { toolName } from "../src/registry.js";

const URL_ = "https://shop.test/basket";
const text = (what) => ({ content: [{ type: "text", text: what }] });

/** A host whose page is what `state(ms since the call began)` says, and whose tools only write down that they ran. */
function fakeHost({ state = () => ({ ready: "complete text" }), glance = () => ({}), handlers = {}, ...rest } = {}) {
  const log = [];
  let clock = 0;
  const tool = (name, shape = {}) => [`safari_${name}`, {
    description: `About ${name}. More.`, shape: { ...shape, receipt: z.string().optional() },
    handler: async (args) => { log.push({ name, args, at: clock }); return handlers[name] ? handlers[name](args) : text(`${name} did it`); },
  }];
  const host = {
    tools: new Map([tool("read_page"), tool("click", { selector: z.string().optional() }), tool("evaluate", { script: z.string() }), tool("screenshot"), tool("switch_tab", { index: z.coerce.number().optional() })]),
    here: { closes: false, run: (work) => work(), leave: async () => true },
    look: async () => ({ closes: true, run: (work) => work(), leave: async () => { log.push({ name: "close", at: clock }); return true; } }),
    current: () => "CURRENT", fresh: (receipt) => receipt, missed: (reply) => /^Element not found/.test(reply), noteTask: (task) => log.push({ name: "task", task }),
    now: () => clock, sleep: async (ms) => { clock += ms; },
    open: async () => ({ receipt: "NEW" }),
    state: async () => state(clock), glance: async (receipt, kind, wanted) => { log.push({ name: "glance", receipt, kind, wanted, at: clock }); return glance(clock); },
    address: async () => URL_,
    ...rest,
  };
  return { host, log, ran: (name) => log.filter((entry) => entry.name === name), clock: () => clock };
}
const reply = async (args, options) => {
  const fake = fakeHost(options);
  const answer = await runBatch(args, fake.host);
  return { ...fake, answer, text: answer.content.map((block) => block.text ?? `[${block.type}]`).join("\n") };
};

test("the steps begin when the page shows something, or when waiting longer would bring nothing", async () => {
  const until = (ms, before, then) => (clock) => ({ ready: clock < ms ? before : then });
  for (const [what, state, from, to, note] of [
    ["a page that is there", () => ({ ready: "complete text" }), 0, 0],
    ["a page on its way", until(1200, "loading", "complete text"), 1200, 1700],
    ["a page that draws itself later", until(900, "complete", "complete text"), 900, 1400],
    ["a page with no text at all", () => ({ ready: "complete" }), 2000, 2500],
    ["a page that never becomes complete", () => ({ ready: "interactive text" }), 3000, 3500],
    ["a page that cannot be asked, a PDF for one", () => ({ ready: "unknown" }), 1000, 1500],
    ["a page that does not come", () => ({ ready: "loading" }), 15_000, 15_000, "The page was still loading after 15 s."],
  ]) {
    const { ran, answer } = await reply({ url: URL_ }, { state });
    const [{ at }] = ran("read_page");
    assert.ok(at >= from && at <= to, `${what}: after ${at} ms`);
    assert.equal(answer.content[1]?.text, note, what);
  }
});

test("a wait looks now and then, not all the time, and says after its time what did not come", async () => {
  const { ran, text: said, clock } = await reply({ steps: [{ do: "wait", text: "Paid" }] });
  assert.ok(ran("glance").length <= 25, `${ran("glance").length} glances in 10 s`);
  assert.equal(clock(), 10_000);
  assert.equal(said, `Step 1 of 1 (wait): The text "Paid" did not appear in 10 s. The tab is on ${URL_}.`);
  const came = await reply({ steps: [{ do: "wait", js: "window.done", timeout: 5000 }] }, { glance: (at) => (at > 700 ? { hit: true, gave: "7 rows" } : { why: "it threw" }) });
  assert.deepEqual([came.text, came.ran("glance")[0].kind], ["7 rows", "js"]);
  const words = async (wait, options) => (await reply({ steps: [{ do: "wait", timeout: 100, ...wait }] }, options)).text;
  assert.match(await words({ selector: "#pay" }), /: No element matched #pay in 0\.1 s\. The tab is on /);
  assert.match(await words({ url: "/thanks" }), /: The address did not contain "\/thanks" in 0\.1 s\. /);
  assert.match(await words({ js: "x" }, { glance: () => ({ why: "x is not defined" }), address: async () => "" }), /: The script gave nothing true in 0\.1 s\. x is not defined\.$/);
});

test("a call that stops says which steps ran, which did not, and ends each sentence once", async () => {
  const fails = { click: () => text("Element not found: #a") };
  const steps = (...verbs) => verbs.map((verb) => ({ do: verb }));
  const said = async (list) => (await reply({ steps: list }, { handlers: fails })).text.split("\n\n")[0];
  assert.equal(await said(steps("click")), "Step 1 of 1 (click): Element not found: #a.");
  assert.equal(await said(steps("click", "read")), "Step 1 of 2 (click): Element not found: #a. Step 2 did not run.");
  assert.equal(await said(steps("read", "click")), "Step 2 of 2 (click): Element not found: #a. Step 1 ran.");
  assert.equal(await said(steps("read", "read", "click", "read", "read")), "Step 3 of 5 (click): Element not found: #a. Steps 1 and 2 ran; steps 4 and 5 did not.");
  assert.equal(await said(steps("click", "read", "read", "read")), "Step 1 of 4 (click): Element not found: #a. Steps 2 to 4 did not run.");
  const thrown = await reply({ url: URL_, steps: steps("read", "click") }, { handlers: { click: () => { throw new Error("The page is gone."); } } });
  assert.equal(thrown.text, "Step 2 of 2 (click): The page is gone. Step 1 ran. The tab was closed.\n\nWhat was read before that:\n\nread_page did it");
  assert.equal(thrown.answer.isError, true);
  const unopened = await reply({ url: URL_ }, { open: async () => { throw new Error("The Safari extension is not connected"); } });
  assert.equal(unopened.text, "The Safari extension is not connected. No step ran.");
});

test("a tab that could not be closed yet is named", async () => {
  const look = async () => ({ closes: true, run: (work) => work(), leave: async () => false });
  assert.equal((await reply({ url: URL_ }, { look })).answer.content[1].text, "The tab could not be closed yet; safari_close_tab closes it. receipt: NEW");
});

test("what a page or a script says is never taken for a failure", async () => {
  const quote = { read_page: () => text("Not found: this word is in the article"), evaluate: () => text("Element not found: says the page") };
  const { answer } = await reply({ steps: [{ do: "read" }, { do: "eval", js: "x" }] }, { handlers: quote, missed: (said) => /not found/i.test(said) });
  assert.equal(answer.isError, undefined);
  assert.equal(answer.content.length, 2);
});

test("a step whose tool did nothing ends the call, in whatever way the tool says it", async () => {
  const tool = (name) => [`safari_${name}`, { description: `About ${name}.`, shape: {}, handler: async () => says[name] }];
  const json = (value) => text(JSON.stringify(value));
  const says = {
    click: text("Paid"),
    click_and_read: text("Element not visible"),
    screenshot_element: text("Element has no visible area: #card"),
    react_select_set: json({ ok: false, error: "option not found" }),
    react_select_list_options: json({ ok: false, error: "element not found" }),
    get_indexed_db: json({ error: "Store not found: orders", stores: ["carts"] }),
    // The second text says where the tab is now, and the first is still the answer.
    verify_state: { content: [...json({ match: false, actual: "12" }).content, ...text("The tab is on https://shop.test/ now.").content] },
  };
  const tools = new Map(Object.keys(says).map(tool));
  for (const name of Object.keys(says).slice(1)) {
    const { text: said, answer } = await reply({ steps: [{ do: name }, { do: "click" }] }, { tools });
    assert.equal(answer.isError, true, name);
    assert.ok(said.startsWith(`Step 1 of 2 (${name}): `) && said.endsWith(" Step 2 did not run."), said);
  }
  Object.assign(says, { react_select_set: json({ ok: true, selected: "Blue" }), get_indexed_db: json([{ error: "of an order" }]), verify_state: json({ match: true }) });
  assert.equal((await reply({ steps: [{ do: "react_select_set" }, { do: "get_indexed_db" }, { do: "verify_state" }, { do: "click" }] }, { tools })).answer.isError, undefined);
});

test("every step but a switch gets the receipt of the tab it is to work in", async () => {
  const { log } = await reply({ receipt: "MINE", steps: [{ do: "click", selector: "#a" }, { do: "switch_tab", index: 2 }, { do: "read" }, { do: "click", receipt: "OTHER" }] });
  assert.deepEqual(log.map(({ name, args }) => [name, args]), [
    ["click", { selector: "#a", receipt: "MINE" }], ["switch_tab", { index: 2 }], ["read_page", { receipt: "CURRENT" }], ["click", { receipt: "OTHER" }],
  ]);
});

test("an action goes by its tool's name, with or without the prefix, and by the names of the first version", () => {
  for (const [verb, name] of Object.entries({
    read: "read_page", see: "snapshot", shot: "screenshot", eval: "evaluate", go: "navigate", readPage: "read_page", safari_read_page: "read_page",
    getElementInfo: "get_element", querySelectorAll: "query_all", waitForTime: "wait", clickAndOpenPopup: "click_and_open_popup",
    getPageSource: "get_source", getLocalStorage: "local_storage", getSessionStorage: "session_storage", getCookies: "get_cookies",
    getAccessibilityTree: "accessibility_snapshot", getPerformanceMetrics: "performance_metrics",
    replaceEditorContent: "replace_editor", mockNetworkRoute: "mock_route",
  })) assert.equal(toolName(verb), `safari_${name}`, verb);
});

test("every action of the first version goes by its tool, so a list of tools holds for it too", () => {
  const between = (file, from, to) => readFileSync(new URL(`../${file}`, import.meta.url), "utf8").split(from)[1].split(to)[0];
  const withoutExtension = between("safari.js", "      const actions = {\n", "\n      };").replace(/\/\/.*|: \(a\) => .*/g, ",").match(/\w+/g);
  const throughIt = [...between("index.js", "async function _runExtensionBatchAction(", "\n}\n").matchAll(/case "(\w+)":/g)].map(([, name]) => name);
  assert.ok(withoutExtension.length > 50 && throughIt.length > 25, `${withoutExtension.length} and ${throughIt.length}`);
  const server = readFileSync(new URL("../index.js", import.meta.url), "utf8");
  const tools = new Set([...server.matchAll(/(?:server\.tool|finish)\(\s*"(safari_\w+)"/g)].map(([, name]) => name));
  const others = new Set([...withoutExtension, ...throughIt].filter((action) => !tools.has(toolName(action))));
  assert.deepEqual([...others], ["getReceipt"], "it only renews a receipt");
});

test("what the call is for is passed on, whichever tab it works in", async () => {
  const opened = [];
  await reply({ url: URL_, task: "Compare prices" }, { open: async (url, task) => { opened.push([url, task]); return { receipt: "NEW" }; } });
  assert.deepEqual(opened, [[URL_, "Compare prices"]]);
  assert.deepEqual((await reply({ steps: [{ do: "read" }], task: "Compare prices" })).ran("task").map(({ task }) => task), ["Compare prices"]);
});

test("help shows what an action takes, and lists only names when a word is about many", () => {
  const many = Array.from({ length: 13 }, (_, at) => [`safari_get_${at}`, { description: "Reads. More.", shape: {} }]);
  const actions = new Map([...many, ["safari_fill", { description: "Fill, e.g. a form. More.", shape: { value: z.string().describe("The text"), selector: z.string().optional().describe("CSS") } }]]);
  assert.equal(describe(actions, "fill"), "fill: Fill, e.g. a form. More.\n  value (needed): The text\n  selector: CSS");
  assert.equal(describe(actions, "get_3"), "get_3: Reads. More.\n  It takes nothing.");
  assert.equal(describe(actions, "FORM"), "fill: Fill, e.g. a form.");
  assert.equal(describe(actions, "reads").split(" ").length, 13);
});

// The command line (endpoint.js) says in its own words what came of a call, so it needs the facts and not the reply.
test("what came of a call is told apart from the words of its reply", async () => {
  const outcome = async (args, options) => {
    const fake = fakeHost({ page: async (receipt) => ({ address: URL_, title: `Basket of ${receipt}` }), ...options });
    return { ...await runSteps(args, fake.host), log: fake.log };
  };
  const stopped = async (click, args = {}) => (await outcome({ steps: [{ do: "read" }, { do: "click" }, { do: "read" }], ...args }, { handlers: { click } })).failure;

  const { error, ...miss } = await stopped(() => text("Element not found: #a"));
  assert.deepEqual(miss, { at: "Step 2 of 3 (click): ", why: "Element not found: #a.", rest: "Step 1 ran; step 3 did not.", code: "MISS", ran: "no" });
  assert.ok(error instanceof Error);
  const closed = Object.assign(new Error("This receipt's tab is closed."), { code: "TAB", ran: "no", closed: true });
  const thrown = await stopped(() => { throw closed; });
  assert.deepEqual([thrown.code, thrown.ran, thrown.error], ["TAB", "no", closed]);
  assert.deepEqual((({ code, ran, why }) => [code, ran, why])(await stopped(() => ({ ...text("Not now"), isError: true }))), [undefined, undefined, "Not now."]);
  assert.deepEqual((({ code, ran }) => [code, ran])((await outcome({ steps: [{ do: "wait", text: "Paid", timeout: 100 }] })).failure), ["TIMEOUT", "no"]);
  const overtaken = await stopped(() => new Promise(() => {}), { timeout: 1000 });
  assert.deepEqual([overtaken.code, overtaken.ran], ["TIMEOUT", "maybe"], "nobody knows how that step ended");
  await assert.rejects(outcome({ steps: [{ do: "fly" }] }), { code: "USAGE", ran: "no" });
  await assert.rejects(outcome({ url: URL_, timeout: 1000, steps: [] }, { look: async () => null }), { code: "BUSY", ran: "no" });

  const words = async (tell) => (await outcome({ steps: [{ do: "click" }, { do: "read" }], return: tell })).said.map(({ block }) => block.text);
  assert.deepEqual([await words(), await words("all"), await words("bare")], [["read_page did it"], ["click: click did it", "read_page did it"], ["click did it", "read_page did it"]]);
  const moved = (answer) => () => ({ content: [answer, { type: "text", text: "The tab had moved." }] });
  const picture = { type: "image", data: "/9j/", mimeType: "image/jpeg" };
  const { said } = await outcome({ steps: [{ do: "click" }, { do: "shot" }], return: "bare" }, { handlers: { click: moved({ type: "text", text: "Clicked" }), screenshot: moved(picture) } });
  assert.deepEqual(said.map(({ block, from, aside }) => [from, aside, block.text ?? block.type]), [
    ["safari_click", false, "Clicked"], ["safari_click", true, "The tab had moved."], ["safari_screenshot", false, "image"], ["safari_screenshot", true, "The tab had moved."],
  ], "a script gets the answer alone, and what the server says about it apart from it");
});

test("the address and the title of the page are asked for only by a caller who shows them, and only of a tab that is there", async () => {
  const pages = async (args, options) => {
    const asked = [];
    const fake = fakeHost({ page: async (receipt) => { asked.push(receipt); return { address: URL_, title: "Basket", moved: "The tab had moved." }; }, ...options });
    fake.host.tools.set("safari_close_tab", { description: "Close. More.", shape: {}, handler: async () => text("Closed.") });
    return { asked, ...await runSteps(args, fake.host) };
  };
  const plain = await pages({ steps: [{ do: "click" }] });
  assert.deepEqual([plain.asked, plain.page], [[], null]);
  const shown = await pages({ steps: [{ do: "click" }], page: true });
  assert.deepEqual([shown.asked, shown.page.title, shown.notes], [["CURRENT"], "Basket", ["The tab had moved."]]);
  const kept = await pages({ url: URL_, steps: [], keepOpen: true, page: true });
  assert.deepEqual([kept.asked, kept.opened, kept.done], [["NEW"], { receipt: "NEW", stays: true, closed: true }, 0]);
  for (const [what, args, options] of [
    ["the call closed the tab", { steps: [{ do: "close_tab" }] }],
    ["no page came", { url: URL_, steps: [] }, { open: async () => { throw new Error("not connected"); } }],
    ["a step is still running in it", { steps: [{ do: "click" }], timeout: 1000 }, { handlers: { click: () => new Promise(() => {}) } }],
  ]) {
    const { asked, page } = await pages({ ...args, page: true }, options);
    assert.deepEqual([asked, page], [[], null], what);
  }
});

test("three looks at a time: the next one gets the place of the first that has closed its tab", async () => {
  const context = new AsyncLocalStorage();
  const ended = [];
  let slow = null; // what the closing of a tab waits for
  const host = createBatchHost({ context, endSession: async (id) => { await slow; ended.push(id); return true; } })(new Map(), {});
  const time = new AbortController();
  const places = await Promise.all([1, 2, 3].map(() => host.look(time.signal)));
  const ids = await Promise.all(places.map((place) => place.run(async () => context.getStore().sessionId)));
  assert.deepEqual(ids, ["batch:1", "batch:2", "batch:3"]);

  let fourth = null;
  const waiting = host.look(time.signal).then((place) => { fourth = place; });
  let closed;
  slow = new Promise((resolve) => { closed = resolve; });
  const leaving = places[1].leave();
  await new Promise(setImmediate);
  assert.equal(fourth, null, "its tab is still closing");
  closed();
  assert.equal(await leaving, true);
  await waiting;
  assert.equal(await fourth.run(async () => context.getStore().sessionId), "batch:2");

  const late = host.look(time.signal);
  time.abort();
  assert.equal(await late, null, "a call whose time is over leaves the line");
  assert.equal(await host.look(time.signal), null);
  await places[0].leave();
  assert.ok(await host.look(new AbortController().signal), "and does not take the place that comes free");
  assert.deepEqual(ended, ["batch:2", "batch:1"]);
});

test("a step that the end of the call overtook may still open a tab, and that one closes too", async () => {
  const context = new AsyncLocalStorage();
  const tabs = new Set(["batch:1 first"]);
  const endSession = async (id) => { for (const tab of [...tabs]) if (tab.startsWith(id)) tabs.delete(tab); return true; };
  const host = createBatchHost({ context, endSession })(new Map(), {});
  const place = await host.look(new AbortController().signal);
  let open;
  const running = new Promise((resolve) => { open = resolve; });
  const closing = place.leave(running);
  await new Promise(setImmediate);
  assert.equal(tabs.size, 0);
  tabs.add("batch:1 second");
  open();
  assert.equal(await closing, true);
  assert.equal(tabs.size, 0);
});
