// Safari asks the person about a website when an extension touches one they have not decided on, and
// all of Safari waits behind that question. The extension must never bring it up from the background.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { sleep, startLab, until } from "./extension-lab.mjs";

const index = readFileSync(new URL("../index.js", import.meta.url), "utf8");

async function lab(t, options) {
  const made = await startLab(options);
  t.after(() => { made.safari.decide("granted"); return made.stop(); });
  return made;
}
const POPUP = { url: "safari-web-extension://0123ABCD-test/popup/popup.html" };
const EVERY_COMMAND = ["new_tab", "list_tabs", "navigate", "read_page", "screenshot", "snapshot", "click", "evaluate", "wait_for", "show_tab", "close_tab"];

test("before the person has decided, every command fails at once and Safari asks nothing", async (t) => {
  const { bridge, safari, connected } = await lab(t, { safari: { sites: "unknown" } });
  await connected();
  for (const type of EVERY_COMMAND) {
    const { result, error, ms } = await bridge.send(type, { url: "https://a.example/", text: "x", script: "1" }, "S");
    assert.equal(result, null, type);
    assert.match(error, new RegExp(`^SITE_ACCESS_NEEDED: ${type} did not start, .*click the Safari MCP button in Safari's toolbar.*every website`), type);
    assert.ok(ms < 3000, `${type} took ${ms}ms`);
  }
  assert.deepEqual(safari.seen.asked, []);
  assert.equal(safari.tabs.size, 1, "a tab was opened");
});

test("the server sends such an evaluate nowhere else as one that may have run", async (t) => {
  const { bridge, connected } = await lab(t, { safari: { sites: "denied" } });
  await connected();
  const { error } = await bridge.send("evaluate", { script: "1" });
  const neverRan = index.match(/!(\/evaluate did not start\/)\.test\(err\.message\)/)?.[1];
  assert.ok(neverRan, "index.js no longer tells the two apart this way");
  assert.match(error, new RegExp(neverRan.slice(1, -1)));
});

test("once the person has allowed it, the next command works", async (t) => {
  const { bridge, safari, connected } = await lab(t, { safari: { sites: "unknown" } });
  await connected();
  assert.match((await bridge.send("list_tabs")).error, /^SITE_ACCESS_NEEDED/);
  safari.decide("granted");
  const tab = await bridge.open("A", "https://a.example/");
  assert.match((await tab.send("read_page")).result, /text of https:\/\/a\.example/);
  safari.decide("denied");
  assert.match((await tab.send("read_page")).error, /^SITE_ACCESS_NEEDED/);
});

test("a profile that was proven before connects without asking", async (t) => {
  const { safari, connected } = await lab(t, { bridge: { profile: "Work" }, safari: { sites: "unknown" }, stored: { mcpVerifiedProfile: "Work" } });
  await connected();
  assert.deepEqual(safari.seen.asked, []);
});

test("a profile that was never proven waits for the person, then connects by itself", async (t) => {
  const { safari, bridge, extension, mine, connected } = await lab(t, { bridge: { profile: "Work" }, safari: { sites: "unknown" } });
  await until(() => bridge.state.connects.length, "the first try");
  await sleep(150);
  assert.equal(extension.peek("isConnected"), false);
  assert.deepEqual(safari.seen.asked, []);
  safari.decide("granted");
  await connected();
  assert.equal(safari.kept.local.mcpVerifiedProfile, "Work");
  assert.equal(safari.pages.get(mine.id).world.document.title, "title of https://person.example/", "the page kept the mark");
});

test("the popup hears that such a profile may be the one, unless the server has met its own before", async (t) => {
  const perhaps = async (known, options) => {
    const { bridge, safari } = await lab(t, { bridge: { profile: "Work" }, safari: { sites: "unknown" }, ...options });
    if (known !== undefined) bridge.state.connectExtra = { known };
    const answer = await safari.deliver({ action: "getStatus" }, POPUP);
    assert.equal(answer.connected, false);
    return answer.perhaps;
  };
  assert.equal(await perhaps(false), true);
  assert.equal(await perhaps(true), false, "the one it waits for only sleeps, in another profile");
  assert.equal(await perhaps(undefined), false, "a server from before this says nothing");
  assert.equal(await perhaps(false, { stored: { mcpVerifiedProfile: "Private" } }), false, "it is proven to be another one");
});

test("neither a page's question nor a closed tab brings Safari's question up", async (t) => {
  const { safari, extension, mine, connected } = await lab(t, { safari: { sites: "unknown" } });
  await connected();
  const answer = await extension.message({ action: "mcpTabOwnedV1" }, { tab: { id: mine.id }, frameId: 0 });
  assert.equal(answer.owned, false);
  const other = safari.openTab({ url: "https://other.example/" });
  safari.asPerson(({ removeTab }) => removeTab(other.id));
  await sleep(50);
  assert.deepEqual(safari.seen.asked, []);
});

test("loading new code needs no access, and the receipts of before stay", async (t) => {
  const { safari, bridge, extension, connected } = await lab(t);
  await connected();
  await bridge.open("A", "https://a.example/");
  const before = JSON.stringify(safari.kept.local);
  const receipts = extension.peek("_TAB_RECEIPTS_KEY");
  safari.decide("unknown");
  extension.peek("_ownedTabsHydrated = false");
  let reloaded = false;
  extension.onReload(() => { reloaded = true; });
  const { error } = await bridge.send("reload_extension", { reloadHandoff: "h".repeat(32) });
  assert.equal(error, null);
  await until(() => reloaded, "the reload");
  assert.deepEqual(safari.seen.asked, []);
  assert.ok(before.includes(receipts));
  assert.deepEqual(safari.kept.local[receipts], JSON.parse(before)[receipts]);
});

test("an access that Safari writes down in another way counts, and a look that fails stops nothing", async (t) => {
  const words = await lab(t, { safari: { siteWords: "<all_urls>" } });
  await words.connected();
  await words.bridge.open("A", "https://a.example/");
  const broken = await lab(t);
  broken.safari.browser.permissions.contains = async () => { throw new Error("not supported"); };
  await broken.connected();
  await broken.bridge.open("A", "https://a.example/");
});

test("a page that the person has closed to it is not taken for a tab that has moved", async (t) => {
  const { bridge, safari, connected } = await lab(t);
  await connected();
  const shop = await bridge.open("A", "https://shop.example/");
  const news = await bridge.open("A", "https://news.example/");
  const [id] = [...safari.tabs.values()].filter((tab) => tab.url === "https://shop.example/").map((tab) => tab.id);
  safari.takeBack((url) => url.startsWith("https://shop.example/"));
  for (const type of ["read_page", "snapshot", "click", "evaluate", "wait_for"]) {
    const { error } = await shop.send(type, { selector: "#buy", text: "x", script: "1" });
    assert.match(error, /^BLOCKED: nothing ran\. .*does not allow it on that website, or the tab is empty\. .*Safari's settings, under Extensions, Safari MCP\./, type);
  }
  assert.equal(safari.pages.get(id).clicks, 0);
  assert.match((await news.send("read_page")).result, /text of https:\/\/news\.example/);
  assert.equal((await bridge.send("list_tabs")).error, null, "one website is not all of them");
  assert.match((await shop.send("navigate", { url: "https://shop.example/next" })).error, /^NO_PAGE: this tab shows no page\./, "it may leave that page");
  safari.takeBack();
  assert.match((await shop.send("read_page")).result, /text of https:\/\/shop\.example\/next/);
  safari.moveQuietly(id, "https://login.example/");
  assert.match((await shop.send("read_page")).error, /not valid for this origin/, "this one has moved");
});

test("once a command has met it, setup and the panel hear that every website is closed, and that they are open again", async (t) => {
  const { bridge, safari, connected } = await lab(t);
  await connected();
  const tab = await bridge.open("A", "https://a.example/");
  safari.takeBack(() => true);
  assert.match((await tab.send("read_page")).error, /^BLOCKED: nothing ran/);
  assert.match((await bridge.send("list_tabs")).error, /^SITE_ACCESS_NEEDED/);
  assert.equal((await safari.deliver({ action: "getStatus" }, POPUP)).shut, true);
  safari.takeBack();
  assert.equal((await bridge.send("list_tabs")).error, null);
  assert.equal((await safari.deliver({ action: "getStatus" }, POPUP)).shut, false);
  assert.deepEqual(safari.seen.asked, []);
});

test("a tab that never had a page can hold a file: only a second website without one says that all are closed", async (t) => {
  const { bridge, safari, connected } = await lab(t);
  await connected();
  safari.takeBack(() => true);
  const first = await bridge.open("A", "https://a.example/report");
  assert.match((await first.send("read_page")).error, /^NO_PAGE: nothing ran\. This tab shows no page\. Its address gave a file/);
  assert.equal((await bridge.send("list_tabs")).error, null);
  await bridge.open("A", "https://a.example/other");
  assert.equal((await bridge.send("list_tabs")).error, null, "the same website once more says nothing new");
  await bridge.open("A", "https://b.example/");
  assert.match((await bridge.send("list_tabs")).error, /^SITE_ACCESS_NEEDED/);
  safari.takeBack();
  assert.equal((await bridge.send("list_tabs")).error, null);
});

test("a tab that the agent empties by itself is not at a closed website", async (t) => {
  const { bridge, connected } = await lab(t);
  await connected();
  const tab = await bridge.open("A", "https://a.example/");
  await tab.send("read_page");
  assert.equal((await tab.send("navigate", { url: "about:blank" })).error, null);
  assert.doesNotMatch((await tab.send("read_page")).error, /does not allow it/);
  assert.equal((await bridge.send("list_tabs")).error, null);
});

test("the server can take the look away", async (t) => {
  const { safari, bridge, extension, connected } = await lab(t, { safari: { sites: "denied" } });
  await connected();
  bridge.state.connectExtra = { siteGate: false };
  await extension.peek("connect({ fresh: true })");
  await until(() => bridge.state.connects.length > 1 && bridge.polling(), "the next poll");
  assert.equal((await bridge.send("list_tabs")).error, null);
  assert.deepEqual(safari.seen.asked, []);
});
