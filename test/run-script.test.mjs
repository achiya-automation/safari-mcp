#!/usr/bin/env node
/**
 * safari_run_script: one call that opens a page, does several things there, and leaves nothing behind.
 *
 * A simple look at a page took four calls or more: open a tab, wait, read, close it. A call that failed on the way left
 * its tab open, and a redirect ended its receipt. These tests call the whole server through a real MCP client.
 *
 * Run:  node --test test/run-script.test.mjs
 */
import assert from "node:assert/strict";
import { after, before, beforeEach, describe, test } from "node:test";
import { sleep, startSafari } from "./fake-extension.mjs";

const SHOP = "https://shop.test/basket";
const NEWS = "https://news.test/today";
const LOGIN = "https://login.test/sso";
const OLD = "https://old.test/start";
const CODE = "https://code.test/repo";
const LATE = "https://late.test/app";

const says = (what) => ({ tag: "BUTTON", text: what, click: (tab, safari) => { safari.effects.push(`${what} on ${tab.url}`); } });
const sites = () => ({
  [SHOP]: {
    title: "Shop", text: "Your basket", vars: { total: 42 },
    elements: {
      "#buy": says("Buy"), "#mail": { tag: "INPUT", value: "" }, "#size": { tag: "SELECT", options: ["Small", "Large"], value: "Small" },
      "#leave": { tag: "BUTTON", text: "Leave", click: (tab, safari) => { safari.load(tab, LOGIN); } },
      "#sign-in": { tag: "BUTTON", text: "Sign in", popup: LOGIN },
      "#sso": { tag: "BUTTON", text: "Company sign-in", popup: OLD },
    },
  },
  [NEWS]: { title: "News", text: "Today", elements: { "#buy": says("Buy") } },
  [LOGIN]: { title: "Login", text: "Who are you?", elements: { "#buy": says("Buy") } },
  [OLD]: { redirect: LOGIN, loadMs: 150 },
  [CODE]: { title: "Code", text: "A repository", refuses: "scripts" },
  [LATE]: { title: "Late", text: "All here", loadMs: 400 },
});
const page = (reply) => JSON.parse(reply.text);
const run = (s, args, ...more) => s.call("safari_run_script", args, ...more);

for (const [mode, options] of [["with a profile", { profile: "Automation" }], ["without a profile", {}]]) {
  describe(mode, () => {
    let s;
    before(async () => { s = await startSafari({ ...options, sites: sites() }); });
    after(() => s?.close());
    beforeEach(() => {
      s.safari.commands.length = 0;
      s.safari.effects.length = 0;
      s.safari.before = null;
    });
    const open = async (url) => page(await s.call("safari_new_tab", { url })).receipt;
    const close = async (receipt) => { assert.equal((await s.call("safari_close_tab", { receipt })).text, "Tab closed"); };

    test("an address is enough: the page is read, and its tab is gone", async () => {
      const reply = await run(s, { url: SHOP });
      assert.deepEqual(page(reply), { title: "Shop", url: SHOP, text: "Your basket" });
      assert.deepEqual([reply.isError, reply.content.length], [false, 1]);
      assert.deepEqual(s.safari.commands.map((command) => command.type), ["new_tab", "evaluate", "read_page", "close_tab"]);
      assert.equal(s.safari.opened.length, 0);
      assert.deepEqual(page(await run(s, { url: SHOP, steps: [] })), page(reply), "an empty list of steps is one left out");
    });

    test("what the steps read comes back in their order, the picture too, and the clicks between them say nothing", async () => {
      const reply = await run(s, { url: SHOP, steps: [
        { do: "read" }, { do: "click", selector: "#buy" }, { do: "shot" }, { do: "eval", js: "return document.title" }, { do: "see", find: "buy" },
      ] });
      assert.deepEqual(reply.content.map((block) => block.type), ["text", "image", "text", "text"]);
      assert.equal(reply.texts[1], "Shop");
      assert.match(reply.texts[2], /^1 line contains "buy":\n<button ref="\w+">Buy<\/button>$/);
      assert.deepEqual(s.safari.effects, [`Buy on ${SHOP}`]);
      const all = await run(s, { url: SHOP, steps: [{ do: "click", selector: "#buy" }, { do: "wait", ms: 1 }, { do: "fill", selector: "#mail", value: "x" }], return: "all" });
      assert.deepEqual(all.texts.map((line) => line.replace(/[\d.]+ s$/, "a moment")), ["click: Clicked: BUTTON", "wait: done after a moment", "fill: Filled: INPUT"]);
      assert.equal((await run(s, { url: SHOP, steps: [{ do: "click", selector: "#buy" }, { do: "click", selector: "#buy" }] })).text, "2 steps ran.");
    });

    test("the steps begin when the page is there, and an address that leads on to another site is followed", async () => {
      assert.equal(page(await run(s, { url: LATE })).text, "All here");
      const reply = await run(s, { url: OLD, steps: [{ do: "read" }, { do: "click", selector: "#buy" }] });
      assert.equal(page(reply).url, LOGIN);
      assert.equal(reply.texts[1], `That address led on to ${LOGIN}.`);
      assert.deepEqual(s.safari.effects, [`Buy on ${LOGIN}`]);
      assert.equal(s.safari.opened.length, 0);
    });

    test("a page that sends its tab away in the middle: a read goes on there and says so, a click does not", async () => {
      const read = await run(s, { url: SHOP, steps: [{ do: "read" }, { do: "click", selector: "#leave" }, { do: "read" }] });
      assert.deepEqual([JSON.parse(read.texts[0]).url, JSON.parse(read.texts[1]).url], [SHOP, LOGIN]);
      assert.equal(read.texts[2], `The tab had moved from https://shop.test to ${LOGIN}, so this call ran there.`);

      const click = await run(s, { url: SHOP, steps: [{ do: "read" }, { do: "click", selector: "#leave" }, { do: "click", selector: "#buy" }] });
      assert.equal(click.isError, true);
      const [said, title, ...rest] = click.text.split("\n\n");
      assert.equal(said, `Step 3 of 3 (click): Tab safety: nothing ran. The tab moved from https://shop.test to ${LOGIN} since your last call ` +
        "(a redirect or a login page). Steps 1 and 2 ran. The tab was closed.");
      assert.deepEqual([title, JSON.parse(rest[0]).text], ["What was read before that:", "Your basket"], "in one block: a client may show only the first");
      assert.deepEqual([click.content.length, s.safari.effects, s.safari.opened.length], [1, [], 0]);
    });

    test("a wait follows the tab, and what it waited for is what the next click is meant for", async () => {
      const reply = await run(s, { url: SHOP, steps: [
        { do: "read" }, { do: "click", selector: "#leave" }, { do: "wait", js: "document.title === 'Login'" }, { do: "click", selector: "#buy" },
      ] });
      assert.deepEqual([reply.isError, s.safari.effects], [false, [`Buy on ${LOGIN}`]]);
      assert.equal(reply.texts[1], `The tab had moved from https://shop.test to ${LOGIN}.`);
      for (const wait of [{ url: "login.test" }, { text: "Who are" }, { selector: "#buy" }]) {
        const { isError, text } = await run(s, { url: SHOP, steps: [{ do: "click", selector: "#leave" }, { do: "wait", ...wait }] });
        assert.deepEqual([isError, text.split(".")[0]], [false, "2 steps ran"], JSON.stringify(wait));
      }
    });

    test("a script returns and awaits, a wait hands over what its script gave, and the page's own variables are there", async () => {
      const reply = await run(s, { url: SHOP, steps: [
        { do: "eval", js: "const half = await Promise.resolve(total / 2); return { half }" },
        { do: "evaluate", script: "setTimeout(() => { window.done = 'all 3 saved' }, 200); return 'started'" },
        { do: "wait", js: "window.done" },
        { do: "wait", js: "document.title === 'Shop'" },
      ] });
      assert.deepEqual([JSON.parse(reply.texts[0]), ...reply.texts.slice(1)], [{ half: 21 }, "started", "all 3 saved"]);
    });

    test("a wait goes on when the extension restarts in the middle of it, and a script of the agent is never run twice", async () => {
      for (const wait of [{ js: "document.title === 'Shop'" }, { url: "basket" }]) {
        let asked = 0;
        s.safari.before = async (type) => { if (type === "evaluate" && ++asked === 2) await s.restart(); }; // the first looks how far the page is
        assert.equal((await run(s, { url: SHOP, steps: [{ do: "wait", ...wait }] })).text, "1 step ran.", JSON.stringify(wait));
        assert.equal(asked, 3);
      }
      s.safari.before = async (type) => { if (type === "evaluate" && s.safari.sent(type).length === 2) await s.restart(); };
      s.safari.commands.length = 0;
      const reply = await run(s, { url: SHOP, steps: [{ do: "eval", js: "__post('order')" }] });
      assert.match(reply.text, /^Step 1 of 1 \(eval\): .*may have run/);
      assert.equal(s.safari.sent("evaluate").length, 2);
    });

    test("a site that refuses scripts is read, run beside, and waited for like any other", async () => {
      const reply = await run(s, { url: CODE, steps: [{ do: "read" }, { do: "eval", js: "return document.title" }, { do: "wait", js: "document.title" }] });
      assert.deepEqual([reply.isError, page(reply).text, reply.texts[1], reply.texts[3]], [false, "A repository", "Code", "Code"]);
      assert.match(reply.texts[2], /^This site refuses scripts/);
      const missed = await run(s, { url: CODE, steps: [{ do: "wait", js: "window.repo", timeout: 300 }] });
      assert.match(missed.text, /^Step 1 of 1 \(wait\): The script gave nothing true in \S+ s\. The tab is on https:\/\/code\.test\/repo\. This site refuses scripts, .*\. The tab was closed\.$/);
    });

    test("a script that throws ends the call: what ran before it and what did not run is said, and the tab is closed", async () => {
      const reply = await run(s, { url: SHOP, steps: [{ do: "eval", js: "return total" }, { do: "eval", js: "missing.map(String)" }, { do: "click", selector: "#buy" }] });
      assert.equal(reply.isError, true);
      assert.match(reply.text, /^Step 2 of 3 \(eval\): The script threw: .*missing.* Step 1 ran; step 3 did not\. The tab was closed\.\n\nWhat was read before that:\n\n42$/);
      assert.deepEqual([s.safari.effects, s.safari.opened.length], [[], 0]);
    });

    test("a tool that finds nothing to act on, or is refused, ends the call as well", async () => {
      const missing = await run(s, { url: SHOP, steps: [{ do: "click", selector: "#nope", timeout: 0 }, { do: "read" }] });
      assert.match(missing.text, /^Step 1 of 2 \(click\): Element not found: #nope.*\. Step 2 did not run\. The tab was closed\.$/);
      const size = (value) => run(s, { url: SHOP, steps: [{ do: "select_option", selector: "#size", value }, { do: "click", selector: "#buy" }] });
      assert.equal((await size("Huge")).text, 'Step 1 of 2 (select_option): Nothing was chosen: this list has no "Huge". It has: Small | Large. Step 2 did not run. The tab was closed.');
      assert.deepEqual(s.safari.effects, [], "a form is not sent with a choice nobody made");
      assert.equal((await size("Large")).isError, false);
      s.safari.effects.length = 0;
      s.safari.before = (type) => { if (type === "click") throw new Error("Tab safety: nothing is clicked here"); };
      const refused = await run(s, { url: SHOP, steps: [{ do: "read" }, { do: "click", selector: "#buy" }, { do: "read" }] });
      assert.match(refused.text, /^Step 2 of 3 \(click\): Tab safety: nothing is clicked here\. Step 1 ran; step 3 did not\. The tab was closed\.\n\n/);
      assert.deepEqual([refused.isError, s.safari.effects, s.safari.opened.length], [true, [], 0]);
    });

    test("three pictures are the most, and a fourth is refused before a tab opens", async () => {
      const shots = (count) => Array.from({ length: count }, () => ({ do: "shot" }));
      assert.equal((await run(s, { url: SHOP, steps: shots(3) })).images.length, 3);
      s.safari.commands.length = 0;
      const refused = await run(s, { url: SHOP, steps: shots(4) });
      assert.equal(refused.text, "Nothing ran. One call returns at most 3 pictures. Take the others in a second call.");
      assert.deepEqual([refused.isError, s.safari.commands], [true, []]);
    });

    test("a slip in any step is told before the first one runs", async () => {
      const slip = async (args) => {
        const reply = await run(s, args);
        assert.equal(reply.isError, true, JSON.stringify(args));
        assert.match(reply.text, /^Nothing ran\. /);
        return reply.text.replace("Nothing ran. ", "");
      };
      const last = (step) => slip({ url: SHOP, steps: [{ do: "click", selector: "#buy" }, step] });
      assert.equal(await last({ do: "clik", selector: "#buy" }), 'Step 2 (clik) names no action there is. {do:"help"} lists them all.');
      assert.equal(await last({ selector: "#buy" }), 'Step 2 names no action there is. {do:"help"} lists them all.');
      assert.equal(await last({ do: "hover", selecter: "#buy" }), 'Step 2 (hover) has no parameter "selecter". It takes: ref, selector, x, y.');
      assert.equal(await last({ do: "fill", selector: "#mail" }), 'Step 2 (fill) needs "value".');
      assert.match(await last({ do: "wait", ms: "soon" }), /^Step 2 \(wait\) cannot take that "ms"\. .*\.$/);
      assert.equal(await last({ do: "wait", text: "a", selector: "b" }), "Step 2 (wait) waits for one thing: text, selector, js, url or ms.");
      assert.equal(await last({ do: "run_script", steps: [] }), "Step 2 (run_script) cannot be run_script itself. Put its steps in this list.");
      assert.match(await slip({ url: "shop.test/basket" }), /^`url` has to be a whole web address, with its https:\/\/ or http:\/\/\. This is "shop\.test\/basket"\.$/);
      assert.match(await slip({}), /^Give `url` to look at a page, or `steps` to work in your tab\.$/);
      assert.match(await slip({ url: SHOP, receipt: "A".repeat(32) }), /^`url` opens a tab of its own and `receipt` works in yours/);
      assert.deepEqual([s.safari.commands, s.safari.effects], [[], []]);
    });

    test("the caller's own tab stays the current one, and a look does not count among the caller's tabs", async () => {
      const receipt = await open(NEWS);
      await run(s, { url: SHOP, steps: [{ do: "click", selector: "#buy" }] });
      await run(s, { url: SHOP, steps: [{ do: "click", selector: "#nope", timeout: 0 }] });
      assert.equal(page(await s.call("safari_read_page")).url, NEWS);
      await close(receipt);
    });

    test("with a receipt the steps work in that tab, whichever is current, and leave it open", async () => {
      const shop = await open(SHOP);
      const news = await open(NEWS);
      const reply = await run(s, { receipt: shop, steps: [{ do: "fill", selector: "#mail", value: "me@shop.test" }, { do: "read", selector: "#mail" }, { do: "click", selector: "#buy" }] });
      assert.deepEqual([reply.text, s.safari.effects, s.safari.opened.length], ["me@shop.test", [`Buy on ${SHOP}`], 2]);
      const failed = await run(s, { receipt: news, steps: [{ do: "eval", js: "throw new Error('no')" }] });
      assert.match(failed.text, /^Step 1 of 1 \(eval\): The script threw: no\. [^\n]*$/);
      assert.doesNotMatch(failed.text, /closed/);
      assert.equal(page(await run(s, { steps: [{ do: "read" }] })).url, NEWS, "and without one, in the current tab");
      assert.equal((await run(s, { receipt: shop.slice(0, 20), steps: [{ do: "read" }] })).isError, true);
      await close(shop);
      await close(news);
    });

    test("keepOpen leaves the tab with its receipt, also when a step failed", async () => {
      const kept = await run(s, { url: OLD, keepOpen: true });
      const [, receipt] = kept.texts.at(-1).match(/The tab is open\. receipt: (\S+)$/);
      assert.equal(page(await s.call("safari_read_page", { receipt })).url, LOGIN);
      await close(receipt);
      const failed = await run(s, { url: SHOP, keepOpen: true, steps: [{ do: "click", selector: "#nope", timeout: 0 }] });
      const [, second] = failed.text.match(/The tab is open\. receipt: (\S+)$/);
      await close(second);
    });

    test("tabs that the steps open are where the next steps work, and close with the call", async () => {
      const reply = await run(s, { url: SHOP, steps: [{ do: "new_tab", url: NEWS }, { do: "read" }] });
      assert.deepEqual([reply.content.length, page(reply).url, s.safari.opened.length], [1, NEWS, 0]);
      const popup = await run(s, { url: SHOP, steps: [{ do: "clickAndOpenPopup", selector: "#sign-in" }, { do: "wait", text: "Who are you" }, { do: "read" }] });
      assert.deepEqual([popup.content.length, page(popup).url, s.safari.opened.length], [1, LOGIN, 0]);
      const led = await run(s, { url: SHOP, steps: [{ do: "click_and_open_popup", selector: "#sso" }, { do: "wait", ms: 400 }, { do: "click", selector: "#buy" }] });
      assert.deepEqual([led.isError, s.safari.effects], [false, [`Buy on ${LOGIN}`]], "a sign-in window often goes on to another site as it opens");
      const own = await run(s, { url: SHOP, steps: [{ do: "read" }, { do: "close_tab" }] });
      assert.deepEqual([own.isError, page(own).url, s.safari.opened.length], [false, SHOP, 0]);
    });

    test("in the caller's own tab, a step that opens another one says how it is called", async () => {
      const shop = await open(SHOP);
      const reply = await run(s, { receipt: shop, steps: [{ do: "click_and_open_popup", selector: "#sign-in" }, { do: "read" }] });
      const { receipt } = page(reply);
      assert.equal(JSON.parse(reply.texts[1]).url, LOGIN);
      assert.equal(page(await s.call("safari_read_page", { receipt })).url, LOGIN);
      await close(receipt);
      await close(shop);
    });

    test("a call has its time, and says which step was running when it was over", async () => {
      const began = Date.now();
      const reply = await run(s, { url: SHOP, timeout: 1200, steps: [{ do: "read" }, { do: "eval", js: "await new Promise((r) => setTimeout(r, 2500))" }, { do: "click", selector: "#buy" }] });
      assert.match(reply.text, /^Step 2 of 3 \(eval\): the 1\.2 s of this call were over before it was done, and it may still finish \(`timeout` gives a call up to 110 s\)\. Step 1 ran; step 3 did not\./);
      assert.ok(Date.now() - began < 6500, "the reply does not wait for the script");
      await sleep(Math.max(0, 3500 - (Date.now() - began)));
      assert.deepEqual([s.safari.opened.length, s.safari.effects], [0, []]);
      // The last look at the page may take the half second that is kept for the reply: on a busy Mac the call is made again.
      let wait;
      for (let go = 1; go <= 3 && !/did not appear/.test(wait?.text); go++) wait = await run(s, { url: SHOP, timeout: 1500, steps: [{ do: "wait", text: "Paid" }] });
      assert.match(wait.text, /^Step 1 of 1 \(wait\): The text "Paid" did not appear in the \S+ s that were left of this call \(`timeout` gives a call up to 110 s\)\. The tab is on https:\/\/shop\.test\/basket\. The tab was closed\.$/);
    });

    test("a client that takes its call back stops the steps, and the tab closes", async () => {
      const taken = new AbortController();
      const call = run(s, { url: SHOP, steps: [{ do: "wait", ms: 400 }, { do: "click", selector: "#buy" }] }, undefined, { signal: taken.signal });
      await sleep(200);
      assert.equal(s.safari.opened.length, 1);
      taken.abort();
      await assert.rejects(call);
      await sleep(700);
      assert.deepEqual([s.safari.effects, s.safari.opened.length], [[], 0]);
    });

    test("four calls at once: three look, the fourth waits its turn, and each gets its own page", async () => {
      let most = 0;
      s.safari.before = () => { most = Math.max(most, s.safari.opened.length); };
      const asked = [SHOP, NEWS, LOGIN, LATE];
      const replies = await Promise.all(asked.map((url) => run(s, { url, steps: [{ do: "wait", ms: 150 }, { do: "read" }] })));
      assert.deepEqual(replies.map((reply) => page(reply).url), asked);
      assert.deepEqual([most, s.safari.opened.length], [3, 0]);
    });

    test("an agent that has only this tool loaded finds the others", async () => {
      const help = async (step) => (await run(s, { steps: [{ do: "help", ...step }] })).text;
      assert.match(await help({ tool: "shot" }), /^screenshot: .*\n(?: {2}\w+: .*\n?)+$/);
      assert.match(await help({ tool: "safari_fill" }), /^fill: [^]*\n {2}value \(needed\): /);
      assert.match(await help({ tool: "wait" }), /\n {2}js: Until this script gives something true/);
      assert.match(await help({ word: "Cookie" }), /^get_cookies: /m);
      const every = (await help({})).split(" ");
      assert.ok(every.includes("webkit_compat") && every.includes("click_and_open_popup") && !every.includes("run_script"));
      assert.equal(await help({ tool: "tables" }), await help({ word: "tables" }), "a name that is not one is a word");
      assert.equal(await help({ word: "teapot" }), 'No action is about "teapot". {do:"help"} lists them all.');
      assert.deepEqual(s.safari.commands, []);
    });

    test("the steps of the first version keep their actions and their reply", async () => {
      const receipt = await open(SHOP);
      const reply = await run(s, { steps: [{ action: "getReceipt", args: { receipt } }] });
      const [{ action, result }] = JSON.parse(reply.text);
      assert.equal(action, "getReceipt");
      const mixed = await run(s, { receipt: result.receipt, steps: [{ action: "click", args: { selector: "#buy" } }, { action: "readPage", selector: "#buy" }] });
      assert.deepEqual([mixed.text, s.safari.effects], ["Buy", [`Buy on ${SHOP}`]], "with anything new in it, a call goes the new way");
      await close(result.receipt);
    });
  });
}

test("no tool has a parameter that a step needs for itself", async () => {
  const s = await startSafari({ sites: sites() });
  try {
    for (const { name, inputSchema } of await s.tools()) {
      const own = Object.keys(inputSchema.properties || {}).filter((key) => key === "do" || key === "args");
      assert.deepEqual(own, [], name);
    }
  } finally {
    await s.close();
  }
});

test("a server that lists only the everyday tools runs every other one as a step", async () => {
  const s = await startSafari({ profile: "Automation", sites: sites(), env: { SAFARI_MCP_TOOLS: "core", MCP_MAX_TABS: "2" } });
  try {
    assert.ok(!(await s.tools()).some((tool) => tool.name === "safari_local_storage"));
    const reply = await run(s, { url: SHOP, steps: [{ do: "set_local_storage", key: "size", value: "M" }, { do: "eval", js: "localStorage.getItem('size')" }] });
    assert.equal(reply.text, "M");
    // At the cap, a look closes none of the caller's tabs.
    for (const url of [SHOP, NEWS]) await s.call("safari_new_tab", { url });
    assert.equal(page(await run(s, { url: LOGIN })).url, LOGIN);
    assert.deepEqual(s.safari.opened.map((tab) => tab.url), [SHOP, NEWS]);
  } finally {
    await s.close();
  }
});

test("a list of names holds for the steps as well: one that goes past it is refused, and nothing runs", async () => {
  const s = await startSafari({ profile: "Automation", sites: sites(), env: { SAFARI_MCP_TOOLS: "safari_run_script, safari_new_tab, safari_read_page" } });
  try {
    const { receipt } = page(await s.call("safari_new_tab", { url: SHOP }));
    s.safari.commands.length = 0;
    for (const [step, tool, args] of [
      ["Step 2 (click)", "safari_click", { receipt, steps: [{ do: "read" }, { do: "click", selector: "#buy" }] }],
      ["Step 1 (safari_click)", "safari_click", { receipt, steps: [{ args: { action: "safari_click", selector: "#buy" } }] }],
      ["Step 1 (wait)", "safari_evaluate", { receipt, steps: [{ do: "wait", js: "document.querySelector('#buy').click()" }] }],
      ["Step 1 (shot)", "safari_screenshot", { url: NEWS, steps: [{ do: "shot" }] }],
      ["Step 2 (click)", "safari_click", { steps: [{ action: "readPage" }, { action: "click", args: { selector: "#buy" } }] }], // as the first version wrote them
      ["Step 1 (getPageSource)", "safari_get_source", { steps: [{ action: "getPageSource" }] }],
    ]) {
      const reply = await run(s, args);
      assert.deepEqual([reply.isError, reply.text], [true, `Nothing ran. ${step} needs ${tool}, which the person at this Mac did not give you (SAFARI_MCP_TOOLS): do without it, or ask them to add it.`]);
    }
    assert.deepEqual([s.safari.commands, s.safari.effects], [[], []]);
    assert.equal(page(await run(s, { url: NEWS })).text, "Today");
    assert.deepEqual((await run(s, { receipt, steps: [{ do: "wait", text: "basket" }, { do: "help" }] })).text.match(/^\w+(?=:)/gm).sort(), ["help", "new_tab", "read_page", "wait"]);
    assert.equal(JSON.parse((await run(s, { steps: [{ action: "getReceipt", args: { receipt } }, { action: "readPage" }] })).text)[1].result.text, "Your basket");
  } finally {
    await s.close();
  }
});

test("safari_run_script as the only tool still runs every other one as a step", async () => {
  const s = await startSafari({ profile: "Automation", sites: sites(), env: { SAFARI_MCP_TOOLS: "safari_run_script" } });
  try {
    assert.deepEqual((await s.tools()).map((tool) => tool.name), ["safari_run_script"]);
    assert.equal((await run(s, { url: SHOP, steps: [{ do: "click", selector: "#buy" }, { do: "eval", js: "document.title" }] })).text, "Shop");
    assert.deepEqual(s.safari.effects, [`Buy on ${SHOP}`]);
  } finally {
    await s.close();
  }
});

test("an older extension and a locked screen: the tab of a look that moved on still closes", async () => {
  const s = await startSafari({ profile: "Automation", sites: sites(), oldClose: true });
  try {
    s.lock(true);
    assert.equal(page(await run(s, { url: OLD })).url, LOGIN);
    assert.equal(s.safari.opened.length, 0);
  } finally {
    await s.close();
  }
});

test("without the extension the reply says that no step ran, and where to ask why", async () => {
  for (const [profile, why] of [["Automation", /^The page did not open within 2 s\. safari_doctor says what is wrong\. No step ran\.$/], ["", /No step ran\.$/]]) {
    const s = await startSafari({ profile, sites: sites(), extension: false });
    try {
      const reply = await run(s, { url: SHOP, timeout: 2000 });
      assert.equal(reply.isError, true);
      assert.match(reply.text, why);
      assert.doesNotMatch(reply.text, /The tab /);
    } finally {
      await s.close();
    }
  }
});

test("two clients of one server at once: each look is its own, and neither moves the other's current tab", async () => {
  const s = await startSafari({ profile: "Automation", http: true, sites: sites() });
  try {
    const [one, two] = [await s.client(), await s.client()];
    await s.call("safari_new_tab", { url: SHOP }, one);
    await s.call("safari_new_tab", { url: NEWS }, two);
    const [first, second] = await Promise.all([
      run(s, { url: LOGIN, steps: [{ do: "wait", ms: 100 }, { do: "read" }] }, one),
      run(s, { url: LATE, steps: [{ do: "read" }] }, two),
    ]);
    assert.deepEqual([page(first).url, page(second).url], [LOGIN, LATE]);
    assert.deepEqual([page(await s.call("safari_read_page", {}, one)).url, page(await s.call("safari_read_page", {}, two)).url], [SHOP, NEWS]);
    assert.equal(s.safari.opened.length, 2);
  } finally {
    await s.close();
  }
});

// Scripts from before v2 name their steps so, and give no receipt. In a named profile each of these goes its own way
// through index.js, outside buildServer(): a step whose function lived in there ended in "... is not defined".
test("every step of the former form, {action, args}, still finds its way to the extension", async () => {
  const s = await startSafari({ profile: "Automation", sites: sites() });
  const answers = { clear_field: "Cleared", type_text: "Typed 1 chars", scroll_to: "Scrolled to (0, 10)", scroll_to_element: 'Found and scrolled to: "basket"', hover: "Hovered", go_forward: "{}" };
  for (const [command, answer] of Object.entries(answers)) s.safari[`_${command}`] = () => answer;
  const asks = [
    ["newTab", { url: SHOP }, "new_tab"], ["listTabs", {}, "list_tabs"], ["readPage", {}, "read_page"], ["snapshot", {}, "snapshot"], ["getElementInfo", { selector: "#buy" }, "get_element"],
    ["querySelectorAll", { selector: "#buy" }, "query_all"], ["waitFor", { selector: "#buy" }, "wait_for"], ["click", { selector: "#buy" }, "click"], ["fill", { selector: "#mail", value: "a@b.c" }, "fill"],
    ["clearField", { selector: "#mail" }, "clear_field"], ["typeText", { selector: "#mail", text: "x" }, "type_text"], ["selectOption", { selector: "#size", value: "Large" }, "select_option"],
    ["pressKey", { key: "Enter" }, "press_key"], ["scroll", { direction: "down" }, "scroll"], ["scrollTo", { x: 0, y: 10 }, "scroll_to"], ["scrollToElement", { text: "basket" }, "scroll_to_element"],
    ["hover", { selector: "#buy" }, "hover"], ["evaluate", { script: "total" }, "evaluate"], ["getReceipt", {}, "get_tab_receipt"], ["navigate", { url: NEWS }, "navigate"],
    ["navigateAndRead", { url: SHOP }, "navigate_and_read"], ["reload", {}, "reload"], ["goBack", {}, "go_back"], ["goForward", {}, "go_forward"], ["closeTab", {}, "close_tab"],
  ];
  try {
    for (const [action, args, command] of asks) {
      s.safari.commands.length = 0;
      const [step] = page(await run(s, { steps: [{ action, args }] }));
      assert.equal(step.error, undefined, action);
      assert.ok(s.safari.commands.some(({ type }) => type === command), `${action}: ${s.safari.commands.map(({ type }) => type).join(", ") || "nothing"} was sent`);
    }
  } finally {
    await s.close();
  }
});
