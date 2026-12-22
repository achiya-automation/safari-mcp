#!/usr/bin/env node
/**
 * A tool that waits says how the wait ended.
 *
 * safari_click_and_wait gave up at its deadline and answered {title, url, clicked}, the same as when its element had come,
 * and as a step of safari_run_script it counted as done even when there was nothing to click.
 *
 * Run:  node --test test/wait-outcome.test.mjs
 */
import assert from "node:assert/strict";
import { after, before, beforeEach, describe, test } from "node:test";
import { startSafari } from "./fake-extension.mjs";

const FORM = "https://shop.test/order";
const DONE = "https://shop.test/thanks";
const SITES = {
  [FORM]: {
    title: "Order", text: "Send your order",
    elements: {
      "#send": { tag: "BUTTON", text: "Send", click: (tab, safari) => { safari.load(tab, DONE); } },
      "#idle": { tag: "BUTTON", text: "Idle", click: (tab, safari) => { safari.effects.push("Idle"); } },
    },
  },
  [DONE]: { title: "Thanks", text: "Order 7 is on its way", elements: { "#number": { text: "7" } } },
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
  });
}
