#!/usr/bin/env node
/**
 * Shutdown cleanup and tab eviction must resolve the tab they close by its identity
 * (the extension's receipt, or the marker of a tab AppleScript opened), never by the URL
 * recorded when it was opened. Regression test for #112.
 *
 * The reported failure: the MCP tab is opened on /a and clicks through to /b, the user
 * still has a tab of their own on /a, and `_cleanupTabs()` matched `t.url === '/a'` —
 * closing the user's tab and leaving the MCP tab open. Two tabs on an identical URL fail
 * the same way without any navigation, because `find` returns the first (older) one.
 *
 * The first half is source-level like close-tab-ownership (#68): AppleScript's way runs at
 * process exit and inside the memory monitor, with a Safari that no test has. The second half is
 * the whole server with a scripted extension (fake-extension.mjs): the app that started it quits,
 * or the shared daemon ends. A tab the extension opened has a receipt and no marker, so it used to
 * stay open in every mode but the extension-only one.
 *
 * Run:  node --test test/cleanup-tab-identity.test.mjs
 */
import assert from "node:assert";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { sleep, startSafari } from "./fake-extension.mjs";
import "./no-pause.mjs";

const index = readFileSync(new URL("../index.js", import.meta.url), "utf8");

function sourceBetween(source, startNeedle, endNeedle) {
  const start = source.indexOf(startNeedle);
  const end = source.indexOf(endNeedle, start + startNeedle.length);
  assert.ok(start >= 0 && end > start, `could not extract ${startNeedle}`);
  return source.slice(start, end).trim();
}

// Cleanup runs its closes through the server's close queue.
const cleanupSource = [
  sourceBetween(index, "async function _closeTrackedTab(info) {", "\n// Per-session tab cap"),
  sourceBetween(index, "let _closeQueue = Promise.resolve();", "\n// A URL a call takes"),
  sourceBetween(index, "async function _cleanupTabs() {", "\n// Periodic memory check"),
].join("\n");

// Build the extracted cleanup over a fake Safari. `tabs` is the live window: each entry is
// the index, the URL currently loaded, and the marker stamped on that tab (if any).
// `session` names the running Safari; it is "" while Safari is closed.
function makeCleanup({ opened, tabs, env = {}, session = "501:now" }) {
  const closed = [];
  const _openedTabs = new Map(opened.map((info, i) => [info.recordedIndex ?? i + 1, info]));
  const safari = {
    // Finds the tab by its marker and closes it in one step, as the one AppleScript does.
    async closeTabByMarker(marker) {
      const hit = marker ? tabs.find(t => t.marker === marker) : null;
      if (!hit) return null;
      closed.push(hit.index);
      tabs.splice(tabs.indexOf(hit), 1);
      // Safari renumbers: every tab after the closed one shifts down by one.
      for (const t of tabs) if (t.index > hit.index) t.index -= 1;
      return "closed";
    },
    async listTabs() {
      throw new Error("cleanup must not fall back to a URL lookup over listTabs()");
    },
  };
  const said = [];
  const deps = {
    safari, _openedTabs, console: { error: (line) => said.push(line) }, _preferAppleScript: !!env.SAFARI_PROFILE,
    _receiptToken: (receipt) => receipt || "", _extensionConnected: false, _safariSessionHint: Object.assign(() => session, { closed: () => session === "" }),
  };
  const fn = new Function(...Object.keys(deps), `${cleanupSource}; return { _cleanupTabs };`)(...Object.values(deps));
  return { ...fn, closed, tabs, said, _openedTabs };
}

test("cleanup closes the marked MCP tab, not the user's tab on the original URL", async () => {
  // The exact report: MCP opened /a (recorded), then navigated to /b. The user's own tab
  // is still on /a and is the first match by URL.
  const c = makeCleanup({
    opened: [{ url: "https://example.com/a", marker: "MCP_s1_abc", openedAt: 1 }],
    tabs: [
      { index: 1, url: "https://example.com/a", marker: null },          // the user's tab
      { index: 2, url: "https://example.com/b", marker: "MCP_s1_abc" },  // ours, navigated
    ],
  });
  await c._cleanupTabs();
  assert.deepStrictEqual(c.closed, [2], "closed the marked tab");
  assert.deepStrictEqual(
    c.tabs.map(t => t.url),
    ["https://example.com/a"],
    "the user's tab survived shutdown"
  );
});

test("two tabs on the identical URL: only the marked one is closed", async () => {
  const c = makeCleanup({
    opened: [{ url: "https://example.com/a", marker: "MCP_s1_abc", openedAt: 1 }],
    tabs: [
      { index: 1, url: "https://example.com/a", marker: null },
      { index: 2, url: "https://example.com/a", marker: "MCP_s1_abc" },
    ],
  });
  await c._cleanupTabs();
  assert.deepStrictEqual(c.closed, [2]);
});

test("an unprovable tab is left open rather than guessed at", async () => {
  // Marker gone (tab already closed, or a site overwrote window.name) and a tab with no
  // marker recorded at all. Neither may fall back to the URL.
  const c = makeCleanup({
    opened: [
      { url: "https://example.com/a", marker: "MCP_s1_gone", openedAt: 1 },
      { url: "https://example.com/c", marker: "", openedAt: 2 },
    ],
    tabs: [
      { index: 1, url: "https://example.com/a", marker: null },
      { index: 2, url: "https://example.com/c", marker: null },
    ],
  });
  await c._cleanupTabs();
  assert.deepStrictEqual(c.closed, [], "closed nothing it could not prove");
  assert.strictEqual(c.tabs.length, 2);
  assert.strictEqual(c._openedTabs.size, 0, "tracking is still cleared");
});

test("closing several tabs re-resolves after each shift", async () => {
  const c = makeCleanup({
    opened: [
      { url: "https://example.com/a", marker: "MCP_s1_one", openedAt: 1 },
      { url: "https://example.com/b", marker: "MCP_s1_two", openedAt: 2 },
    ],
    tabs: [
      { index: 1, url: "https://example.com/user", marker: null },
      { index: 2, url: "https://example.com/a", marker: "MCP_s1_one" },
      { index: 3, url: "https://example.com/b", marker: "MCP_s1_two" },
    ],
  });
  await c._cleanupTabs();
  // Second close targets 2, not the stale 3 — the first closure renumbered the window.
  assert.deepStrictEqual(c.closed, [2, 2]);
  assert.deepStrictEqual(c.tabs.map(t => t.url), ["https://example.com/user"]);
});

test("in a named profile AppleScript closes nothing", async () => {
  const c = makeCleanup({
    opened: [{ url: "https://example.com/a", marker: "MCP_s1_abc", openedAt: 1 }],
    tabs: [{ index: 1, url: "https://example.com/a", marker: "MCP_s1_abc" }],
    env: { SAFARI_PROFILE: "Automation" },
  });
  await c._cleanupTabs();
  assert.deepStrictEqual(c.closed, []);
});

test("a receipt with no extension to take it is not closed another way, and the log counts only what closed", async () => {
  const c = makeCleanup({
    opened: [
      { url: "https://example.com/a", marker: "", receipt: "R1", openedAt: 1 },
      { url: "https://example.com/b", marker: "MCP_s1_two", openedAt: 2 },
    ],
    tabs: [{ index: 1, url: "https://example.com/a", marker: null }, { index: 2, url: "https://example.com/b", marker: "MCP_s1_two" }],
  });
  await c._cleanupTabs();
  assert.deepStrictEqual(c.closed, [2]);
  assert.deepStrictEqual(c.said, ["[Safari MCP] Cleanup: closed 1 of 2 tab(s)"]);
});

test("a Safari that is closed gets no script: the script would start it again", async () => {
  const c = makeCleanup({
    opened: [{ url: "https://example.com/a", marker: "MCP_s1_abc", openedAt: 1 }],
    tabs: [{ index: 1, url: "https://example.com/a", marker: "MCP_s1_abc" }],
    session: "",
  });
  await c._cleanupTabs();
  assert.deepStrictEqual(c.closed, []);
  assert.strictEqual(c._openedTabs.size, 0);
});

test("no close path resolves a tracked tab by URL any more", () => {
  // The three paths that close a tab this process opened earlier: shutdown cleanup, the
  // memory-monitor sweep, and the per-session tab cap. None may match on a recorded URL.
  for (const pattern of [
    /parsed\.find\(t => t\.url === url\)/,
    /parsed\.find\(t => t\.url === info\.url\)/,
  ]) {
    assert.ok(!pattern.test(index), `close-by-URL lookup is back: ${pattern}`);
  }
  assert.ok(
    /_trackTab\(tabIndex, url, sessionId = "", marker = "", receipt = ""\)/.test(
      readFileSync(new URL("../src/ownership-state.js", import.meta.url), "utf8")
    ),
    "_trackTab must record the tab's identity (marker, receipt) for the close paths to use"
  );
  const evictionSource = sourceBetween(index, "async function _closeTrackedTab(info) {", "\n// Per-session tab cap");
  assert.ok(
    /safari\.closeTabByMarker\(info\?\.marker\)/.test(evictionSource),
    "tab-cap eviction must prove an AppleScript tab by its marker in the script that closes it"
  );
});

// ---------- the whole server ----------

const SITES = Object.fromEntries(["a", "b", "c", "d"].map((name) => [`https://${name}.example/`, { title: name, text: `Words of ${name}` }]));
const EXTENSION_ONLY = { env: { SAFARI_MCP_EXTENSION_ONLY: "1" } };
const cleanupLine = (log) => /Cleanup: (.*)/.exec(log)?.[1];

/** A server over those sites, closed with the test. `open` gives the receipt of a new page, `isOpen` tells whether it is there. */
async function safariFor(t, options = {}) {
  const s = await startSafari({ sites: SITES, ...options });
  t.after(() => s.close());
  const open = async (name, by) => {
    const reply = await s.call("safari_new_tab", { url: `https://${name}.example/` }, by);
    assert.ok(!reply.isError, reply.text);
    return JSON.parse(reply.text).receipt;
  };
  const asks = async (receipt, by) => {
    void s.call("safari_ask_person", { receipt, what: "Sign in" }, by).catch(() => {}); // held for 50 s, or until its app is gone
    await sleep(300);
  };
  return { ...s, open, asks, isOpen: (receipt) => s.safari.tabs.includes(s.safari.receipts.get(receipt)?.tab) };
}

for (const [mode, options] of [["without a profile", {}], ["in a profile", { profile: "Automation" }], ["with the extension only", EXTENSION_ONLY]]) {
  test(`an app that quits ${mode} leaves none of its pages open`, async (t) => {
    const s = await safariFor(t, options);
    for (const name of ["a", "b", "c"]) await s.open(name);
    const before = s.called().length;
    const ms = await s.quit();
    assert.deepStrictEqual(s.safari.tabs.map((tab) => tab.url), ["https://user.test/reading"]);
    assert.ok(s.safari.sent("close_tab").every(({ payload }) => payload.receipt), "each by its receipt");
    assert.strictEqual(cleanupLine(s.log()), "closed 3 of 3 tab(s)");
    assert.deepStrictEqual(s.called().slice(before), [], "nothing but the extension was used");
    assert.ok(ms < 3000, `${ms} ms`);
  });
}

test("the page the person was asked about stays open, the others close", async (t) => {
  const s = await safariFor(t);
  const [asked, other] = [await s.open("a"), await s.open("b")];
  await s.asks(asked);
  await s.quit();
  assert.deepStrictEqual([s.isOpen(asked), s.isOpen(other)], [true, false]);
  assert.strictEqual(cleanupLine(s.log()), "closed 1 of 2 tab(s), left 1 open that the person was asked about");
});

test("a Safari that the person quits first, or at the same moment, is not opened again", async (t) => {
  const s = await safariFor(t, EXTENSION_ONLY);
  await s.open("a");
  s.quitSafari();
  await sleep(1300); // its identity is read again after a second
  const before = s.called().length;
  assert.ok(await s.quit() < 2000);
  assert.deepStrictEqual(s.called().slice(before), []);

  // As when the person logs out: the server waits for the extension when Safari goes.
  const together = await safariFor(t, EXTENSION_ONLY);
  await together.open("a");
  together.extensionSleeps();
  await sleep(300);
  const started = together.called().length;
  const end = together.quit();
  await sleep(300);
  together.quitSafari();
  await end;
  assert.deepStrictEqual(together.called().slice(started), []);
});

test("an agent that closes its page after the person quit Safari does not open Safari again", async (t) => {
  const s = await safariFor(t, { profile: "Automation" });
  const receipt = await s.open("a");
  s.quitSafari();
  await sleep(1300); // its identity is read again after a second
  const before = s.called().length;
  const reply = await s.call("safari_close_tab", { receipt });
  assert.deepStrictEqual([reply.text, reply.isError], ["Safari is closed, and that tab with it.", false]);
  assert.deepStrictEqual(s.called().slice(before), []);
  assert.match((await s.call("safari_close_tab", { receipt })).text, /^(?:Safari is closed|That tab was closed already)/);
});

test("a server that ends opens no page to wake an extension that sleeps, and says what may be open still", async (t) => {
  const s = await safariFor(t);
  for (const name of ["a", "b"]) await s.open(name);
  s.extensionSleeps();
  await sleep(300); // until the server has seen that its request is gone
  const before = s.called().length;
  const ms = await s.quit();
  assert.ok(ms > 2000 && ms < 4500, `${ms} ms`);
  assert.deepStrictEqual(s.called().slice(before), []);
  assert.match(s.log(), /Exit: 2 tab\(s\) this server opened may still be open/);
});

test("the pages of another server close through the one that holds the extension, also when both end together", async (t) => {
  const s = await safariFor(t);
  const others = [await s.another(), await s.another()];
  const pages = [await s.open("a", others[0].client), await s.open("b", others[1].client), await s.open("c")];
  await others[0].quit();
  assert.deepStrictEqual(pages.map(s.isOpen), [false, true, true]);
  assert.strictEqual(cleanupLine(others[0].log()), "closed 1 of 1 tab(s)");
  // The one with the extension hears of it first. It has closed its own page when the other one starts.
  const first = s.quit();
  await sleep(300);
  await Promise.all([first, others[1].quit()]);
  assert.deepStrictEqual(pages.map(s.isOpen), [false, false, false]);
});

test("a page that an agent of another server works in stays open, and so does one that agent asked about", async (t) => {
  const s = await safariFor(t);
  const other = await s.another();
  const [shared, mine] = [await s.open("a"), await s.open("b")];
  assert.match((await s.call("safari_read_page", { receipt: shared }, other.client)).text, /Words of a/);
  const [asked, theirs] = [await s.open("c", other.client), await s.open("d", other.client)];
  await s.asks(asked, other.client);
  await other.quit();
  assert.deepStrictEqual([asked, theirs].map(s.isOpen), [true, false]);
  assert.strictEqual(cleanupLine(other.log()), "closed 1 of 2 tab(s), left 1 open that the person was asked about");
  await s.quit();
  assert.deepStrictEqual([shared, mine].map(s.isOpen), [true, false]);
  assert.strictEqual(cleanupLine(s.log()), "closed 1 of 2 tab(s), left 1 open for agents that go on");
});

for (const [mode, options] of [["", {}], [" with the extension only", EXTENSION_ONLY]]) {
  test(`a shared daemon that ends${mode} leaves the pages of its clients, who go on`, async (t) => {
    const s = await safariFor(t, { http: true, ...options });
    const receipt = await s.open("a", await s.client());
    await s.quit();
    assert.ok(s.isOpen(receipt));
    assert.strictEqual(cleanupLine(s.log()), "closed 0 of 1 tab(s), left 1 open for agents that go on");
  });
}

test("a client of the daemon that ends closes its pages, but neither one that another client works in nor one it asked the person about", async (t) => {
  const s = await safariFor(t, { http: true });
  const [one, two] = [await s.client(), await s.client()];
  const [shared, asked, own] = [await s.open("a", one), await s.open("b", one), await s.open("c", one)];
  assert.match((await s.call("safari_read_page", { receipt: shared }, two)).text, /Words of a/);
  await s.asks(asked, one);
  await one.transport.terminateSession();
  await sleep(700);
  assert.deepStrictEqual([shared, asked, own].map(s.isOpen), [true, true, false]);
  assert.match((await s.call("safari_read_page", { receipt: shared }, two)).text, /Words of a/, "the other one goes on there");
  await two.transport.terminateSession();
  await sleep(700);
  assert.deepStrictEqual([shared, asked].map(s.isOpen), [false, true], "it closes with the one that worked in it last");
});
