#!/usr/bin/env node
/**
 * A call can name its tab, whichever tool it calls, and a name nobody can read is not taken for "the current one".
 *
 * Thirteen tools had no `receipt` parameter. The MCP SDK drops an argument that a schema does not list, so a call that
 * named its tab was served in the session's current tab, and nobody heard about it. A receipt that was cut short, or the
 * "<receipt>" of an example, met the same end at every other tool. Eight of the thirteen work on no tab at all.
 *
 * Run:  node --test test/registry.test.mjs
 */
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { ACTS_ON_NO_TAB, withReceipt } from "../src/registry.js";
import { startSafari } from "./fake-extension.mjs";

test("a tool without a receipt gets one, which picks the tab before the tool runs", async () => {
  const seen = [];
  const add = (name, shape) => withReceipt(name, ["About it", shape, async (args) => { seen.push(args); return "done"; }], {
    param: "the parameter", useTab: (receipt) => { seen.push(`use ${receipt}`); },
  });
  const [description, shape, handler] = add("safari_resize", { width: "w" });
  assert.deepEqual([description, shape], ["About it", { width: "w", receipt: "the parameter" }]);
  assert.equal(await handler({ width: 800, receipt: "mine" }), "done");
  assert.deepEqual(seen.splice(0), ["use mine", { width: 800 }]);
  await handler({ width: 800 });
  await handler();
  assert.deepEqual(seen.splice(0), [{ width: 800 }, {}], "without a receipt, the session's current tab");

  const own = add("safari_click", { receipt: "its own" });
  assert.deepEqual(own[1], { receipt: "its own" });
  await own[2]({ receipt: "mine" });
  assert.deepEqual(seen.splice(0), [{ receipt: "mine" }], "a tool with its own parameter does its own work with it");
  assert.deepEqual(add("safari_doctor", {})[1], {}, "and a tool that works on no tab needs none");
});

const SHOP = "https://shop.test/basket";
const NEWS = "https://news.test/today";
const LOGIN = "https://login.test/sso";
const go = { tag: "BUTTON", text: "Go", click: (tab, safari) => { safari.effects.push(`Go on ${tab.url}`); } };
const SITES = {
  [SHOP]: { title: "Shop", text: "Your basket", elements: { "#go": go } },
  [NEWS]: { title: "News", text: "Today", elements: { "#go": go } },
  [LOGIN]: { title: "Login", text: "Who are you?", elements: { "#go": go } },
};

for (const [mode, options] of [["with a profile", { profile: "Automation" }], ["without a profile", {}]]) {
  describe(mode, () => {
    let s;
    let shop; // the session's current tab is the one opened after it
    const open = async (url) => JSON.parse((await s.call("safari_new_tab", { url })).text).receipt;
    before(async () => {
      s = await startSafari({ ...options, sites: SITES });
      shop = await open(SHOP);
      await open(NEWS);
    });
    after(() => s?.close());

    test("every tool takes a receipt, except those that work on no tab", async () => {
      const without = (await s.tools()).filter((tool) => !tool.inputSchema.properties?.receipt).map((tool) => tool.name);
      // safari_run_script hands its own to its steps, and safari_ask_person asks about the page that it names.
      const named = ["safari_run_script", "safari_ask_person"];
      assert.deepEqual(without.sort(), [...ACTS_ON_NO_TAB].filter((name) => !named.includes(name)).sort());
    });

    test("waiting for a new tab with a receipt looks from the tab it names", async () => {
      assert.match((await s.call("safari_read_page")).text, /Today/);
      await s.call("safari_wait_for_new_tab", { receipt: shop, timeout: 600 });
      assert.match((await s.call("safari_read_page")).text, /Your basket/, "the named tab is the current one from here on");
      await s.call("safari_switch_tab", { index: 3 });
      assert.match((await s.call("safari_read_page")).text, /Today/);
    });

    test("a receipt that is not whole is refused, and nothing happens in the current tab", async () => {
      const refused = "Tab safety: nothing ran. This is not a whole receipt. Pass it exactly as safari_new_tab returned it, " +
        "or leave it out to use this session's current tab.";
      s.safari.commands.length = 0;
      for (const receipt of [shop.slice(0, 20), "<receipt>", ` ${shop}`, `"${shop}"`]) {
        for (const [name, args] of [["safari_click", { selector: "#go" }], ["safari_read_page", {}], ["safari_close_tab", {}], ["safari_save_pdf", { path: "/tmp/page.pdf" }]]) {
          const reply = await s.call(name, { ...args, receipt });
          assert.deepEqual([reply.isError, reply.text], [true, refused], `${name} with ${receipt.slice(0, 9)}`);
        }
      }
      assert.deepEqual([s.safari.commands, s.safari.effects], [[], []]);
      assert.equal((await s.call("safari_read_page", { receipt: "" })).isError, false, "an empty one is one left out");
    });

    test("a real click in a tab that went to another site is refused with what happened, however often it looks for the tab", async () => {
      const receipt = await open(SHOP);
      await s.call("safari_read_page", { receipt });
      s.safari.load(s.safari.opened.at(-1), LOGIN);
      s.safari.commands.length = 0;
      const click = await s.call("safari_native_click", { receipt, selector: "#go" });
      assert.equal(click.isError, true);
      assert.equal(click.text, `Tab safety: nothing ran. The tab moved from https://shop.test to ${LOGIN} since your last call ` +
        "(a redirect or a login page). Your receipt works again; repeat the call if that is the page you mean.");
      assert.equal(s.safari.sent("evaluate").length, 1, "the renewed receipt is for the next call, not for this one");
      assert.match((await s.call("safari_read_page", { receipt })).text, /Who are you/);
    });

    test("real keys are not pressed in a tab that went to another site, and the next call finds its window", async () => {
      const receipt = await open(SHOP);
      await s.call("safari_read_page", { receipt });
      s.safari.load(s.safari.opened.at(-1), LOGIN);
      s.safari.commands.length = 0;
      const keys = await s.call("safari_native_keyboard", { receipt, key: "a" });
      assert.equal(keys.isError, true);
      assert.equal(keys.text, `Tab safety: nothing ran. The tab moved from https://shop.test to ${LOGIN} since your last call ` +
        "(a redirect or a login page). Your receipt works again; repeat the call if that is the page you mean.");
      assert.equal(s.safari.sent("get_tab_locus").length, 1, "the renewed receipt is for the next call, not for this one");
      const again = await s.call("safari_native_keyboard", { receipt, key: "a" });
      assert.doesNotMatch(again.text, /Tab safety/);
      assert.equal(s.safari.sent("get_tab_locus").length, 2);
    });

    test("a tool that may follow its tab goes on where it is", async () => {
      const receipt = await open(SHOP);
      await s.call("safari_read_page", { receipt });
      s.safari.load(s.safari.opened.at(-1), LOGIN);
      s.safari.commands.length = 0;
      await s.call("safari_save_pdf", { receipt, path: "/tmp/page.pdf" }); // there is no window here to draw it in
      const asked = s.safari.commands.filter(({ type }) => type !== "get_tab_receipt");
      assert.ok(asked.length >= 2);
      assert.equal(asked[0].payload.receipt, receipt);
      assert.notEqual(asked[1].payload.receipt, receipt, "the second time with the renewed receipt");
    });
  });
}
