#!/usr/bin/env node
/**
 * A tab whose page is not there, as the agent hears of it.
 *
 * The extension says why a tab shows no page (test/extension-no-page.test.mjs): Safari could not open the address, the
 * site has not answered yet, or the address gave none. The server took that for a call that had failed on the way and
 * asked AppleScript to do it again; when the page came after all, from another site, the tab's receipt was refused there;
 * what a new tab has to say for itself was dropped, and so was what a click had pressed.
 *
 * Run:  node --test test/page-not-there.test.mjs
 */
import assert from "node:assert/strict";
import { after, afterEach, before, beforeEach, describe, test } from "node:test";
import { FakeSafari, startSafari } from "./fake-extension.mjs";

const SHOP = "https://shop.test/";
const SLOW = "https://slow.test/";
const SITES = {
  [SHOP]: { title: "Shop", text: "Things to buy", elements: { "#send": { tag: "BUTTON", text: "Send" }, "#off": { tag: "BUTTON", text: "Off" } } },
  [SLOW]: { title: "Slow", text: "Here at last", elements: { "#ok": { tag: "BUTTON", text: "OK" } } },
};
const NOT_YET = `NO_ANSWER_YET: the tab was sent to ${SLOW}, and no page has come from there yet. It still shows ${SHOP}.`;
const NOT_OPENED = `PAGE_NOT_OPENED: Safari could not open ${SHOP} and shows a page of its own there ("Failed to open page").`;
const NO_PAGE = "NO_PAGE: nothing ran. This tab is blank. Give it an address with safari_navigate.";
const STILL_LOADING = "The site has not answered yet. The next call on this tab waits for it.";

for (const [mode, options] of [["with a profile", { profile: "Automation" }], ["without a profile", {}]]) {
  describe(mode, () => {
    let s;
    let receipt;
    before(async () => { s = await startSafari({ ...options, sites: SITES, env: { MCP_MAX_TABS: "40" } }); });
    after(() => s?.close());
    beforeEach(async () => { receipt = JSON.parse((await s.call("safari_new_tab", { url: SHOP })).text).receipt; });
    afterEach(() => {
      s.safari.before = null;
      for (const command of ["_new_tab", "_click_and_read"]) delete s.safari[command]; // back to what every page does
    });

    /** The extension answers the next command of this type with these words, after what else happens in the meantime. */
    const refuses = (type, words, meanwhile = () => {}) => {
      s.safari.before = async (asked) => {
        if (asked !== type) return;
        s.safari.before = null;
        meanwhile(s.safari.opened.at(-1));
        throw new Error(words);
      };
    };
    const told = async (...call) => { const { isError, text } = await s.call(...call); return [isError, text]; };

    test("why there is no page is the answer, and nothing else is tried", async () => {
      const tried = s.called().length;
      for (const [words, type, tool, args] of [
        [NOT_OPENED, "read_page", "safari_read_page"], [NO_PAGE, "click", "safari_click", { selector: "#send" }], [NOT_YET, "navigate", "safari_navigate", { url: SLOW }],
        [NOT_OPENED, "click_and_read", "safari_click_and_read", { selector: "#send" }], [NOT_OPENED, "click_and_read", "safari_click_and_wait", { selector: "#send" }],
        [NO_PAGE, "evaluate", "safari_evaluate", { script: "1" }], [NO_PAGE, "evaluate", "safari_extract_meta"],
      ]) {
        const asked = s.safari.commands.length;
        refuses(type, words);
        assert.deepEqual(await told(tool, { receipt, ...args }), [true, words], tool);
        assert.equal(s.safari.commands.length, asked + 1, `${tool} asked the extension once`);
      }
      assert.equal(s.called().length, tried, "and AppleScript not at all");
    });

    test("as a step it stops the ones after it", async () => {
      refuses("read_page", NOT_OPENED);
      const run = await s.call("safari_run_script", { receipt, steps: [{ do: "read_page" }, { do: "click", selector: "#send" }] });
      assert.equal(run.isError, true);
      assert.ok(run.text.startsWith("Step 1 of 2 (read_page): ") && run.text.includes(NOT_OPENED) && run.text.endsWith(" Step 2 did not run."), run.text);
    });

    test("a page that comes after the answer finds its tab: the receipt from before works on the new site", async () => {
      await s.call("safari_read_page", { receipt }); // the page of the shop has been seen: what comes in its place has not
      refuses("navigate", NOT_YET, (tab) => s.safari.load(tab, SLOW));
      assert.deepEqual(await told("safari_navigate", { receipt, url: SLOW }), [true, NOT_YET]);
      assert.deepEqual(await told("safari_click", { receipt, selector: "#ok" }), [false, "Clicked: BUTTON"]);
    });

    test("a new tab's reply says what the extension knows of its page", async () => {
      s.safari._new_tab = async (...given) => ({ ...await FakeSafari.prototype._new_tab.apply(s.safari, given), note: STILL_LOADING });
      const tab = JSON.parse((await s.call("safari_new_tab", { url: SLOW })).text);
      assert.equal(tab.note, STILL_LOADING);
      assert.deepEqual(await told("safari_click", { receipt: tab.receipt, selector: "#ok" }), [false, "Clicked: BUTTON"]);
    });

    const reply = (page) => { s.safari._click_and_read = () => (typeof page === "string" ? page : JSON.stringify(page)); };
    const PRESSED = { title: "Shop", url: SHOP, clicked: 'BUTTON "Send"' };
    const LATE = "The click sent the tab on, and the next page has not come yet: this is still the page from before.";

    test("a click that reads the page after it says what it pressed, and which page this is", async () => {
      const clickAndRead = async (args) => (await s.call("safari_click_and_read", { receipt, ...args })).text;
      assert.deepEqual(JSON.parse(await clickAndRead({ selector: "#send" })), { ...PRESSED, text: "Things to buy" });
      reply({ ...PRESSED, note: LATE, late: true, text: "Things to buy" });
      assert.deepEqual(JSON.parse(await clickAndRead({ selector: "#send" })), { ...PRESSED, note: LATE, text: "Things to buy" });
      reply("Element is DISABLED — cannot click: BUTTON \"Off\"");
      assert.equal(await clickAndRead({ selector: "#off" }), "Element is DISABLED — cannot click: BUTTON \"Off\"");
    });

    test("a click that waits says when the next page has not come, and that the click itself is done", async () => {
      const clickAndWait = (args) => s.call("safari_click_and_wait", { receipt, selector: "#send", timeout: 700, ...args });
      reply({ ...PRESSED, note: LATE, late: true, text: "T" });
      assert.deepEqual(JSON.parse((await clickAndWait()).text), { error: "TIMEOUT after 700ms waiting for the page to load. The click was done.", ...PRESSED, note: LATE });
      reply({ ...PRESSED, text: "T" });
      refuses("wait_for", NO_PAGE);
      const { isError, text } = await clickAndWait({ waitFor: "#ok" });
      assert.deepEqual([isError, text], [true, `${NO_PAGE} The click was done.`]);
    });

    test("a page that does not name its character set has its other details all the same", async () => {
      const { isError, text } = await s.call("safari_extract_meta", { receipt });
      assert.equal(isError, false, text);
      assert.equal(JSON.parse(text).title, "Shop");
    });
  });
}

test("a new tab for which the oldest one was closed says both", async (t) => {
  const s = await startSafari({ profile: "Automation", sites: SITES, env: { MCP_MAX_TABS: "1" } });
  t.after(() => s.close());
  s.safari._new_tab = async (...given) => ({ ...await FakeSafari.prototype._new_tab.apply(s.safari, given), note: STILL_LOADING });
  const first = JSON.parse((await s.call("safari_new_tab", { url: SHOP })).text);
  const second = JSON.parse((await s.call("safari_new_tab", { url: SLOW })).text);
  assert.equal(second.evictedTab.receipt, first.receipt);
  assert.ok(second.note.startsWith(`${STILL_LOADING} Tab cap 1/session reached`), second.note);
});
