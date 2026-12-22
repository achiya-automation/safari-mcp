// Single commands of the extension, run in the whole background: showing a tab to the person,
// scripts beside the page, waiting, and opening an address.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { sleep, startLab, until } from "./extension-lab.mjs";

const index = readFileSync(new URL("../index.js", import.meta.url), "utf8");
const cut = index.slice(index.indexOf("function _pageRefusedScripts("));
/** How the server knows that a page let no script in. */
const pageRefusedScripts = new Function(`${cut.slice(0, cut.indexOf("\n}\n") + 2)}\nreturn _pageRefusedScripts;`)();

const tabOf = (safari, url) => [...safari.tabs.values()].find((tab) => tab.url === url);
const pageOf = (safari, url) => safari.pages.get(tabOf(safari, url).id);

async function lab(t, options) {
  const made = await startLab(options);
  t.after(() => made.stop());
  await made.connected();
  return made;
}

// ---------- show_tab ----------

test("show_tab brings the tab, its window and Safari to the front, and nothing else ever does", async (t) => {
  const { bridge, safari, mine } = await lab(t);
  const tab = await bridge.open("A", "https://a.example/");
  await tab.send("read_page");
  await tab.send("screenshot");
  assert.deepEqual(safari.seen.focused, [], "a command of the agent took the focus");
  const { result, error } = await tab.send("show_tab");
  assert.equal(error, null);
  assert.deepEqual(result, { shown: true });
  const shown = tabOf(safari, "https://a.example/");
  assert.equal(shown.active, true);
  assert.deepEqual(safari.seen.focused, [shown.windowId]);
  assert.notEqual(shown.id, mine.id);
});

test("a tab is shown at once, also while a long command runs in it", async (t) => {
  const { bridge, safari } = await lab(t);
  const tab = await bridge.open("A", "https://a.example/");
  const page = pageOf(safari, "https://a.example/");
  page.slowMs = 2500;
  let longIsDone = false;
  const long = tab.send("evaluate", { script: "1 + 1" }).finally(() => { longIsDone = true; });
  await until(() => safari.seen.injected.length, "the long command");
  const { result, ms } = await tab.send("show_tab");
  assert.deepEqual(result, { shown: true });
  assert.equal(longIsDone, false, `it waited ${ms}ms for the command in the tab`);
  assert.equal((await long).result, "2");
});

test("a picture that is being taken does not take the shown tab away again", async (t) => {
  const { bridge, safari } = await lab(t, { safari: { captureMs: 300 } });
  const [a, b] = [await bridge.open("A", "https://a.example/"), await bridge.open("B", "https://b.example/")];
  const picture = a.send("screenshot", {}, "camera");
  await until(() => safari.seen.captures, "the picture");
  await b.send("show_tab");
  await picture;
  await sleep(50);
  assert.equal(tabOf(safari, "https://b.example/").active, true);
});

test("a tab that a sign-in page took over can be shown, and showing it gives no right to it", async (t) => {
  const { bridge, safari, extension } = await lab(t);
  const tab = await bridge.open("A", "https://a.example/");
  const { id } = tabOf(safari, "https://a.example/");
  await safari.browser.tabs.update(id, { url: "https://login.example/" });
  const answer = await bridge.send("show_tab", { sessionId: "the person", receipt: tab.receipt }, tab.receipt);
  assert.deepEqual([answer.result, answer.error], [{ shown: true }, null]);
  assert.equal(extension.peek(`_isTabOwnedBySession("the person", ${id})`), false);
});

test("a window in the Dock comes back out", async (t) => {
  const { bridge, safari } = await lab(t);
  const tab = await bridge.open("A", "https://a.example/");
  const { windowId } = tabOf(safari, "https://a.example/");
  safari.windows.get(windowId).state = "minimized";
  await tab.send("show_tab");
  assert.equal(safari.windows.get(windowId).state, "normal");
});

test("the server learns that this extension can show a tab", async (t) => {
  const { bridge } = await lab(t);
  assert.ok(bridge.state.connects[0].can.split(",").includes("show"));
});

// ---------- evaluate ----------

test("beside the page a script sees the document and none of the page's variables", async (t) => {
  const { bridge, safari } = await lab(t);
  const tab = await bridge.open("A", "https://a.example/");
  const page = pageOf(safari, "https://a.example/");
  page.world.basket = 3;
  const script = "document.title + ', ' + typeof basket";
  assert.equal((await tab.send("evaluate", { script })).result, "title of https://a.example/, number");
  assert.equal((await tab.send("evaluate", { script, world: "isolated" })).result, "title of https://a.example/, undefined");
});

test("beside the page a script runs also where the page lets none in", async (t) => {
  const { bridge } = await lab(t);
  const strict = await bridge.open("A", "https://a.example/?refuses=page");
  assert.ok(pageRefusedScripts((await strict.send("evaluate", { script: "1 + 1" })).result));
  assert.equal((await strict.send("evaluate", { script: "1 + 1", world: "isolated" })).result, "2");
  assert.equal((await strict.send("evaluate", { script: "nothingLikeThat()", world: "isolated" })).result, "Error: nothingLikeThat is not defined");
});

test("a page that lets no script in anywhere is told apart from a script that gave nothing", async (t) => {
  const { bridge } = await lab(t);
  const closed = await bridge.open("A", "https://a.example/?refuses=all");
  for (const extra of [{}, { world: "isolated" }, { frame: 0 }]) {
    const { result } = await closed.send("evaluate", { script: "1 + 1", ...extra });
    assert.ok(pageRefusedScripts(result), `the server would take this for a result: ${result}`);
    assert.doesNotMatch(result, /AppleScript/, "a promise the extension cannot keep");
  }
  // The servers before 2.26 knew it by these words only.
  assert.ok((await closed.send("evaluate", { script: "1 + 1" })).result.startsWith("Error: CSP blocked all strategies"));
});

test("a script that only reads is started once more when the page never answers, any other is not", async (t) => {
  const { bridge, safari } = await lab(t, { tune: { _READ_AGAIN_MS: 300, EVAL_BUDGET_MS: 3600 } });
  const tab = await bridge.open("A", "https://a.example/");
  const page = pageOf(safari, "https://a.example/");
  page.losesAnswers = true;
  const script = "document.reads = (document.reads || 0) + 1";
  const read = await tab.send("evaluate", { script, readOnly: true });
  assert.deepEqual([read.result, read.error], ["2", null]);
  assert.ok(read.ms < 3000, `the answer took ${read.ms}ms`);
  const other = await tab.send("evaluate", { script });
  assert.match(other.error, /may have run|started at most once/);
  assert.equal(page.world.document.reads, 3, "a script that may change something ran twice");
});

// ---------- wait_for ----------

test("wait_for looks once and answers when there is no time to wait", async (t) => {
  const { bridge } = await lab(t);
  const tab = await bridge.open("A", "https://a.example/");
  const times = [];
  for (let i = 0; i < 3; i += 1) {
    const { result, ms } = await tab.send("wait_for", { text: "not there", timeout: 1 });
    assert.match(result, /^TIMEOUT after 1ms/);
    times.push(ms);
  }
  assert.ok(Math.min(...times) < 150, `it took ${times}ms`); // the fastest: the computer that runs this may be busy
  assert.equal((await tab.send("wait_for", { text: "text of", timeout: 1 })).result, "Found text: text of");
});

test("wait_for looks once more when its time is up", async (t) => {
  const { bridge, safari } = await lab(t);
  const tab = await bridge.open("A", "https://a.example/");
  let looks = 0;
  Object.defineProperty(pageOf(safari, "https://a.example/").world.document.body, "innerText", { get: () => (looks++ ? "Ready" : "") });
  assert.equal((await tab.send("wait_for", { text: "Ready", timeout: 100 })).result, "Found text: Ready");
  assert.equal(looks, 2);
});

// ---------- navigate ----------

const quick = { tune: { _DRAWS_ITSELF_MS: 600 } };

test("a page with little to say is not loaded a second time", async (t) => {
  const { bridge, safari } = await lab(t, { tune: { _DRAWS_ITSELF_MS: 3000 } });
  const tab = await bridge.open("A", "https://a.example/");
  for (const url of ["https://a.example/?says=OK", "https://a.example/?says=&picture=1", "https://a.example/?spins=1&says=Your+orders+" + "x".repeat(60)]) {
    const { result, ms } = await tab.send("navigate", { url });
    assert.equal(result.url, url);
    assert.ok(ms < 3000, `${url} took ${ms}ms`);
  }
  assert.deepEqual(safari.seen.reloads, []);
});

test("a page that draws itself after loading is waited for, not loaded again", async (t) => {
  const { bridge, safari } = await lab(t, quick);
  const tab = await bridge.open("A", "https://a.example/");
  await tab.send("navigate", { url: "https://a.example/?draws=250" });
  assert.match((await tab.send("read_page")).result, /text of/);
  await tab.send("navigate", { url: "https://a.example/?spins=1&says=Loading" });
  assert.deepEqual(safari.seen.reloads, []);
});

// The last picture of these pages comes after a minute.
const soon = { tune: { _USABLE_AFTER_MS: 300 } };

test("a page whose last picture never comes holds nobody up once it can be used, and the answer says so", async (t) => {
  const { bridge, safari } = await lab(t, soon);
  const tab = await bridge.open("A", "https://a.example/");
  const url = "https://a.example/?ready=400&load=60000";
  const { result, ms } = await tab.send("navigate", { url, timeout: 20000 });
  assert.equal(result.url, url);
  assert.match(result.note, /can be read and used, but part of it, such as a picture or an advert, has not finished loading/);
  assert.ok(ms >= 700 && ms < 10000, `it took ${ms}ms`);

  const read = JSON.parse((await tab.send("navigate_and_read", { url: url + "&again", timeout: 20000 })).result);
  assert.match(read.text, /text of/);
  assert.match(read.note, /has not finished loading/);

  const again = await tab.send("reload", {});
  assert.match(again.result.note, /has not finished loading/);
  assert.ok(again.ms < 10000, `it took ${again.ms}ms`);
  assert.equal(safari.seen.reloads.length, 1, "it was loaded again only when that was asked for");
});

test("what the tab showed before the new site answers does not count as the page", async (t) => {
  const { bridge } = await lab(t, soon);
  const tab = await bridge.open("A", "https://a.example/");
  await sleep(400); // the page it leaves has been complete for long enough
  const url = "https://a.example/?answers=1500&load=60000";
  const { result, ms } = await tab.send("navigate", { url, timeout: 20000 });
  assert.equal(result.url, url);
  assert.ok(ms >= 1800, `it took ${ms}ms`);
});

test("a page that shows nothing yet is waited for, and one that has loaded in time says nothing about it", async (t) => {
  const { bridge, safari } = await lab(t, soon);
  const tab = await bridge.open("A", "https://a.example/");
  for (const kind of ["draws=1500&load=1500", "spins=1&says=Loading&load=1500"]) {
    const { result, ms } = await tab.send("navigate", { url: "https://a.example/?" + kind, timeout: 20000 });
    assert.ok(ms >= 1500, `${kind} took ${ms}ms`);
    assert.equal(result.note, undefined, kind);
  }
  const before = safari.seen.injected.length;
  const { result } = await tab.send("navigate", { url: "https://a.example/?load=60" });
  assert.deepEqual(Object.keys(result), ["title", "url"]);
  assert.ok(safari.seen.injected.length - before <= 3, "a page that loads in time is looked at no more often than before");
});

test("a page that stays empty is loaded once more, unless its address carries a sign-in's answer", async (t) => {
  const { bridge, safari } = await lab(t, quick);
  const tab = await bridge.open("A", "https://a.example/");
  await tab.send("navigate", { url: "https://a.example/?says=&code=123" });
  assert.deepEqual(safari.seen.reloads, []);
  await tab.send("navigate", { url: "https://a.example/?says=" });
  assert.equal(safari.seen.reloads.length, 1);
});
