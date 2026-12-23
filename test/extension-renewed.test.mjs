// The extension is started anew while agents have pages open: after an update of the app, or because the person switched it
// off and on. Safari then gives every tab and every window another number. The pages stay, and each agent keeps its own,
// proven by the name that Safari has for a page (documentId). What cannot be proven stays open and is not touched.
import { test } from "node:test";
import assert from "node:assert/strict";
import { sleep, startLab, until } from "./extension-lab.mjs";

const RECEIPTS = "mcpOwnedTabReceiptsV4";
const SAFARI = "4242:Mon Oct 12 07:51:21 2026"; // the Safari that runs, as the server names it with every answer

async function lab(t, options) {
  const made = await startLab(options);
  t.after(() => made.stop());
  const { safari, bridge } = made;
  bridge.state.replyHeaders = { "X-Safari-MCP-Browser-Epoch": SAFARI };
  await made.connected();
  /** What the script in a new page does by itself: it asks whether the tab is an agent's. */
  const loads = (id) => safari.deliver({ action: "mcpTabOwnedV1" }, { tab: { id, url: safari.tabs.get(id).url }, frameId: 0, documentId: safari.pages.get(id).documentId });
  const stored = () => safari.kept.local[RECEIPTS].records;
  return {
    ...made, loads, stored,
    tabAt: (url) => [...safari.tabs.values()].filter((tab) => tab.url === url),
    /** Opens a tab for a session, and lets its page ask. */
    async open(sessionId, url) {
      const before = new Set(safari.tabs.keys());
      const on = await bridge.open(sessionId, url);
      const id = [...safari.tabs.keys()].find((one) => !before.has(one));
      await loads(id);
      await until(() => stored().every((record) => record.documentId), "the name of the page beside its receipt");
      return on;
    },
    async renew() { safari.renew(); await made.connected(); },
  };
}
const page = (reply) => JSON.parse(reply.result ?? "{}").url;

test("every agent keeps its pages, and the person the same page", async (t) => {
  const { safari, bridge, open, renew, tabAt, stored } = await lab(t);
  const a = await open("A", "https://shop.example/cart"), b = await open("B", "https://shop.example/cart");
  const [tabA, tabB] = tabAt("https://shop.example/cart");
  const persons = safari.openTab({ url: "https://shop.example/cart" });
  await renew();
  assert.equal(page(await a.send("read_page")), "https://shop.example/cart");
  await a.send("click", { selector: "#buy" });
  assert.deepEqual([tabA, tabB, persons].map((tab) => safari.pages.get(tab.id).clicks), [1, 0, 0], "each receipt still means its own page");
  await until(() => stored().every((record) => safari.tabs.has(record.tabId)), "the new numbers in the storage");
  assert.equal(JSON.stringify(stored()).includes("/cart"), false, "no address is written down");
  // The next script of the background finds the tab by its number again and asks no page.
  safari.unload();
  await bridge.send("list_tabs", { sessionId: "A" });
  assert.equal((await b.send("close_tab")).result, "Tab closed");
  assert.equal((await a.send("close_tab")).result, "Tab closed");
  assert.deepEqual(tabAt("https://shop.example/cart"), [persons]);
});

test("the agent's own list names its tab again", async (t) => {
  const { bridge, open, renew } = await lab(t);
  const a = await open("A", "https://shop.example/cart");
  await renew();
  const { result } = await bridge.send("list_tabs", { sessionId: "A" });
  assert.deepEqual(result.filter((tab) => tab.receipt).map((tab) => tab.receipt), [a.receipt]);
});

test("a page that is another one now is not taken, and stays open", async (t) => {
  const { safari, open, renew, tabAt } = await lab(t);
  const a = await open("A", "https://shop.example/cart");
  const [tab] = tabAt("https://shop.example/cart");
  const persons = safari.openTab({ url: "https://shop.example/cart" });
  // While the extension is away the tab loads the same address again: the address says yes, the page does not.
  safari.background.running.stop();
  await safari.browser.tabs.reload(tab.id);
  await renew();
  const refused = await a.send("click", { selector: "#buy" });
  assert.match(refused.error, /no record of that receipt/);
  assert.match((await a.send("close_tab")).error, /no record of that receipt/);
  assert.deepEqual([tab, persons].map((one) => [safari.tabs.has(one.id), safari.pages.get(one.id).clicks]), [[true, 0], [true, 0]]);
});

test("a page that changed its own address is found in the window of the others", async (t) => {
  const { safari, open, renew, tabAt } = await lab(t);
  const a = await open("A", "https://shop.example/one"), b = await open("A", "https://shop.example/two");
  const [tab] = tabAt("https://shop.example/two");
  safari.background.running.stop();
  safari.moveQuietly(tab.id, "https://shop.example/two/next");
  await renew();
  assert.equal(page(await a.send("read_page")), "https://shop.example/one");
  assert.equal((await b.send("click", { selector: "#buy" })).error, null);
  assert.equal(safari.pages.get(tab.id).clicks, 1);
});

test("a page in a window where no agent works is not asked", async (t) => {
  const { safari, open, renew } = await lab(t);
  const a = await open("A", "https://shop.example/cart");
  const elsewhere = safari.openTab({ url: "https://bank.example/", windowId: safari.openWindow() });
  await renew();
  await a.send("read_page");
  assert.equal(safari.seen.injected.some((one) => one.tab === elsewhere.id), false);
});

test("a page that answers late is told so, and then goes on", async (t) => {
  const { safari, open, renew, tabAt } = await lab(t, { tune: { _PAGES_SAY_MS: 60, _PAGE_SAYS_LATE_MS: 60 } });
  const a = await open("A", "https://shop.example/cart"), b = await open("B", "https://shop.example/two");
  const [tab] = tabAt("https://shop.example/cart");
  let wake;
  safari.pages.get(tab.id).busy = new Promise((resolve) => { wake = resolve; });
  await renew();
  assert.equal(page(await b.send("read_page")), "https://shop.example/two", "the others do not wait for it");
  assert.match((await a.send("click", { selector: "#buy" })).error, /nothing ran\. .*has not answered since.*Repeat the call/);
  // Its receipt is kept meanwhile, whatever else is written.
  await b.send("navigate", { url: "https://shop.example/three" });
  safari.unload();
  await b.send("read_page");
  assert.match((await a.send("close_tab")).error, /has not answered since/);
  wake();
  await sleep(50);
  assert.equal((await a.send("click", { selector: "#buy" })).error, null);
  assert.equal(safari.pages.get(tab.id).clicks, 1);
});

test("a tab that the person closed meanwhile is forgotten", async (t) => {
  const { safari, bridge, open, renew, tabAt, stored } = await lab(t);
  const a = await open("A", "https://shop.example/cart"), b = await open("B", "https://shop.example/two");
  const [tab] = tabAt("https://shop.example/cart");
  safari.background.running.stop();
  safari.asPerson(({ removeTab }) => removeTab(tab.id));
  await renew();
  assert.match((await a.send("read_page")).error, /no record of that receipt/);
  assert.equal((await b.send("read_page")).error, null);
  await bridge.open("B", "https://shop.example/three");
  assert.equal(stored().length, 2);
});

test("so is one that is closed while its page is still to answer", async (t) => {
  const { safari, open, renew, tabAt } = await lab(t, { tune: { _PAGES_SAY_MS: 60 } });
  const a = await open("A", "https://shop.example/cart"), b = await open("B", "https://shop.example/two");
  const [tab] = tabAt("https://shop.example/cart");
  let end;
  safari.pages.get(tab.id).busy = new Promise((_, reject) => { end = reject; });
  await renew();
  assert.equal((await b.send("read_page")).error, null);
  const answer = a.send("read_page"); // it waits for the page
  safari.asPerson(({ removeTab }) => removeTab(tab.id));
  end(new Error("The tab was closed"));
  assert.match((await answer).error, /no record of that receipt/);
});

test("a page is asked again when Safari has lost its answer", async (t) => {
  const { safari, open, renew } = await lab(t, { tune: { _ANSWER_MS: 60 } });
  const a = await open("A", "https://shop.example/cart");
  let asked = 0;
  safari.loses = (call) => (call === "scripting.executeScript" && !asked++ ? "answer" : undefined);
  await renew();
  assert.equal(page(await a.send("read_page")), "https://shop.example/cart");
});

test("a tab that is closed while the script only sleeps is gone at once, whatever else is open", async (t) => {
  // Nothing was started anew then, so there is no page to look for: neither a start page nor a page of the person with the
  // same address, which takes its time, keeps anybody waiting.
  const { safari, open, tabAt } = await lab(t, { tune: { _PAGES_SAY_MS: 20000 } }); // so long that a busy Mac cannot be taken for it
  const a = await open("A", "https://shop.example/cart"), b = await open("B", "https://shop.example/two");
  const [tab] = tabAt("https://shop.example/cart");
  safari.openTab();
  safari.pages.get(safari.openTab({ url: "https://shop.example/cart" }).id).busy = new Promise(() => {});
  safari.unload();
  safari.asPerson(({ removeTab }) => removeTab(tab.id));
  const at = Date.now();
  assert.equal(page(await b.send("read_page")), "https://shop.example/two");
  assert.match((await a.send("read_page")).error, /no record of that receipt/);
  assert.ok(Date.now() - at < 15000, `${Date.now() - at} ms`);
});

test("a tab that is closed while the extension is away is not waited for because a start page is open", async (t) => {
  const { safari, open, renew, tabAt } = await lab(t);
  const a = await open("A", "https://shop.example/cart");
  await open("B", "https://shop.example/two");
  const [tab] = tabAt("https://shop.example/cart");
  safari.openTab();
  safari.background.running.stop();
  safari.asPerson(({ removeTab }) => removeTab(tab.id));
  await renew();
  assert.match((await a.send("read_page")).error, /no record of that receipt/);
});

test("a page that stays silent costs the others one wait, and its own agent does not hear of it forever", async (t) => {
  const { safari, bridge, open, renew, tabAt } = await lab(t, { tune: { _PAGES_SAY_MS: 5000, _PAGE_SAYS_LATE_MS: 60, _LOOKED_FOR_MS: 14000 } });
  const a = await open("A", "https://shop.example/cart"), b = await open("B", "https://shop.example/two");
  safari.pages.get(tabAt("https://shop.example/cart")[0].id).busy = new Promise(() => {});
  await renew();
  const since = Date.now();
  assert.equal((await b.send("read_page")).error, null);
  const ms = async (work) => { const at = Date.now(); await work(); return Date.now() - at; };
  const unknown = () => bridge.send("read_page", { receipt: "f".repeat(36), sessionId: "C" });
  assert.ok(await ms(() => Promise.all([unknown(), b.send("read_page")])) < 4900, "a receipt that nobody knows stops nobody");
  safari.unload();
  assert.ok(await ms(() => b.send("read_page")) < 4900, "nor does the next script of the background ask everybody to wait");
  assert.match((await a.send("read_page")).error, /has not answered since/);
  await sleep(since + 14500 - Date.now());
  assert.match((await a.send("read_page")).error, /no record of that receipt/);
});

test("the name of a page is kept when the storage is read again before it was written", async (t) => {
  const { bridge, open, renew, tabAt, loads } = await lab(t);
  const a = await open("A", "https://shop.example/cart");
  await a.send("navigate", { url: "https://shop.example/pay" });
  await loads(tabAt("https://shop.example/pay")[0].id);
  await bridge.send("read_page", { receipt: "f".repeat(36), sessionId: "C" }); // another agent, with a receipt that nobody knows
  await sleep(400);
  await renew();
  assert.equal(page(await a.send("read_page")), "https://shop.example/pay");
});

test("the page is written down once, and no command writes", async (t) => {
  const { safari, open, tabAt, loads } = await lab(t);
  const a = await open("A", "https://shop.example/cart");
  const [tab] = tabAt("https://shop.example/cart");
  await sleep(400);
  const writes = () => safari.seen.writes.filter((key) => key === RECEIPTS).length;
  const before = writes();
  for (let i = 0; i < 5; i += 1) { await a.send("read_page"); await a.send("click", { selector: "#buy" }); }
  await loads(tab.id);
  await sleep(400);
  assert.equal(writes() - before, 0);
  await a.send("navigate", { url: "https://shop.example/pay" });
  await loads(tab.id);
  await sleep(400);
  assert.ok(writes() - before <= 2, `${writes() - before} writes for one change of page`);
});

test("a receipt that getReceipt replaced names its tab still, when nobody but the extension remembers it", async (t) => {
  // The server keeps which receipt replaced which in its memory, and has forgotten it when it was started again. An agent
  // whose tab went to another site then came with the receipt that it got first, and had lost its tab.
  const { safari, bridge, open, renew, tabAt, stored } = await lab(t);
  const a = await open("A", "https://shop.example/cart");
  await open("B", "https://shop.example/two");
  let newest = a.receipt;
  const replaced = async () => { newest = (await bridge.send("get_tab_receipt", { receipt: newest, sessionId: "A" })).result.receipt; };
  const reads = async (receipt) => page(await bridge.send("read_page", { receipt, sessionId: "after" }));
  await replaced();
  assert.notEqual(newest, a.receipt);
  assert.equal(await reads(a.receipt), "https://shop.example/cart");
  safari.unload();
  assert.equal(await reads(a.receipt), "https://shop.example/cart", "for the next script of the background");
  await renew();
  assert.equal(await reads(a.receipt), "https://shop.example/cart", "and after the extension was started anew");
  for (let n = 0; n < 25; n++) await replaced();
  assert.equal(await reads(a.receipt), "https://shop.example/cart", "an agent keeps the first one that it got");
  assert.equal(await reads(newest), "https://shop.example/cart");
  assert.deepEqual(stored().map((record) => record.was.length).sort(), [0, 20].sort(), "the list stays short");
  // It ends with its tab.
  assert.equal((await bridge.send("close_tab", { receipt: a.receipt, sessionId: "A" })).result, "Tab closed");
  assert.match((await bridge.send("read_page", { receipt: a.receipt, sessionId: "A" })).error, /no record of that receipt/);
  assert.deepEqual([tabAt("https://shop.example/cart").length, tabAt("https://shop.example/two").length], [0, 1]);
});

test("a tab that nobody opened, closed or moved for days is known still, as long as the same Safari runs", async (t) => {
  // The records of the tabs were thrown away six hours after the last one was written, also while agents worked in them.
  const { safari, bridge, open, stored } = await lab(t);
  const a = await open("A", "https://shop.example/cart");
  const older = (hours) => {
    safari.unload();
    for (const key of [RECEIPTS, "mcpOwnedTabsLocalV2"]) safari.kept.local[key].at -= hours * 3_600_000;
  };
  older(70);
  assert.equal(page(await a.send("read_page")), "https://shop.example/cart");
  assert.equal(stored().length, 1);
  // The first thing that wakes the script is a page, or a tab of the person, and the server has not said yet which Safari
  // it is. That may be another one by now, so nothing is taken for true, and nothing is thrown away either.
  older(70);
  const persons = safari.openTab({ url: "https://bank.example/" });
  bridge.state.replyHeaders = {};
  await safari.deliver({ action: "mcpTabOwnedV1" }, { tab: { id: persons.id, url: persons.url }, frameId: 0, documentId: "1" });
  safari.asPerson(({ removeTab }) => removeTab(persons.id));
  bridge.state.replyHeaders = { "X-Safari-MCP-Browser-Epoch": SAFARI };
  assert.equal(page(await a.send("read_page")), "https://shop.example/cart");
  // Another Safari counts its tabs from the beginning again: the old records mean nothing there, whatever their age.
  safari.unload();
  bridge.state.replyHeaders = { "X-Safari-MCP-Browser-Epoch": SAFARI.replace("4242", "4243") };
  assert.match((await a.send("read_page")).error, /Tab safety: /);
});
