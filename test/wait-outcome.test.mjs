#!/usr/bin/env node
/**
 * A tool that waits says how the wait ended.
 *
 * safari_click_and_wait gave up at its deadline and answered {title, url, clicked}, the same as when its element had come,
 * and as a step of safari_run_script it counted as done even when there was nothing to click. safari_wait_for_new_tab found
 * a tab and named no receipt for it, and for a tab that a page opened it sent the agent to safari_new_tab without saying
 * which address had opened.
 *
 * Run:  node --test test/wait-outcome.test.mjs
 */
import assert from "node:assert/strict";
import { after, before, beforeEach, describe, test } from "node:test";
import { sleep, startSafari } from "./fake-extension.mjs";

const FORM = "https://shop.test/order";
const DONE = "https://shop.test/thanks";
const HELP = "https://shop.test/help";
const TERMS = "https://shop.test/terms";
const SITES = {
  [FORM]: {
    title: "Order", text: "Send your order",
    elements: {
      "#send": { tag: "BUTTON", text: "Send", click: (tab, safari) => { safari.load(tab, DONE); } },
      "#idle": { tag: "BUTTON", text: "Idle", click: (tab, safari) => { safari.effects.push("Idle"); } },
      "#window": { tag: "BUTTON", text: "Window", click: (tab, safari) => { safari.open(TERMS); } }, // the page's tab, not the session's
    },
  },
  [DONE]: { title: "Thanks", text: "Order 7 is on its way", elements: { "#number": { text: "7" } } },
  [HELP]: { title: "Help", text: "Ask us" },
  [TERMS]: { title: "Terms", text: "The small print" },
};

for (const [mode, options] of [["with a profile", { profile: "Automation" }], ["without a profile", {}]]) {
  describe(mode, () => {
    let s;
    let receipt;
    before(async () => { s = await startSafari({ ...options, sites: SITES }); });
    after(() => s?.close());
    beforeEach(async () => {
      s.safari.effects.length = 0;
      receipt = JSON.parse((await s.call("safari_new_tab", { url: FORM })).text).receipt;
    });
    const clickAndWait = async (args) => JSON.parse((await s.call("safari_click_and_wait", { receipt, ...args })).text);

    test("a click whose element came answers with the page it led to", async () => {
      assert.deepEqual(await clickAndWait({ selector: "#send", waitFor: "#number" }), { title: "Thanks", url: DONE, clicked: 'BUTTON "Send"' });
    });

    test("a click whose element did not come says so, says that the click was done, and where the tab is", async () => {
      assert.deepEqual(await clickAndWait({ selector: "#idle", waitFor: "#number", timeout: 300 }), {
        error: "TIMEOUT after 300ms waiting for selector: #number. The click was done.", title: "Order", url: FORM, clicked: 'BUTTON "Idle"',
      });
      assert.deepEqual(s.safari.effects, ["Idle"], "once");
    });

    test("as a step, neither of the two passes for done: the steps after it do not run", async () => {
      const steps = (args) => [{ do: "click_and_wait", timeout: 300, ...args }, { do: "click", selector: "#idle" }];
      const late = await s.call("safari_run_script", { receipt, steps: steps({ selector: "#idle", waitFor: "#number" }) });
      assert.equal(late.isError, true);
      assert.match(late.text, /^Step 1 of 2 \(click_and_wait\): .*TIMEOUT after 300ms waiting for selector: #number\. The click was done\..* Step 2 did not run\.$/);
      const nothing = await s.call("safari_run_script", { receipt, steps: steps({ selector: "#nope" }) });
      assert.equal(nothing.isError, true);
      assert.match(nothing.text, /^Step 1 of 2 \(click_and_wait\): .*Element not found.* Step 2 did not run\.$/);
      assert.deepEqual(s.safari.effects, ["Idle"], "the one click of the first call");
    });

    const during = async (work) => (await Promise.all([s.call("safari_wait_for_new_tab", { receipt, timeout: 8000 }), sleep(400).then(work)]))[0];

    test("the wait for a new tab names the receipt of the tab it found", async () => {
      const found = await during(() => s.call("safari_new_tab", { url: HELP }));
      const [, named] = found.text.match(/^Found new tab: Help \(https:\/\/shop\.test\/help\)\. Its receipt: (\S+)$/) || assert.fail(found.text);
      assert.match((await s.call("safari_read_page", { receipt: named })).text, /Ask us/);
    });

    test("a tab that a page opened is reported with its address, and the session stays where it was", async () => {
      const found = await during(() => s.call("safari_click", { receipt, selector: "#window" }));
      assert.equal(found.isError, true);
      assert.match(found.text, /^Tab safety: a tab opened, Terms \(https:\/\/shop\.test\/terms\), but this session did not open it \(a page or the user did\), so it was left alone and your current tab is the same as before\. Open that address with safari_new_tab\./);
      assert.match((await s.call("safari_read_page")).text, /Send your order/);
    });
  });
}
