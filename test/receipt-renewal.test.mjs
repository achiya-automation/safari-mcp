#!/usr/bin/env node
/**
 * A tab that its page took to another site keeps the receipt it was opened with.
 *
 * A receipt is bound to the site its tab showed when it was issued. A redirect, a login page or a followed link ended it,
 * and the agent needed two more calls, or a new tab, for every one of them. The server renews it by itself now. Reads,
 * waits, closing and the first command after opening are repeated on the spot. Any other action was meant for the page the
 * agent last saw, so it is not repeated on another site: the error says that nothing ran, where the tab is, and that the
 * same receipt works again.
 *
 * Run:  node --test test/receipt-renewal.test.mjs
 */
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { sleep, startSafari } from "./fake-extension.mjs";

const SHOP = "https://shop.test/basket";
const LOGIN = "https://login.test/sso";
const BANK = "https://bank.test/";
const POST = "https://post.test/way"; // sends its visitors on to LOGIN
const posted = (what) => ({ tag: "BUTTON", text: what, click: (tab, safari) => { safari.effects.push(`${what} on ${tab.url}`); } });
const SITES = {
  [SHOP]: { title: "Shop", text: "Your basket", elements: { "#go": posted("Go"), "#signin": { tag: "A", text: "Sign in", href: LOGIN } } },
  [LOGIN]: { title: "Login", text: "Who are you?", elements: { "#go": posted("Go"), "#name": { tag: "INPUT", text: "" } } },
  [BANK]: { title: "Bank", text: "Your money", elements: { "#go": posted("Go") } },
  [POST]: { title: "Post", redirect: LOGIN },
  "https://slow.test/": { title: "Slow", redirect: LOGIN, loadMs: 700 },
};
const MOVED = `The tab moved from https://shop.test to ${LOGIN} since your last call (a redirect or a login page).`;
const NOT_RUN = `Tab safety: nothing ran. ${MOVED} Your receipt works again; repeat the call if that is the page you mean.`;
const NOTE = `The tab had moved from https://shop.test to ${LOGIN}, so this call ran there; its receipt still works.`;

const open = async (s, url, by) => {
  const reply = await s.call("safari_new_tab", { url }, by);
  assert.equal(reply.isError, false, reply.text);
  return JSON.parse(reply.text).receipt;
};
/** A tab whose page the agent has read, and which then went to another site by itself. */
const moved = async (s, to = LOGIN) => {
  const receipt = await open(s, SHOP);
  assert.match((await s.call("safari_read_page", { receipt })).text, /Your basket/);
  const tab = s.safari.opened.at(-1);
  s.safari.load(tab, to);
  s.safari.commands.length = 0;
  s.safari.effects.length = 0;
  return { receipt, tab };
};
const fine = (reply) => { assert.equal(reply.isError, false, reply.text); return reply; };
const renewals = (s) => s.safari.sent("get_tab_receipt").length;

for (const [mode, options] of [["with a profile", { profile: "Automation" }], ["without a profile", {}]]) {
  describe(mode, () => {
    let s;
    before(async () => { s = await startSafari({ ...options, sites: SITES, env: { MCP_MAX_TABS: "40" } }); });
    after(() => s?.close());

    test("a read is repeated where the tab is now, and says once that it moved", async () => {
      const { receipt } = await moved(s);
      const read = fine(await s.call("safari_read_page", { receipt }));
      assert.match(read.text, /Who are you\?/);
      assert.deepEqual(read.texts.slice(1), [NOTE], "the answer comes first and alone");
      assert.equal(renewals(s), 1);
      const again = fine(await s.call("safari_snapshot", { receipt }));
      assert.deepEqual([again.texts.length, renewals(s)], [1, 1], "the receipt is renewed once, and it is said once");
    });

    test("a snapshot, a picture and a wait are repeated too", async () => {
      for (const [name, args, expected] of [
        ["safari_snapshot", {}, /Login/],
        ["safari_wait_for", { text: "Who are you?" }, /^Found text: Who are you\?$/],
        ["safari_get_element", { selector: "#name" }, /INPUT/],
      ]) {
        const { receipt, tab } = await moved(s);
        const reply = await s.call(name, { receipt, ...args });
        assert.match(fine(reply).text, expected, name);
        assert.deepEqual(reply.texts.slice(1), [NOTE], name);
        assert.equal(tab.url, LOGIN);
      }
      const { receipt } = await moved(s);
      const shot = fine(await s.call("safari_screenshot", { receipt }));
      assert.deepEqual([shot.images.length, shot.texts], [1, [NOTE]]);
    });

    test("closing works wherever the tab went", async () => {
      const { receipt, tab } = await moved(s);
      const closed = fine(await s.call("safari_close_tab", { receipt }));
      assert.deepEqual(closed.texts, ["Tab closed"]);
      assert.equal(s.safari.tabs.includes(tab), false);
    });

    test("an action is not repeated on another site, and the same receipt works when it is sent again", async () => {
      const { receipt } = await moved(s);
      const click = await s.call("safari_click", { receipt, selector: "#go" });
      assert.deepEqual([click.isError, click.text], [true, NOT_RUN]);
      assert.deepEqual(s.safari.effects, [], "nothing ran");
      fine(await s.call("safari_click", { receipt, selector: "#go" }));
      assert.deepEqual(s.safari.effects, [`Go on ${LOGIN}`]);
    });

    test("nor is a script, a fill, a reload, or a page tool that writes or reads what the person's browser keeps", async () => {
      for (const [name, args] of [
        ["safari_evaluate", { script: "__post('sent')" }],
        ["safari_fill", { selector: "#name", value: "me" }],
        ["safari_set_local_storage", { key: "a", value: "b" }],
        ["safari_local_storage", { key: "a" }],
        ["safari_reload", {}],
      ]) {
        const { receipt, tab } = await moved(s);
        const reply = await s.call(name, { receipt, ...args });
        assert.deepEqual([reply.isError, reply.text], [true, NOT_RUN], name);
        assert.deepEqual([s.safari.effects, s.safari.element(tab, "#name").value, s.safari.storage.get("https://login.test")?.size ?? 0], [[], undefined, 0], name);
        fine(await s.call(name, { receipt, ...args }));
        delete s.safari.sites[LOGIN].elements["#name"].value;
        s.safari.storage.clear();
      }
    });

    test("the first command after opening an address that sends the tab on runs where it arrived, once", async () => {
      s.safari.effects.length = 0;
      const click = fine(await s.call("safari_click", { receipt: await open(s, POST), selector: "#go" }));
      assert.deepEqual([click.texts.length, s.safari.effects], [2, [`Go on ${LOGIN}`]]);
      const script = fine(await s.call("safari_evaluate", { receipt: await open(s, POST), script: "return location.href" }));
      assert.deepEqual(script.texts, [LOGIN, `The tab had moved from https://post.test to ${LOGIN}, so this call ran there; its receipt still works.`]);
      const stored = fine(await s.call("safari_set_local_storage", { receipt: await open(s, POST), key: "a", value: "b" }));
      assert.equal(stored.texts.length, 2);
    });

    test("it is still the first command while the page is on its way: a wait in between tells nothing about it", async () => {
      s.safari.effects.length = 0;
      const receipt = await open(s, "https://slow.test/");
      fine(await s.call("safari_wait", { ms: 50 }));
      // The click looks for its button while the page loads, and the tab moves on in the middle of that.
      fine(await s.call("safari_click", { receipt, selector: "#go" }));
      assert.deepEqual(s.safari.effects, [`Go on ${LOGIN}`]);
    });

    test("so does the first command after a navigation, and after a link that was followed", async () => {
      const receipt = await open(s, SHOP);
      fine(await s.call("safari_read_page", { receipt }));
      fine(await s.call("safari_navigate", { receipt, url: BANK }));
      s.safari.load(s.safari.opened.at(-1), LOGIN); // a script of the page sends the tab on after it loaded
      s.safari.effects.length = 0;
      fine(await s.call("safari_click", { receipt, selector: "#go" }));
      assert.deepEqual(s.safari.effects, [`Go on ${LOGIN}`]);

      const shop = await open(s, SHOP);
      fine(await s.call("safari_read_page", { receipt: shop }));
      assert.match(fine(await s.call("safari_click", { receipt: shop, selector: "#signin" })).text, /^Navigated to: https:\/\/login\.test\/sso$/);
      fine(await s.call("safari_fill", { receipt: shop, selector: "#name", value: "me" }));
      delete s.safari.sites[LOGIN].elements["#name"].value;
    });

    test("only the first: once the agent has seen the page, an action on it is not repeated elsewhere", async () => {
      const receipt = await open(s, POST);
      fine(await s.call("safari_click", { receipt, selector: "#go" }));
      s.safari.load(s.safari.opened.at(-1), BANK);
      s.safari.effects.length = 0;
      const reply = await s.call("safari_click", { receipt, selector: "#go" });
      assert.match(reply.text, /^Tab safety: nothing ran\. The tab moved from https:\/\/login\.test to https:\/\/bank\.test\/ since/);
      assert.deepEqual(s.safari.effects, []);
    });

    test("a navigation of a tab that moved goes ahead, and its receipt follows", async () => {
      const { receipt, tab } = await moved(s);
      const reply = fine(await s.call("safari_navigate", { receipt, url: BANK }));
      assert.deepEqual([JSON.parse(reply.text).title, reply.texts.length, tab.url], ["Bank", 1, BANK]);
      fine(await s.call("safari_click", { receipt, selector: "#go" }));
      assert.equal(s.safari.effects.at(-1), `Go on ${BANK}`);
    });

    test("two calls at once on one tab that moved: both are answered, and it is renewed once", async () => {
      const { receipt } = await moved(s);
      const [read, snapshot] = await Promise.all([s.call("safari_read_page", { receipt }), s.call("safari_snapshot", { receipt })]);
      assert.match(fine(read).text, /Who are you\?/);
      assert.match(fine(snapshot).text, /Login/);
      assert.equal(renewals(s), 1);
    });

    test("the tab moves on again and again: it is followed, and a tab that never rests is said to", async () => {
      const { receipt, tab } = await moved(s);
      s.safari.before = (type) => { if (type === "get_tab_receipt" && tab.url === LOGIN) setImmediate(() => s.safari.load(tab, BANK)); };
      try {
        assert.match(fine(await s.call("safari_read_page", { receipt })).text, /Your money/);
        s.safari.before = (type) => { if (type === "get_tab_receipt") setImmediate(() => s.safari.load(tab, tab.url === LOGIN ? BANK : LOGIN)); };
        s.safari.load(tab, SHOP);
        const reply = await s.call("safari_read_page", { receipt });
        assert.equal(reply.isError, true);
        assert.match(reply.text, /^Tab safety: nothing ran\. The tab keeps moving from one site to the next \(now https:\/\/(bank|login)\.test\S*\)\. Wait for the page with safari_wait_for, then repeat the call\.$/);
      } finally {
        s.safari.before = null;
      }
    });

    // Such a wait is made of pieces, and each piece renewed the receipt for the site it began on. The last step of a
    // sign-in falls into the last piece as often as not: the next action was refused on the very page the wait had found.
    test("a wait goes along over every site of a sign-in, and the next action runs where it ended", async () => {
      for (const [sites, end, words, texts] of [[1, SHOP, "Your basket", 1], [1, BANK, "Your money", 2], [7, SHOP, "Your basket", 1]]) {
        const { receipt, tab } = await moved(s);
        let seen = 0;
        s.safari._get_tab_receipt = (...asked) => {
          const reply = s.safari.constructor.prototype._get_tab_receipt.apply(s.safari, asked);
          if (++seen < sites) s.safari.load(tab, tab.url === LOGIN ? BANK : LOGIN); // it has gone on before the server hears of its receipt
          else {
            delete s.safari._get_tab_receipt;
            setTimeout(() => s.safari.load(tab, end), 300);
          }
          return reply;
        };
        const wait = fine(await s.call("safari_wait_for", { receipt, text: words, timeout: 20_000 }));
        assert.match(wait.text, new RegExp(`^Found text: ${words}$`));
        assert.deepEqual(wait.texts.slice(1), texts === 1 ? [] : [`The tab had moved from https://shop.test to ${end}, so this call ran there; its receipt still works.`]);
        const click = fine(await s.call("safari_click", { receipt, selector: "#go" }));
        assert.deepEqual([click.texts.length, s.safari.effects], [1, [`Go on ${end}`]]);
      }
    });

    test("what an agent sent in one go with such a wait is answered with it, and never runs on a page in between", async () => {
      const receipt = await open(s, SHOP);
      const tab = s.safari.opened.at(-1);
      s.safari.effects.length = 0;
      const began = Date.now();
      const wait = s.call("safari_wait_for", { receipt, text: "Your money", timeout: 20_000 });
      const click = s.call("safari_click", { receipt, selector: "#go" });
      for (const [after, to] of [[200, LOGIN], [500, BANK]]) setTimeout(() => s.safari.load(tab, to), after);
      assert.match(fine(await wait).text, /^Found text: Your money$/);
      const { isError, text } = await click;
      assert.ok(Date.now() - began < 10_000, "neither waits for the other");
      if (isError) assert.match(text, /nothing ran\./i);
      assert.deepEqual(s.safari.effects, isError ? [] : [`Go on ${BANK}`]);
      fine(await s.call("safari_click", { receipt, selector: "#go" }));
      assert.equal(s.safari.effects.at(-1), `Go on ${BANK}`);
    });

    test("a tab that left the web, and a renewal that failed, say what to do", async () => {
      const gone = await moved(s, "about:blank");
      const left = await s.call("safari_read_page", { receipt: gone.receipt });
      assert.deepEqual([left.isError, left.text], [true, "Tab safety: nothing ran. The tab is on a page without a web address now, where no tool can reach it. Open the address again with safari_new_tab."]);

      const { receipt } = await moved(s);
      s.safari.before = (type) => { if (type === "get_tab_receipt") throw new Error("storage is full"); };
      const failed = await s.call("safari_read_page", { receipt });
      s.safari.before = null;
      assert.deepEqual([failed.isError, failed.text], [true, "Tab safety: nothing ran. The tab moved from https://shop.test to another site since your last call, and its receipt could not be renewed just now (storage is full). Repeat the call."]);
      assert.match(fine(await s.call("safari_read_page", { receipt })).text, /Who are you\?/);
    });

    test("a receipt that nobody issued is refused in the extension's words, and nothing is renewed", async () => {
      await open(s, SHOP);
      s.safari.commands.length = 0;
      const reply = await s.call("safari_read_page", { receipt: "Receipt_forged0000000000000000" });
      assert.equal(reply.isError, true);
      assert.match(reply.text, /^Tab safety: this extension has no record of that receipt/);
      assert.equal(renewals(s), 0);
    });

    test("AppleScript touched nothing", () => assert.deepEqual(s.called().filter((name) => name === "osascript"), []));
  });
}

test("an older extension that holds close_tab to the receipt's site: the tab is closed all the same", async () => {
  const s = await startSafari({ profile: "Automation", sites: SITES, oldClose: true });
  try {
    const { receipt, tab } = await moved(s);
    assert.deepEqual(fine(await s.call("safari_close_tab", { receipt })).texts, ["Tab closed"]);
    assert.equal(s.safari.tabs.includes(tab), false);
  } finally {
    await s.close();
  }
});

test("two sessions of one server: a receipt that one of them had renewed works in the other", async () => {
  const s = await startSafari({ http: true, profile: "Automation", sites: SITES });
  try {
    const other = await s.client();
    const { receipt } = await moved(s);
    const [mine, theirs] = await Promise.all([s.call("safari_read_page", { receipt }), s.call("safari_read_page", { receipt }, other)]);
    for (const reply of [mine, theirs]) assert.match(fine(reply).text, /Who are you\?/);
    assert.equal(renewals(s), 1);
    // The other session read the page, so for it, too, the tab is no longer a new one.
    s.safari.load(s.safari.opened.at(-1), BANK);
    assert.match((await s.call("safari_click", { receipt, selector: "#go" }, other)).text, /^Tab safety: nothing ran\./);
    fine(await s.call("safari_click", { receipt, selector: "#go" }));
  } finally {
    await s.close();
  }
});

describe("a tab that was closed", () => {
  let s;
  before(async () => { s = await startSafari({ profile: "Automation", sites: SITES, env: { MCP_MAX_TABS: "2" } }); });
  after(() => s?.close());

  test("by the limit of tabs: the next call on it says so, and closing it is not an error", async () => {
    const first = await open(s, SHOP);
    await open(s, BANK);
    await open(s, LOGIN); // the third closes the first
    const reply = await s.call("safari_read_page", { receipt: first });
    assert.deepEqual([reply.isError, reply.text], [true, "Tab safety: nothing ran. That tab was closed less than a minute ago (a session keeps 2 tabs, and it was your oldest). Open the address again with safari_new_tab."]);
    const closed = await s.call("safari_close_tab", { receipt: first });
    assert.deepEqual([closed.isError, closed.text], [false, "That tab was closed already, less than a minute ago (a session keeps 2 tabs, and it was your oldest)."]);
  });

  test("by a call: so does the next one, also on a page tool", async () => {
    const receipt = await open(s, SHOP);
    fine(await s.call("safari_close_tab", { receipt }));
    for (const name of ["safari_read_page", "safari_extract_meta", "safari_click"]) {
      const reply = await s.call(name, { receipt, ...(name === "safari_click" ? { selector: "#go" } : {}) });
      assert.deepEqual([reply.isError, reply.text], [true, "Tab safety: nothing ran. That tab was closed less than a minute ago (with safari_close_tab). Open the address again with safari_new_tab."], name);
    }
  });

  test("a tab the person closed is still refused in the extension's words", async () => {
    const receipt = await open(s, SHOP);
    s.safari.tabs.pop();
    assert.match((await s.call("safari_read_page", { receipt })).text, /^Tab safety: the receipt's tab is closed\. Open a new one with safari_new_tab\.$/);
    await sleep(0);
  });
});
