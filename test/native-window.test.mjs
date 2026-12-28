#!/usr/bin/env node
/**
 * native-window.js finds the Safari window with the session's tab, shows the tab there and proves
 * it, without running page JavaScript from AppleScript.
 *
 * Real input reaches the tab that is selected in a window, so a wrong window, or a tab that moved
 * between the question and the click, sends a real click into a page of the user's. The two parties
 * that know windows name them by different ids, and the session's window is the one where everything
 * they say agrees. These tests hold the rule that nothing is guessed: with two windows that fit,
 * nothing is selected, and what was selected and not confirmed is given back.
 *
 * Run:  node --test test/native-window.test.mjs
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { matchWindow, oneAtATime, parseWindows, safariWindows, sayWhatHappened, windowsScript } from "../src/native-window.js";
import { fakeWindows, TAB } from "./fake-windows.mjs";

const OURS = 7; // the extension's id for the session's tab
const PAGE = "https://shop.example/cart";
const mail = () => TAB(1, "https://mail.example/", "Mail");
const news = () => TAB(2, "https://news.example/", "News");
const ours = (title = "Cart") => TAB(OURS, PAGE, title);

function open(options) {
  const app = fakeWindows({ session: OURS, ...options });
  let clock = 0; // the waits of the module pass at once, and its deadlines see them pass
  const win = safariWindows({ apple: app.apple, profile: options.profile || "", sleep: async (ms) => { clock += ms; }, now: () => clock });
  return { app, win, show: (how) => win.show(app.ask, how) };
}
const refusal = async (promise) => { try { await promise; } catch (err) { return err; } assert.fail("it was not refused"); };
const changes = (app) => app.log.filter((line) => /^(select|give back)/.test(line));

// ---------- finding the window ----------

test("the window is found, and nothing on the screen changes for it", async () => {
  const { app, win } = open({ windows: [{ id: 11, current: 1, tabs: [mail(), ours()] }, { id: 22, current: 1, tabs: [news()] }] });
  const { window, at } = await win.find(app.ask);
  assert.equal(window.id, 11);
  assert.deepEqual([at.index, at.active], [2, false]);
  assert.deepEqual(app.log, ["ask", "list 2"]);
  assert.deepEqual(app.shows(), { 11: 1, 22: 1 });
});

test("the only window is the one, also when its address is written differently or changes", async () => {
  const { app, win } = open({ windows: [{ id: 11, current: 1, tabs: [mail(), ours()] }] });
  app.after(/^ask$/, () => { app.window(11).tabs[1] = TAB(OURS, `${PAGE}#pay`, "Pay"); });
  const { window, by } = await win.find(app.ask);
  assert.deepEqual([window.id, by], [11, "place"]);
});

test("two windows with the same page at the same place are told apart by what is in front of it", async () => {
  const { win, app } = open({ windows: [
    { id: 11, current: 1, tabs: [news(), TAB(9, PAGE, "Cart")] },
    { id: 22, current: 1, tabs: [mail(), ours()] },
  ] });
  const { window, by } = await win.find(app.ask);
  assert.deepEqual([window.id, by], [22, "titles"]);
});

test("two windows that agree in everything: neither is taken, and nothing is selected", async () => {
  const { app, show } = open({ windows: [
    { id: 11, current: 1, tabs: [mail(), TAB(9, PAGE, "Cart")] },
    { id: 22, current: 1, tabs: [mail(), ours()] },
  ] });
  const err = await refusal(show());
  assert.match(err.message, /two Safari windows show this page at the same place/);
  assert.equal(err.unproven, true, "another proof may still decide");
  assert.deepEqual(changes(app), []);
});

test("a tab already on show is told apart from its twin by the window's frame", async () => {
  const { win, app } = open({ windows: [
    { id: 11, current: 1, tabs: [TAB(9, PAGE, "Cart")], bounds: [40, 60, 900, 700] },
    { id: 22, current: 1, tabs: [ours()] },
  ] });
  const { window, by } = await win.find(app.ask);
  assert.deepEqual([window.id, by], [22, "box"]);
  const piled = open({ windows: [{ id: 11, current: 1, tabs: [TAB(9, PAGE, "Cart")] }, { id: 22, current: 1, tabs: [ours()] }] });
  assert.match((await refusal(piled.show())).message, /two Safari windows show this page/);
});

test("in a profile only the profile's windows count", async () => {
  const { win, app } = open({ profile: "Work", windows: [
    { id: 11, current: 1, tabs: [mail(), TAB(9, PAGE, "Cart")], profile: "Home" },
    { id: 22, current: 1, tabs: [mail(), ours()], profile: "Work" },
  ] });
  assert.equal((await win.find(app.ask)).window.id, 22);
  const none = open({ profile: "Work", windows: [{ id: 11, current: 1, tabs: [mail(), ours()], profile: "Home" }] });
  assert.match((await refusal(none.show())).message, /no Safari window shows this session's tab/);
  assert.deepEqual(changes(none.app), []);
});

test("a window that cannot be read is not passed over as if it were not there", async () => {
  // Safari's Settings, say. For a tab in the background the check after the switch still decides; for
  // one on show there is no such check, so the frame has to agree.
  const { win, app } = open({ windows: [{ id: 5, unread: true }, { id: 22, current: 1, tabs: [ours()] }] });
  const found = await win.find(app.ask);
  assert.deepEqual([found.window.id, found.by], [22, "box"]);
  const at = { index: 1, active: true, url: PAGE, title: "Cart", activeTabTitle: "Cart", windowTabCount: 1, screenGeom: null };
  const rows = [{ id: 5, unread: true }, { id: 22, mine: true, count: 1, current: 1, bounds: [0, 0, 9, 9], url: PAGE, title: "Cart", currentUrl: PAGE, currentTitle: "Cart" }];
  assert.deepEqual(matchWindow(at, rows), { why: "unread" });
});

test("a Mac where the two count a window's tabs differently is not left out", async () => {
  const { app, win } = open({ windows: [{ id: 11, current: 1, tabs: [mail(), ours()] }, { id: 22, current: 1, tabs: [news()] }] });
  const honest = app.ask;
  app.ask = async () => ({ ...await honest(), windowTabCount: 9 });
  assert.equal((await win.find(app.ask)).window.id, 11);
});

test("a page's title cannot write a window of its own into the list", async () => {
  const seen = [];
  const { app, win } = open({ windows: [{ id: 11, current: 1, tabs: [mail(), ours()] }] });
  const plain = app.apple;
  app.apple = (script, options) => { seen.push(script); return plain(script, options); };
  const again = safariWindows({ apple: app.apple });
  await again.find(app.ask);
  await again.find(app.ask);
  const marks = seen.map((script) => /& "([0-9a-f-]{36}f)unread"/.exec(script)[1]);
  assert.notEqual(marks[0], marks[1], "a separator that repeats can be learned from the page");
  assert.ok(win);
  const rows = parseWindows("11<f>true<f>1<f>1<f>0,0,9,9<f>u<f>t<f>u<f>t<r>12<f>unread<r>", { field: "<f>", row: "<r>" });
  assert.deepEqual(rows.map((r) => [r.id, r.unread === true]), [[11, false], [12, true]]);
});

test("a profile's name with a quote and an address with anything in it stay inside the script", () => {
  const script = windowsScript({ index: "2; beep", profile: 'A" & beep & "', field: "F", row: "R" });
  assert.doesNotMatch(script, /tab 2; beep/);
  assert.match(script, /A\\" & beep & \\"/);
});

// ---------- showing the tab ----------

test("a tab in the background is shown, confirmed by the extension, and the user's is given back", async () => {
  const { app, show } = open({ windows: [{ id: 11, current: 1, tabs: [mail(), news(), ours()] }] });
  const shown = await show();
  assert.deepEqual([shown.id, shown.place, shown.count, shown.switched], [11, 3, 3, true]);
  assert.equal(app.selected(11).id, OURS);
  assert.deepEqual(app.log, ["ask", "list 3", "select 3 in 11", "ask"]);
  await shown.giveBack();
  assert.equal(app.selected(11).title, "Mail");
});

test("a tab that is on show stays, and is proven by two equal answers around the list", async () => {
  const { app, show } = open({ windows: [{ id: 11, current: 2, tabs: [mail(), ours()] }] });
  const shown = await show();
  assert.equal(shown.switched, false);
  assert.deepEqual(app.log, ["ask", "list 2", "ask"]);
  await shown.giveBack();
  assert.deepEqual(changes(app), []);
});

test("a tab that left the front of its window while the list was read: its twin elsewhere is not taken for it", async () => {
  const { app, show } = open({ windows: [
    { id: 11, current: 2, tabs: [mail(), TAB(9, PAGE, "Cart")] },
    { id: 22, current: 2, tabs: [mail(), ours()] },
  ] });
  app.after(/^ask$/, () => { app.window(22).current = 1; }); // now only the twin is on show
  const shown = await show();
  assert.equal(shown.id, 22);
  assert.equal(app.selected(22).id, OURS);
});

test("a tab that moved between the question and the switch: the user's tab at its old place is not shown", async () => {
  const { app, show } = open({ windows: [{ id: 11, current: 1, tabs: [mail(), ours()] }] });
  app.after(/^list/, () => { app.window(11).tabs.splice(1, 0, news()); }); // now ours is the third
  const shown = await show();
  assert.equal(shown.place, 3);
  assert.equal(app.selected(11).id, OURS);
  assert.deepEqual(changes(app), ["select 2 in 11", "select 3 in 11"], "the first one found the window changed and selected nothing");
});

test("a tab the extension does not see on show: the tab before it is selected again, and nothing goes out", async () => {
  // The other window's twin was selected: everything AppleScript and the extension said agreed, and
  // still it was the wrong one, as when the title changed just then.
  const { app, show } = open({ windows: [
    { id: 11, current: 1, tabs: [mail(), TAB(9, PAGE, "Cart")] },
    { id: 22, current: 1, tabs: [mail(), ours("Cart (1)")] },
  ] });
  app.after(/^ask$/, () => { app.window(11).tabs[1].title = "Cart (1)"; app.window(22).tabs[1].title = "Cart (2)"; });
  const err = await refusal(show());
  assert.match(err.message, /the extension does not see it on show/);
  assert.equal(err.unproven, true);
  assert.deepEqual(app.shows(), { 11: 1, 22: 1 });
  assert.deepEqual(changes(app), ["select 2 in 11", "give back 1 in 11"]);
});

test("what a tool prepares runs once, before anything changes, and its error leaves the tabs alone", async () => {
  const { app, show } = open({ windows: [{ id: 11, current: 1, tabs: [mail(), ours()] }] });
  await refusal(show({ prepare: async () => { throw new Error("Element not found: #go"); } })).then((err) => {
    assert.match(err.message, /Element not found/);
    assert.equal(err.unproven, undefined, "no other proof brings the element");
  });
  assert.deepEqual(changes(app), []);
  let times = 0;
  app.after(/^list/, () => { app.window(11).tabs.splice(1, 0, news()); });
  await show({ prepare: async () => { times++; } });
  assert.equal(times, 1, "once, also when the tab had to be found twice");
});

test("without the extension, with an old one, or with another tab's receipt, the reason is said", async () => {
  const windows = [{ id: 11, current: 1, tabs: [mail(), ours()] }];
  for (const [extension, words, unproven] of [
    ["off", /extension is not connected/, true],
    ["old", /too old to say where its tab is.*safari_doctor/, true],
    [new Error("Extension timeout"), /did not say where this session's tab is \(Extension timeout\)/, true],
    [new Error("Tab safety: receipt is not valid for this origin."), /^Tab safety: receipt is not valid/, undefined],
  ]) {
    const { app, show } = open({ windows, extension });
    const err = await refusal(show());
    assert.match(err.message, words);
    assert.equal(err.unproven, unproven);
    assert.deepEqual(changes(app), []);
  }
});

test("macOS refusing the question is told as what it is, with the place to allow it", async () => {
  const win = safariWindows({ apple: async () => { throw new Error("Not authorized to send Apple events to Safari. (-1743)"); } });
  const { app } = open({ windows: [{ id: 11, current: 1, tabs: [ours()] }] });
  assert.match((await refusal(win.show(app.ask))).message, /Privacy & Security > Automation/);
});

test("an extension that never answers does not hold the call for longer than its share", async () => {
  const win = safariWindows({ apple: async () => "" });
  const started = Date.now();
  const err = await refusal(win.find(() => new Promise(() => {}), 1000));
  assert.match(err.message, /no answer within 1 s/);
  assert.ok(Date.now() - started < 3000);
});

// ---------- giving the user's tab back ----------

test("the user's own choice meanwhile stays, and a tab that moved along is found by its address", async () => {
  const picked = open({ windows: [{ id: 11, current: 1, tabs: [mail(), news(), ours()] }] });
  const one = await picked.show();
  picked.app.window(11).current = 2; // the user clicked News while the step ran
  await one.giveBack();
  assert.equal(picked.app.selected(11).title, "News");

  // The click closed our own tab, and the user's, behind it, moved one place forward.
  const closed = open({ windows: [{ id: 11, current: 3, tabs: [news(), ours(), mail()] }] });
  const two = await closed.show();
  Object.assign(closed.app.window(11), { tabs: [news(), mail()], current: 1 });
  await two.giveBack();
  assert.equal(closed.app.selected(11).title, "Mail");

  // The click opened a tab right after ours, in front of the user's.
  const opened = open({ windows: [{ id: 11, current: 3, tabs: [news(), ours(), mail()] }] });
  const three = await opened.show();
  opened.app.window(11).tabs.splice(2, 0, TAB(12, "https://shop.example/receipt", "Receipt"));
  await three.giveBack();
  assert.equal(opened.app.selected(11).title, "Mail");
});

// ---------- the check right before an event ----------

const TWO = () => [{ id: 11, current: 1, tabs: [mail(), ours()] }, { id: 22, current: 1, tabs: [news()] }];

test("right before a key: the window in front has to be ours, with our tab in it", async () => {
  const { app, win, show } = open({ windows: TWO(), front: 11 });
  const shown = await show();
  assert.equal(await win.notOnShow(shown, app.ask), "");
  app.front = 22;
  assert.match(await win.notOnShow(shown, app.ask), /another Safari window \(id 22\) is in front of this session's \(id 11\)/);
  assert.equal(await win.notOnShow(shown, app.ask, { front: false }), "", "an event that names its window needs only the tab");
  app.front = 11;
  app.window(11).current = 1;
  assert.match(await win.notOnShow(shown, app.ask), /another tab is selected/);
  assert.match(await win.notOnShow(shown, app.ask, { front: false }), /another tab is selected/);
  app.deaf = /set w to/;
  assert.match(await win.notOnShow(shown, app.ask), /could not check which Safari window is in front/);
  assert.match(await win.notOnShow(shown, app.ask, { front: false }), /could not read which tab is selected/);
});

test("a tab that opened beside ours only moved it: the extension says where it is now", async () => {
  const { app, win, show } = open({ windows: TWO(), front: 11 });
  const shown = await show();
  app.window(11).tabs.unshift(news());
  app.window(11).current = 3; // Safari keeps ours selected, one place on
  assert.equal(await win.notOnShow(shown, app.ask), "");
  assert.equal(shown.place, 3);
  // A new tab that Safari shows at once stands where ours stood, with ours behind it.
  app.window(11).tabs.splice(2, 0, TAB(12, "https://ad.example/", "Ad"));
  assert.match(await win.notOnShow(shown, app.ask), /another tab is selected/);
});

// ---------- one call at a time ----------

test("calls that show a tab wait for each other, and one that gives up does not hold the rest", async () => {
  const turn = oneAtATime();
  const order = [];
  const first = await turn(1000);
  const second = turn(1000).then((done) => { order.push("second"); done(); });
  const gaveUp = await refusal(turn(20));
  assert.match(gaveUp.message, /another call has been using Safari's tabs/);
  const fourth = turn(1000).then((done) => { order.push("fourth"); done(); });
  assert.deepEqual(order, []);
  first();
  await Promise.all([second, fourth]);
  assert.deepEqual(order, ["second", "fourth"]);
});

// ---------- the words ----------

test("a refusal says that nothing happened, and an answer that got lost says it is not certain", () => {
  const say = (message) => sayWhatHappened("Nothing was clicked", new Error(message));
  assert.equal(say("Element not found: #go").message, "Nothing was clicked: Element not found: #go");
  assert.match(say("accessibility-not-granted").message, /^Nothing was clicked: macOS does not allow real clicks .*turn on the program that started Safari MCP .* and turn on safari-helper too if it is in the list\./);
  assert.match(say("ax-dom-not-found (visited 90 nodes)").message, /^Nothing was clicked: .*Try safari_click/);
  assert.match(say("safari-helper not available for accessibility input").message, /^Nothing was clicked: the helper .* did not start/);
  for (const lost of ["ax-press-failed (-25204) on AXButton", "ax-value-failed (-25204) on AXTextField", "accessibility input timeout", "native keyboard timeout"]) {
    assert.match(say(lost).message, /^It is not certain whether this reached the page/);
    assert.doesNotMatch(say(lost).message, /Nothing was/);
  }
  for (const own of ["SCREEN_LOCKED: the Mac's screen is locked", "EXTENSION_ONLY: a real click needs a permission from macOS", "Tab safety: this receipt's tab is closed."]) assert.equal(say(own).message, own);
  const once = say("Element not found: #go");
  assert.equal(sayWhatHappened("Nothing was typed", once), once, "said once");
});

// ---------- the scripts themselves ----------

// A fake answers a script whatever it says, so the one thing it cannot see is a script Safari would
// not understand. osacompile reads a script without running it.
test("AppleScript understands every script the module writes", { skip: process.platform !== "darwin" }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "safari-mcp-scripts-"));
  try {
    const scripts = new Set([windowsScript({ index: 2, profile: "It's \"Work\"", field: "F", row: "R" })]);
    const { app } = open({ windows: [{ id: 11, current: 1, tabs: [mail(), ours()] }] });
    const plain = app.apple;
    const win = safariWindows({ apple: (script, options) => { scripts.add(script); return plain(script, options); }, sleep: async () => {} });
    const shown = await win.show(app.ask);
    await win.notOnShow(shown, app.ask);
    await win.notOnShow(shown, app.ask, { front: false });
    app.window(11).tabs.push(news());
    await shown.giveBack();
    assert.ok(scripts.size >= 7, `${scripts.size} scripts`);
    for (const script of scripts) {
      const file = join(dir, "script.applescript");
      writeFileSync(file, script);
      execFileSync("/usr/bin/osacompile", ["-o", join(dir, "script.scpt"), file], { stdio: "pipe" });
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
