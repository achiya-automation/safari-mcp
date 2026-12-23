/**
 * An app quits, or crashes, in the middle of a call: the pages of its agents close all the same.
 *
 * The close of a page waited in the server's own line behind the command that was running in it. An app gives its server three
 * or four seconds, a wait for something on a page takes up to thirty, and nobody closes the page of a server that is gone.
 *
 * The whole server runs here, against a Safari of its own (fake-extension.mjs).
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { sleep, startSafari } from "./fake-extension.mjs";

const SITES = Object.fromEntries(["a", "b", "c", "d"].map((name) => [`https://${name}.example/`, { title: name, text: `Words of ${name}` }]));
SITES["https://slow.example/"] = { title: "slow", loadMs: 9000 };
const PERSONS_OWN = "https://user.test/reading";
const cleanupLine = (log) => /Cleanup: (.*)/.exec(log)?.[1];

/** A server over those sites, closed with the test. `open` gives the receipt of a new page. */
async function safariFor(t, options = {}) {
  const s = await startSafari({ sites: SITES, ...options });
  t.after(() => s.close());
  const open = async (name, by) => {
    const reply = await s.call("safari_new_tab", { url: `https://${name}.example/` }, by);
    assert.ok(!reply.isError, reply.text);
    return JSON.parse(reply.text).receipt;
  };
  return { ...s, open, urls: () => s.safari.tabs.map((tab) => tab.url) };
}

const UNDER_WAY = {
  "a wait for something": (s, receipt) => s.call("safari_wait_for", { receipt, text: "never there", timeout: 9000 }),
  "a page that takes long": (s, receipt) => s.call("safari_navigate", { receipt, url: "https://slow.example/" }),
};
for (const [what, begin] of Object.entries(UNDER_WAY)) {
  test(`an app that quits during ${what} leaves no page open either`, async (t) => {
    const s = await safariFor(t, { lanes: true });
    const receipt = await s.open("a");
    await s.open("b");
    void begin(s, receipt).catch(() => {}); // its app is gone before the answer is there
    await sleep(300);
    const ms = await s.quit();
    assert.deepStrictEqual(s.urls(), [PERSONS_OWN]);
    assert.strictEqual(cleanupLine(s.log()), "closed 2 of 2 tab(s)");
    assert.ok(ms < 1500, `${ms} ms`);
  });
}

test("a second app that quits during a call of it closes its pages through the first one", async (t) => {
  const s = await safariFor(t, { lanes: true });
  const other = await s.another();
  const receipt = await s.open("a", other.client);
  await s.open("b", other.client);
  void s.call("safari_wait_for", { receipt, text: "never there", timeout: 9000 }, other.client).catch(() => {});
  await sleep(300);
  await other.quit();
  assert.deepStrictEqual(s.urls(), [PERSONS_OWN]);
  assert.strictEqual(cleanupLine(other.log()), "closed 2 of 2 tab(s)");
});

test("an extension that takes one command at a time closes the pages as soon as it is free", async (t) => {
  const s = await safariFor(t);
  const receipt = await s.open("a");
  await s.open("b");
  void s.call("safari_wait_for", { receipt, text: "never there", timeout: 1500 }).catch(() => {});
  void s.call("safari_click", { receipt, selector: "#never" }).catch(() => {}); // stands before the closes, and does not run any more
  await sleep(300);
  await s.quit();
  assert.deepStrictEqual(s.urls(), [PERSONS_OWN]);
  assert.deepStrictEqual(s.safari.sent("click"), []);
});

test("an app that crashes leaves no page open, even when the extension is not free for longer than an end takes", async (t) => {
  const s = await safariFor(t);
  const receipt = await s.open("a");
  await s.open("b");
  void s.call("safari_wait_for", { receipt, text: "never there", timeout: 5000 }).catch(() => {}); // its answer finds a broken pipe
  await sleep(300);
  await s.crash();
  assert.deepStrictEqual(s.urls(), [PERSONS_OWN]);
  assert.strictEqual(cleanupLine(s.log()), "closed 2 of 2 tab(s)");
});

test("a page that opens while its app quits is closed again", async (t) => {
  const s = await safariFor(t, { lanes: true });
  await s.open("a");
  s.safari.before = async (type) => { if (type === "new_tab") await sleep(800); };
  void s.call("safari_new_tab", { url: "https://b.example/" }).catch(() => {});
  await sleep(300);
  await s.quit();
  assert.deepStrictEqual(s.urls(), [PERSONS_OWN]);
});

test("a page that opens slowly while its app crashes is closed again, however long it takes", async (t) => {
  const s = await safariFor(t, { lanes: true });
  const isOpen = new Promise((opened) => {
    s.safari.before = async (type) => { if (type === "new_tab") { await sleep(4000); setImmediate(opened); } };
  });
  void s.call("safari_new_tab", { url: "https://b.example/" }).catch(() => {});
  await sleep(300);
  await s.crash();
  await isOpen;
  assert.deepStrictEqual(s.urls(), [PERSONS_OWN]);
});

test("pages that close slowly close side by side, so that all of them are gone in the time there is", async (t) => {
  const s = await safariFor(t, { lanes: true });
  for (const name of ["a", "b", "c", "d", "a"]) await s.open(name);
  s.safari.before = async (type) => { if (type === "close_tab") await sleep(1000); };
  const ms = await s.quit();
  assert.deepStrictEqual(s.urls(), [PERSONS_OWN]);
  assert.strictEqual(cleanupLine(s.log()), "closed 5 of 5 tab(s)");
  assert.ok(ms < 3000, `${ms} ms`);
});

test("the server that holds the extension waits for the slow closes of another one that ends with it", async (t) => {
  const s = await safariFor(t);
  const other = await s.another();
  for (const name of ["a", "b"]) await s.open(name, other.client);
  s.safari.before = async (type) => { if (type === "close_tab") await sleep(1000); };
  await Promise.all([s.quit(), other.quit()]);
  assert.deepStrictEqual(s.urls(), [PERSONS_OWN]);
});
