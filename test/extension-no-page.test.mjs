// A tab whose page is not there: Safari could not open the address, the site has not answered yet, it gave a file, the
// person does not allow the extension on it, or the page in the tab answers nothing any more. Safari itself says the same
// few words for all of them, or none. Here is what the extension makes of it, in the whole background (extension-lab.mjs);
// how Safari behaves in each of these was measured in Safari 27.3.
//
// Run:  node --test test/extension-no-page.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { setTimeout as sleep } from "node:timers/promises";
import { startLab } from "./extension-lab.mjs";

const HOME = "https://a.test/";
// The waits of the extension, shorter. None of the tests below measures how long something takes, only what comes first.
const SOON = { _ADDRESS_COMES_MS: 300, _PAGE_COMES_MS: 700, _NO_PAGE_AFTER_MS: 300, _NOTHING_CAME_MS: 300, _LINK_BEGINS_MS: 500 };
const HELD = { ...SOON, _USABLE_AFTER_MS: 300, _PAGE_ANSWER_MS: 400, MAIN_WORLD_INJECT_MS: 400, _TEXT_COMES_MS: 400 };

async function lab(t, tune = SOON) {
  const made = await startLab({ tune });
  t.after(() => made.stop());
  await made.connected();
  const { bridge, safari, extension } = made;
  const last = () => [...safari.tabs.keys()].at(-1);
  return {
    bridge, safari, extension, visits: safari.seen.visits,
    tab: (id = last()) => safari.tabs.get(id), page: (id = last()) => safari.pages.get(id),
    /** An agent's new tab: what new_tab said of it, and `says`, which gives what the agent hears to a command. */
    async open(url) {
      const { result, error } = await bridge.send("new_tab", { url });
      assert.equal(error, null);
      let { receipt } = result;
      const says = async (type, payload = {}) => {
        let answer = await bridge.send(type, { receipt, ...payload });
        if (/not valid for this origin/.test(answer.error)) { // the tab is at another site now, and the server asks for the receipt there
          ({ receipt } = (await bridge.send("get_tab_receipt", { receipt })).result);
          answer = await bridge.send(type, { receipt, ...payload });
        }
        return answer.error || answer.result;
      };
      return { ...result, says };
    },
  };
}
const leads = (to, more = "") => `https://shop.test/?leads=${encodeURIComponent(to)}${more}`;

// ---------- What each of them is ----------

test("a tab at an address that Safari cannot open says so, to whoever opens it and to every command after", async (t) => {
  const { open, tab, visits } = await lab(t);
  const gone = "https://gone.test/?fails";
  const NOT_OPENED = /^PAGE_NOT_OPENED: Safari could not open https:\/\/gone\.test\/ and shows a page of its own there \("Failed to open page"\)\. The site may be down/;
  const { note, receipt, says } = await open(gone);
  assert.match(receipt, /\w/, "the tab is there, and the agent can use it");
  assert.match(note, /^Safari could not open https:\/\/gone\.test\/ and shows a page of its own there/);
  for (const [type, payload] of [
    ["read_page"], ["snapshot"], ["evaluate", { script: "1 + 1" }], ["click", { selector: "#go" }], ["wait_for", { text: "text of" }],
    ["list_frames"], ["fill", { selector: "#name", value: "x" }], ["click_and_read", { selector: "#go" }],
  ]) assert.match(await says(type, payload), NOT_OPENED, type);

  assert.equal(visits[gone], 1, "no command asked the site again by itself");
  assert.match(await says("reload"), NOT_OPENED);
  assert.equal(visits[gone], 2);
  assert.equal((await says("navigate", { url: HOME })).url, HOME);
  assert.match(await says("navigate", { url: gone }), NOT_OPENED);
  assert.match(await says("navigate_and_read", { url: gone }), NOT_OPENED);
  assert.equal((await says("go_back")).url, HOME);
  assert.match(await says("read_page"), /text of/);
  await says("close_tab");
  assert.notEqual(tab()?.url, HOME, "the tab is closed");
  // Safari gives a tab the address a moment before it says that it is done with it.
  assert.match((await open("https://gone.test/?fails&load=200")).note, /^Safari could not open https:\/\/gone\.test\/ and shows a page of its own there/);
});

// Such a page does nothing and falls asleep. Asked about it on a busy Mac, Safari 27.3 took seconds to answer, or gave
// none in the time a question has: a picture of it ended after 26 s with "the page gave no result".
test("what is known of such a page is not asked again, until Safari loads something there", async (t) => {
  const { open, tab, page, safari } = await lab(t, HELD);
  const { says } = await open("https://gone.test/?fails");
  safari.hang(tab().id);
  for (const type of ["read_page", "evaluate", "list_frames", "snapshot"]) assert.match(await says(type, { script: "1" }), /^PAGE_NOT_OPENED: Safari could not open/, type);
  // The person at the Mac loads the address again, and this time there is a page.
  Object.assign(page(), { blocked: null, stuck: false });
  await safari.browser.tabs.update(tab().id, { url: HOME });
  await new Promise((done) => setTimeout(done, 200));
  assert.match(await says("read_page"), /text of/);
});

test("a page that says late that it takes no script has said so", async (t) => {
  const { open, page, extension } = await lab(t, HELD);
  const { says } = await open("https://gone.test/?fails");
  page().slowMs = 700; // later than a script waits for the page's own world
  extension.peek("_ownPages.clear()");
  assert.match(await says("evaluate", { script: "1" }), /^PAGE_NOT_OPENED: Safari could not open/);
});

test("a command waits for what Safari loads in place of such a page", async (t) => {
  const { open, tab, safari } = await lab(t, { ...SOON, _PAGE_COMES_MS: 20000 });
  const gone = "https://gone.test/?fails";
  const slow = "https://slow.test/?answers=1500";
  const sentOn = (url) => safari.browser.tabs.update(tab().id, { url });
  const { says } = await open(gone);
  await sentOn(slow);
  assert.equal(tab().url, gone, "Safari shows its own page until the site answers");
  assert.match(await says("read_page"), /text of https:\/\/slow\.test/);

  const waiting = await open(gone);
  await sentOn(slow);
  assert.match(await waiting.says("wait_for", { text: "text of", timeout: 20000 }), /^Found text/);

  // What acts may have begun: it is not done twice, and nobody hears that it was not done.
  const acting = await open(gone);
  await sentOn(slow);
  assert.match(await acting.says("click", { selector: "#go" }), /^NO_PAGE: the tab was going from one page to another while this was at work, so it may have been done in part\. Look at the page before you repeat it\.$/);
});

test("a site that gives no answer in place of such a page is waited for, and then named as that", async (t) => {
  const { open, tab, safari } = await lab(t);
  const { says } = await open("https://gone.test/?fails");
  await safari.browser.tabs.update(tab().id, { url: "https://never.test/?answers=never" });
  for (const [type, payload] of [["read_page"], ["evaluate", { script: "1" }], ["wait_for", { text: "x", timeout: 300 }]]) {
    assert.match(await says(type, payload), /^NO_ANSWER_YET: nothing ran\. No page has come from the site yet\. Safari waits about a minute/, type);
  }
});

test("a command waits for the page of a site that is slow to answer", async (t) => {
  const { open, visits } = await lab(t, { ...SOON, _PAGE_COMES_MS: 20000 });
  const slow = "https://slow.test/?answers=2500";
  const { note, says } = await open(slow);
  assert.equal(note, "The site has not answered yet. The next call on this tab waits for it.");
  assert.match(await says("read_page"), /text of https:\/\/slow\.test/);
  assert.equal(visits[slow], 1);

  const again = await open(slow);
  assert.match(await again.says("wait_for", { text: "text of", timeout: 20000 }), /^Found text/);
  const once = await open(slow);
  assert.equal(await once.says("evaluate", { script: "window.times = (window.times || 0) + 1" }), "1");
  assert.equal(await once.says("evaluate", { script: "window.times" }), "1", "the script that came before its page ran twice in it");
});

test("a site that gives no answer is not taken for a page, nor for one that is there", async (t) => {
  const { open, visits } = await lab(t);
  const never = "https://never.test/?answers=never";
  const fresh = await open(never);
  assert.match(fresh.note, /^The site has not answered yet\./);
  const NOTHING_RAN = /^NO_ANSWER_YET: nothing ran\. No page has come from https:\/\/never\.test yet\. Safari waits about a minute for one: repeat the call to wait longer, or close the tab/;
  for (const [type, payload] of [["read_page"], ["click", { selector: "#go" }], ["wait_for", { text: "x", timeout: 300 }]]) {
    assert.match(await fresh.says(type, payload), NOTHING_RAN, type);
  }

  // The same in a tab that has a page: what it still shows is the page from before, and is not read as the new one.
  const { says } = await open(HOME);
  const NO_PAGE_CAME = /^NO_ANSWER_YET: the tab was sent to https:\/\/never\.test\/, and no page has come from there yet\. It still shows https:\/\/a\.test\/\. Safari waits/;
  assert.match(await says("navigate", { url: never, timeout: 500 }), NO_PAGE_CAME);
  assert.match(await says("navigate_and_read", { url: never, timeout: 500 }), NO_PAGE_CAME);
  assert.equal(visits[never], 3);
  assert.equal((await says("navigate", { url: "https://b.test/" })).url, "https://b.test/", "the tab can be sent on all the same");
});

test("an address that gives a file, or nothing, leaves the page that was there, and the answer says so", async (t) => {
  const { open, page } = await lab(t);
  const file = "https://files.test/report?gives=nothing";
  const { says } = await open(HOME);
  const before = page();
  const sent = await says("navigate", { url: file });
  assert.equal(sent.url, HOME);
  assert.match(sent.note, /^That address gave no page: it may be a file that Safari downloads, or an empty answer\. The tab still shows the page from before\./);
  assert.match(JSON.parse(await says("navigate_and_read", { url: file })).note, /^That address gave no page/);
  assert.equal(page(), before);

  const blank = await open(file);
  assert.match(blank.note, /^This tab shows no page\. Its address gave a file that Safari downloads, or an empty answer, or the person/);
  assert.match(await blank.says("read_page"), /^NO_PAGE: nothing ran\. This tab shows no page\. Its address gave a file/);
});

test("a site that the person does not allow the extension on is named, and the tab stays the agent's", async (t) => {
  const { open } = await lab(t);
  const { says } = await open(HOME);
  assert.match(await says("navigate", { url: "https://private.test/?denied" }),
    /^NO_PAGE: Safari does not let Safari MCP see the page at https:\/\/private\.test\/\. The person at this Mac can allow that site in Safari's settings, under Extensions\./);
  assert.match(await says("read_page"), /^BLOCKED: nothing ran\. Safari shows Safari MCP nothing of the page in this tab: the person at this Mac does not allow it on that website, or the tab is empty\./);
  assert.equal((await says("navigate", { url: HOME })).url, HOME);
  assert.match((await open("https://private.test/?denied")).note, /does not allow Safari MCP on that site/);
});

test("a blank tab asks for an address", async (t) => {
  const { open } = await lab(t);
  const { says, note } = await open();
  assert.equal(note, undefined, "a blank tab was asked for, and there is nothing to tell about it");
  for (const type of ["read_page", "snapshot", "click"]) {
    assert.equal(await says(type, { selector: "#go" }), "NO_PAGE: nothing ran. This tab is blank. Give it an address with safari_navigate.", type);
  }
  assert.equal((await says("navigate", { url: HOME })).url, HOME);
});

// ---------- A page that answers nothing ----------

test("a page that answers nothing holds its tab, and whoever sends the tab on hears it", async (t) => {
  const { open, safari, tab, visits } = await lab(t, HELD);
  const { says } = await open(HOME);
  safari.hang(tab().id);
  const HOLDS = /^NO_ANSWER_YET: the page at https:\/\/a\.test\/ in this tab does not answer, and Safari does not leave it before it does\. Open the address you need in another tab with safari_new_tab, and close this one with safari_close_tab\./;
  assert.match(await says("navigate", { url: "https://b.test/" }), HOLDS);
  assert.match(await says("navigate_and_read", { url: "https://b.test/" }), HOLDS);
  assert.match(await says("reload"), HOLDS);
  assert.equal(visits["https://b.test/"], undefined, "Safari never asked for that page");
  const open_ = tab().id;
  await says("close_tab");
  assert.notEqual(tab()?.id, open_);
});

test("a wait on a page that answers nothing says that it was not answered, not that the thing is not there", async (t) => {
  const { open, safari, tab } = await lab(t, HELD);
  const { says } = await open(HOME);
  safari.hang(tab().id);
  assert.match(await says("wait_for", { selector: "#there", timeout: 1500 }),
    /^TIMEOUT after 1500ms waiting for selector: #there\. The page has given no answer for \d+ s, so it may be there: the page is busy, or a dialog of its own is open\./);
  assert.equal(await says("read_page"), "The page has not given its text: it is busy, or a dialog of its own is open. safari_read_page asks it once more");
});

// ---------- Links ----------

test("a click on a link asks its site once, and tells where the tab is then", async (t) => {
  const { open, safari, visits } = await lab(t, { ...SOON, _LINK_WAIT_MS: 20000 });
  for (const to of ["https://shop.test/next", "https://other.test/", "https://slow.test/?answers=900", "https://shop.test/?load=200"]) {
    const { says } = await open(leads(to));
    const sent = safari.seen.calls["tabs.update"];
    assert.equal(await says("click", { selector: "#next" }), "Navigated to: " + to);
    assert.equal(visits[to], 1, to);
    assert.equal(safari.seen.calls["tabs.update"], sent, "Safari follows the link by itself: nobody sends the tab there as well");
    assert.match(await says("read_page"), /text of/);
  }
});

test("a link that brings no page is told apart from one that does", async (t) => {
  const { open, visits } = await lab(t, { ...SOON, _LINK_WAIT_MS: 700 });
  const click = async (to, more) => {
    const { says } = await open(leads(to, more));
    const said = await says("click", { selector: "#next" });
    assert.equal(visits[to], more ? undefined : 1, to);
    return said;
  };
  assert.match(await click("https://files.test/?gives=nothing"), /^Clicked the link to https:\/\/files\.test\/\. That address gave no page: it may be a file/);
  assert.match(await click("https://gone.test/?fails"), /^PAGE_NOT_OPENED: Safari could not open https:\/\/gone\.test\/ and shows/);
  assert.match(await click("https://never.test/?answers=never"), /^NO_ANSWER_YET: the tab was sent to https:\/\/never\.test\/, and no page has come from there yet\. It still shows https:\/\/shop\.test\//);
  assert.match(await click("https://nowhere.test/", "&stays"), /^Clicked the link to https:\/\/nowhere\.test\/\. The tab is still at https:\/\/shop\.test\//);
});

test("click_and_read gives the page that the click led to, and what was clicked", async (t) => {
  const { open, visits } = await lab(t, { ...SOON, _LINK_WAIT_MS: 700 });
  const say = async (address) => (await open(address)).says("click_and_read", { selector: "#next", timeout: 700 });
  const read = async (address) => JSON.parse(await say(address));

  const next = await read(leads("https://shop.test/next"));
  assert.deepEqual([next.url, next.clicked, next.note, next.late], ["https://shop.test/next", 'A "Next"', undefined, undefined]);
  assert.match(next.text, /^text of https:\/\/shop\.test\/next/);
  assert.equal(visits["https://shop.test/next"], 1);

  const stays = await read("https://shop.test/");
  assert.deepEqual([stays.url, stays.clicked, stays.note, stays.late], ["https://shop.test/", "#next", undefined, undefined]);

  // No link, but the page goes somewhere when it is clicked, as after a form.
  const app = await read(leads("https://shop.test/basket", "&app"));
  assert.deepEqual([app.url, app.clicked, app.note], ["https://shop.test/basket", "#next", undefined]);
  assert.match(app.text, /^text of https:\/\/shop\.test\/basket/);

  // The page from before is not given out for the one that has not come.
  const never = "https://never.test/?answers=never";
  assert.match(await say(leads(never)), /^NO_ANSWER_YET: the tab was sent to https:\/\/never\.test\//);
  const late = await read(leads(never, "&app"));
  assert.equal(late.late, true);
  assert.equal(late.note, "The click sent the tab on, and the next page has not come yet: this is still the page from before.");
});

// ---------- What was done in one page is not done again in the next ----------

// Whatever still runs in a page is gone with it, and its answer too. The extension took that for a page that keeps quiet
// about its own world, and sent the action once more, beside the page: by then the next page was there, and got it too.
/** Tells of each scrolling that is done from this world of the page: it asks for the size of the window, once. */
function onScroll({ world: { document } }, world, tell) {
  Object.assign(document.documentElement, { scrollLeft: 0, scrollTop: 0, scrollHeight: 5000, clientHeight: 800, scrollTo({ top }) { this.scrollTop = top; } });
  Object.defineProperty(world, "innerWidth", { configurable: true, get() { tell(); return 1024; } });
}

test("an action whose page went away in the middle is not done again in the page that is there now", async (t) => {
  const { open, page, tab, safari } = await lab(t, HELD);
  const { says } = await open("https://shop.test/step-1");
  await says("navigate", { url: "https://shop.test/step-2" });
  const did = [];
  /** From now on the page notes each scrolling, and the first one leads its tab on before it can answer. */
  const watch = (name, goOn) => {
    const its = page();
    for (const world of [its.world, its.beside]) onScroll(its, world, () => {
      did.push(name);
      if (goOn) { its.losesAnswers = true; goOn().then(() => watch("the page after " + name)); }
    });
  };
  const MAY_BE_DONE = /^NO_PAGE: the tab was going from one page to another while this was at work, so it may have been done in part\. Look at the page before you repeat it\.$/;

  watch("step 2", () => safari.browser.tabs.update(tab().id, { url: "https://shop.test/step-3" }));
  assert.match(await says("scroll_to", { y: 500 }), MAY_BE_DONE);
  assert.equal(tab().url, "https://shop.test/step-3");
  assert.deepEqual(did.splice(0), ["step 2"]);

  // The page of before comes back as it was left, so it is older than the action.
  watch("step 3", () => safari.browser.tabs.goBack(tab().id));
  assert.match(await says("scroll_to", { y: 500 }), MAY_BE_DONE);
  assert.equal(tab().url, "https://shop.test/step-2");
  assert.deepEqual(did, ["step 3"]);
});

test("a tab that is closed in the middle of a script is said to be closed", async (t) => {
  const { open, tab, safari } = await lab(t, HELD);
  const { says } = await open(HOME);
  const id = tab().id;
  const answer = says("evaluate", { script: "new Promise((done) => setTimeout(done, 300, 'done'))" });
  setTimeout(() => safari.browser.tabs.remove(id), 100);
  assert.equal(await answer, "NO_PAGE: the tab was closed while this was at work, or Safari gives no answer for it any more.");
});

test("what only reads is asked again of the page that is there now", async (t) => {
  const { open, page, tab, safari } = await lab(t, HELD);
  const { says } = await open("https://shop.test/step-1");
  const first = page();
  Object.defineProperty(first.world.document, "contentType", { get() {
    first.losesAnswers = true;
    safari.browser.tabs.update(tab().id, { url: "https://shop.test/step-2" });
    return "text/html";
  } });
  assert.match(await says("read_page"), /text of https:\/\/shop\.test\/step-2/);
});

// business.facebook.com, 23.8.2026: what is put into the page's own world gives no answer there, and works beside it.
test("a page that keeps quiet about its own world gets an action once, beside it", async (t) => {
  const { open, page } = await lab(t, HELD);
  const { says } = await open(HOME);
  const did = [];
  Object.assign(page(), { losesAnswers: true });
  onScroll(page(), page().world, () => did.push("in the page"));
  onScroll(page(), page().beside, () => did.push("beside it"));
  assert.equal(await says("scroll_to", { x: 0, y: 500 }), "Scrolled to (0, 500)");
  assert.equal(await says("scroll_to", { x: 0, y: 900 }), "Scrolled to (0, 900)");
  assert.deepEqual(did, ["beside it", "beside it"]);
});

test("a page that falls quiet later: an action may have been done, is not done again, and the next one goes beside the page", async (t) => {
  const { open, page } = await lab(t, HELD);
  const { says } = await open(HOME);
  const did = [];
  onScroll(page(), page().world, () => did.push("in the page"));
  onScroll(page(), page().beside, () => did.push("beside it"));
  assert.equal(await says("scroll_to", { x: 0, y: 1 }), "Scrolled to (0, 1)");
  page().losesAnswers = true;
  assert.match(await says("scroll_to", { x: 0, y: 2 }), /its answer has not come \(the page is not answering\)\. It may have been done, so look at the page before repeating it/);
  assert.equal(await says("scroll_to", { x: 0, y: 3 }), "Scrolled to (0, 3)");
  assert.deepEqual(did, ["in the page", "in the page", "beside it"]);

  // What only reads needs no second call for that.
  const other = await open("https://b.test/");
  assert.match(await other.says("read_page"), /text of https:\/\/b\.test/);
  page().losesAnswers = true;
  assert.match(await other.says("read_page"), /text of https:\/\/b\.test/);
});

// ---------- Back and forward ----------

test("back and forward give the page there, or say that there is none", async (t) => {
  const { open } = await lab(t);
  const { says } = await open(HOME);
  assert.match((await says("go_back")).note, /^The tab still shows the same page: there may be none before it in this tab\.$/);
  await says("navigate", { url: "https://b.test/" });
  const back = await says("go_back");
  assert.deepEqual([back.url, back.note], [HOME, undefined]);
  const on = await says("go_forward");
  assert.deepEqual([on.url, on.note], ["https://b.test/", undefined]);
  assert.match((await says("go_forward")).note, /there may be none after it in this tab\.$/);
});

// Safari's own step passes over the pages that scripts have opened, and an agent's click on a link counts as one: from the
// item it went past the list, to what was there before the list.
test("back goes to the page of the link that the agent clicked, one page at a time", async (t) => {
  const { open } = await lab(t);
  const { says } = await open(HOME);
  const list = leads("https://shop.test/item");
  await says("navigate", { url: list });
  assert.match(await says("click", { selector: "a" }), /^Navigated to: https:\/\/shop\.test\/item/);
  assert.equal((await says("go_back")).url, list);
  assert.equal((await says("go_forward")).url, "https://shop.test/item");
  assert.equal((await says("go_back")).url, list);
  assert.equal((await says("go_back")).url, HOME);
});

test("back leaves a page whose frame has been to other places by itself", async (t) => {
  const { open } = await lab(t);
  const { says } = await open(HOME);
  await says("navigate", { url: "https://news.test/?moved=2" });
  const back = await says("go_back");
  assert.deepEqual([back.url, back.note], [HOME, undefined]);
});

// ---------- Pages that are sealed ----------

test("a page that lets no script into its own world is read beside it", async (t) => {
  const { open } = await lab(t);
  const { says, note } = await open("https://raw.test/file.txt?sealed");
  assert.equal(note, undefined);
  assert.match(await says("read_page"), /text of https:\/\/raw\.test/);
  // The server hears that the page takes no script, and asks for it beside the page.
  assert.equal(await says("evaluate", { script: "document.title" }), "Error: CSP blocked all strategies - the script did not run.");
  assert.equal(await says("evaluate", { script: "document.title", world: "isolated" }), "title of https://raw.test/file.txt?sealed");
  const [own] = await says("list_frames");
  assert.deepEqual([own.url, own.error], ["https://raw.test/file.txt?sealed", undefined]);
});

test("a sealed page that was read does not pass for a silent one: a script is refused at once", async (t) => {
  const { open } = await lab(t);
  const { says } = await open("https://raw.test/file.txt?sealed&hears");
  await says("read_page");
  const answer = await Promise.race([says("evaluate", { script: "document.title" }), sleep(5000, "still waiting for its bridge", { ref: false })]);
  assert.equal(answer, "Error: CSP blocked all strategies - the script did not run.");
});
