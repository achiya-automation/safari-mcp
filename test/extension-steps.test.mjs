// How often a command leaves the extension's own thread. On a calm Mac a question to Safari, a write or
// a signature costs a millisecond. On a busy one each of them waits for a turn, up to seconds, and
// macOS gives the pages of an extension the last turn. So the number of steps is what an agent waits for.
import { test } from "node:test";
import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import { sleep, startBridge, startLab, until } from "./extension-lab.mjs";

const RECEIPTS = "mcpOwnedTabReceiptsV4";

/** From now on: how often Safari was asked for something, and how often a text was signed or hashed. */
function count(t, safari) {
  const before = { ...safari.seen.calls };
  const calls = { sign: 0, digest: 0 };
  for (const name of ["sign", "digest"]) {
    const real = webcrypto.subtle[name];
    webcrypto.subtle[name] = (...args) => { calls[name] += 1; return Reflect.apply(real, webcrypto.subtle, args); };
    t.after(() => { delete webcrypto.subtle[name]; });
  }
  return (name) => calls[name] ?? (safari.seen.calls[name] || 0) - (before[name] || 0);
}
const stored = (safari) => safari.seen.writes.filter((key) => key === RECEIPTS).length;

test("a command is signed for once, not with every request", async (t) => {
  const lab = await startLab();
  t.after(() => lab.stop());
  const { bridge, safari } = lab;
  bridge.state.replyHeaders = { "X-Safari-MCP-Browser-Epoch": "4242:Mon Oct 12 07:51:21 2026" };
  for (let n = 0; n < 2; n++) assert.equal((await bridge.send("list_tabs")).error, null);
  const calls = count(t, safari);
  const asked = bridge.state.requests.length;
  for (let n = 0; n < 8; n++) assert.equal((await bridge.send("list_tabs")).error, null);
  assert.ok(bridge.state.requests.length - asked >= 16, "a poll and a result for each");
  assert.deepEqual([calls("sign"), calls("digest")], [0, 0]);
});

test("a server that has started again gets a new signature at once", async (t) => {
  const lab = await startLab();
  const { bridge, safari } = lab;
  let again = null;
  t.after(async () => { safari.quit(); await again?.stop(); });
  assert.equal((await bridge.send("list_tabs")).error, null);
  await bridge.stop();
  again = await startBridge({ token: bridge.token, port: Number(new URL(bridge.base).port) });
  assert.equal((await again.send("list_tabs")).error, null);
});

test("opening a tab takes no question about the other tabs, and one write", async (t) => {
  const lab = await startLab();
  t.after(() => lab.stop());
  const { bridge, safari } = lab;
  for (const name of ["a", "b", "c"]) await bridge.open("S", `https://site.example/${name}`);
  await sleep(50);
  const calls = count(t, safari);
  const before = stored(safari);
  const tab = await bridge.open("S", "https://site.example/d");
  await sleep(50);
  assert.deepEqual(["tabs.query", "windows.get", "tabs.create", "tabs.update"].map(calls), [0, 1, 1, 1]);
  assert.ok(calls("tabs.get") <= 2, `${calls("tabs.get")} looks at the new tab`);
  assert.equal(stored(safari) - before, 1);
  assert.equal((await tab.send("evaluate", { script: "location.href" })).result, "https://site.example/d");
});

test("the write of a new tab is enough: another start of the extension knows it", async (t) => {
  const lab = await startLab();
  t.after(() => lab.stop());
  const tab = await lab.bridge.open("S", "https://site.example/");
  await until(() => lab.bridge.held() === 1, "the page that wakes it");
  lab.safari.unload();
  await until(() => !lab.bridge.polling(), "the end of the last poll");
  const { result, error } = await tab.send("evaluate", { script: "location.href" });
  assert.equal(error, null);
  assert.equal(result, "https://site.example/");
  assert.equal((await tab.send("close_tab")).error, null);
});

test("a site that takes long to answer is waited for with a few looks, and its answer is seen at once", async (t) => {
  const lab = await startLab();
  t.after(() => lab.stop());
  const { bridge, safari } = lab;
  await bridge.open("S", "https://site.example/");
  const calls = count(t, safari);
  const { result, ms } = await bridge.send("new_tab", { url: "https://slow.example/?answers=1300" });
  assert.equal(result.safeUrl, "https://slow.example/");
  assert.ok(ms >= 1300);
  assert.ok(calls("tabs.get") <= 9, `${calls("tabs.get")} looks in ${ms} ms`);
});

test("closing a tab writes once, and a tab of the person is no reason to write", async (t) => {
  const lab = await startLab();
  t.after(() => lab.stop());
  const { bridge, safari } = lab;
  const tab = await bridge.open("S", "https://site.example/a");
  await bridge.open("S", "https://site.example/b");
  await sleep(50);
  const calls = count(t, safari);
  let before = stored(safari);
  assert.equal((await tab.send("close_tab")).result, "Tab closed");
  await sleep(100);
  assert.equal(stored(safari) - before, 1);
  assert.deepEqual(["tabs.query", "tabs.remove"].map(calls), [2, 1]);

  before = stored(safari);
  const { id } = safari.openTab({ url: "https://person.example/" });
  await safari.browser.tabs.update(id, { url: "https://person.example/later" });
  await safari.browser.tabs.remove(id);
  await sleep(100);
  assert.equal(stored(safari), before);
});

test("a tab of the agent that the person closes is written off", async (t) => {
  const lab = await startLab();
  t.after(() => lab.stop());
  const { bridge, safari } = lab;
  await bridge.open("S", "https://site.example/a");
  const { id } = [...safari.tabs.values()].find(({ url }) => url === "https://site.example/a");
  await safari.browser.tabs.remove(id);
  await until(() => !safari.kept.local[RECEIPTS].records.length, "the end of its receipt");
});
