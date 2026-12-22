#!/usr/bin/env node
/**
 * The popover as Safari opens it: popup.html with its own scripts, against a fake background and a server that checks
 * signatures as the real one does. Time is moved by hand, so "after three seconds" is exact and costs nothing.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { NOW } from "../scripts/preview-popup.mjs";
import { fakeBrowser, fakeServer, OTHER_TOKEN, popover, read, sampleStatus, settle, TOKEN } from "./face-harness.mjs";

const LOCAL = { mcpPairedBridgeTokenV1: TOKEN };
/** What the background answers to {action:"getStatus"}, and to anything else. */
const background = (state, more = () => undefined) => (message) => (message.action === "getStatus" ? state : more(message));
const at = (name, changes = {}) => ({ ...sampleStatus(name), ...changes });
const linkedin = { state: "waiting", asks: [{ id: "a3", what: "Sign in to LinkedIn", host: "linkedin.com", since: NOW }] };

// ---------- opening, following, closing ----------

test("the last known state is there at once, before any answer", async () => {
  const session = { mcpFaceLast: { status: at("working in two pages"), at: NOW - 10_000 } };
  const server = fakeServer();
  server.fetch = () => new Promise(() => {});
  const page = await popover({ server, browser: fakeBrowser({ local: { ...LOCAL }, session }) });
  assert.equal(page.sentence(), "Claude is working in 2 pages");
  assert.deepEqual(page.buttons().filter((words) => words === "Stop"), ["Stop"]);
});

test("what is remembered from long ago is not shown as if it were true", async () => {
  const session = { mcpFaceLast: { status: at("working in two pages"), at: NOW - 3 * 60_000 } };
  const server = fakeServer();
  server.fetch = () => new Promise(() => {});
  const page = await popover({ server, browser: fakeBrowser({ local: { ...LOCAL }, session }) });
  assert.equal(page.sentence(), "One moment");
});

test("while it is open it follows the server, and asks nothing while nothing changes", async () => {
  const page = await popover({ server: fakeServer({ status: at("working in one page") }) });
  assert.equal(page.sentence(), "Claude is filling in a form on facebook.com");
  const asked = page.server.asked.length;
  await page.time.pass(20_000);
  assert.deepEqual([page.server.asked.length, page.server.held()], [asked, 1], "one question is held, and no other is asked");

  page.server.change(linkedin);
  await settle();
  assert.deepEqual([page.sentence(), page.detail()], ["Claude needs you", "Sign in to LinkedIn"]);
  assert.equal(page.server.asked.at(-1), "GET /control/v1/watch/2", "it goes on from the revision it has");

  await page.time.pass(25_000);
  page.server.release(); // the server's answer when there was no news for so long
  await settle();
  assert.equal(page.sentence(), "Claude needs you");
  assert.equal(page.server.held(), 1);
});

test("a server that answers at once without news is not asked in a loop", async () => {
  const page = await popover({ server: fakeServer({ status: at("working in one page") }) });
  for (let time = 0; time < 100; time += 1) page.server.release(), await settle();
  assert.ok(page.server.asked.filter((one) => one.includes("/watch/")).length <= 3, String(page.server.asked.length));
  await page.time.pass(1000);
  assert.equal(page.server.held(), 1, "and it goes on after a second");
});

test("nothing runs once it is closed", async () => {
  const page = await popover({ server: fakeServer({ status: at("working in one page") }) });
  page.window.dispatchEvent(new page.window.Event("pagehide"));
  await settle();
  assert.equal(page.server.held(), 0, "the held question is taken back");
  const asked = page.server.asked.length;
  page.server.change(linkedin);
  await page.time.pass(120_000);
  assert.equal(page.server.asked.length, asked);
});

test("\"Connecting\" is said only after three seconds", async () => {
  const server = fakeServer();
  server.fetch = () => new Promise(() => {});
  const page = await popover({ server });
  await page.time.pass(2900);
  assert.equal(page.sentence(), "One moment");
  await page.time.pass(200);
  assert.equal(page.sentence(), "Connecting\u2026");
  assert.deepEqual(page.buttons(), []);
});

test("a server that restarts is not a new state; one that stays away is", async () => {
  const page = await popover({ server: fakeServer({ status: at("working in one page") }) });
  page.server.restart();
  page.server.change({});
  await settle();
  assert.equal(page.sentence(), "Claude is filling in a form on facebook.com");
  assert.equal(page.server.held(), 1, "it signed in again by itself");

  page.server.mode = "off";
  page.server.release();
  await settle();
  await page.time.pass(1000);
  assert.equal(page.sentence(), "Claude is filling in a form on facebook.com", "a moment away changes nothing");
  await page.time.pass(4000);
  assert.equal(page.sentence(), "Claude isn\u2019t open");
  page.server.mode = "new";
  await page.time.pass(5000);
  assert.equal(page.sentence(), "Claude is filling in a form on facebook.com", "and it finds the way back by itself");
});

test("a Safari without storage for the session works the same, only without a memory", async () => {
  const page = await popover({ browser: fakeBrowser({ local: { ...LOCAL }, session: null }), server: fakeServer({ status: at("working in one page") }) });
  assert.equal(page.sentence(), "Claude is filling in a form on facebook.com");
  await page.press("Take Me There");
  assert.equal(page.closed, true);
});

test("sites, tasks and questions are kept in memory only, never on disk", async () => {
  const page = await popover({ server: fakeServer({ status: at("waiting for the person") }) });
  assert.deepEqual(Object.keys(page.browser.storage.local.kept).sort(), ["mcpFaceAgent", "mcpPairedBridgeTokenV1"]);
  assert.equal(page.browser.storage.local.kept.mcpFaceAgent, "Claude");
  assert.match(JSON.stringify(page.browser.storage.session.kept), /linkedin/);
});

// ---------- the buttons ----------

test("Stop stops until the person continues, and a second click does not start it again", async () => {
  const server = fakeServer({ status: at("working in one page") });
  server.order = (path) => {
    if (path === "pause/0") server.change({ state: "paused", paused: { by: "user", until: null, since: NOW }, jobs: [], held: 2, tabs: { open: 1, idle: 1 } });
    if (path === "resume") server.change({ state: "resting", paused: null, held: 0 });
  };
  const page = await popover({ server });
  await page.press("Stop");
  assert.equal(server.asked.filter((one) => one.startsWith("POST")).join(), "POST /control/v1/pause/0");
  assert.deepEqual([page.sentence(), page.detail()], ["You stopped it. Safari is yours", "2 jobs are waiting. The pages stayed as they were."]);
  await page.press("Continue");
  assert.equal(page.sentence(), "You stopped it. Safari is yours", "the click that was meant for Stop");
  await page.time.pass(600);
  await page.press("Continue");
  assert.equal(page.sentence(), "Claude isn\u2019t using Safari now");
  assert.deepEqual(server.asked.filter((one) => one.startsWith("POST")), ["POST /control/v1/pause/0", "POST /control/v1/resume"]);
});

test("Take Me There goes there and closes; back in the popover it is possible to say \"I'm Done\"", async () => {
  const server = fakeServer({ status: at("waiting for the person") });
  const browser = fakeBrowser({ local: { ...LOCAL } });
  const first = await popover({ server, browser });
  assert.deepEqual(first.buttons().slice(0, 2), ["Stop Everything", "Take Me There"]);
  await first.press("Take Me There");
  assert.ok(server.asked.includes("POST /control/v1/show/a3"));
  assert.equal(first.closed, true, "the page is what the person wants to see now");

  const second = await popover({ server, browser });
  assert.deepEqual(second.buttons().slice(0, 2), ["I\u2019m Done", "Take Me There"]);
  server.order = () => server.change({ state: "working", asks: [], jobs: at("working in one page").jobs });
  await second.press("I\u2019m Done");
  assert.ok(server.asked.includes("POST /control/v1/ask/a3/done"));
  assert.equal(second.sentence(), "Claude is filling in a form on facebook.com");
});

test("a row of the list leads to its page", async () => {
  const server = fakeServer({ status: at("working in two pages") });
  const page = await popover({ server });
  page.document.querySelectorAll(".jobs button")[1].click();
  await settle();
  assert.equal(server.asked.find((one) => one.startsWith("POST")), `POST /control/v1/show/${server.status.jobs[1].id}`);
  assert.equal(page.closed, true);
});

test("Close Them closes the pages nobody uses, and only those", async () => {
  const server = fakeServer({ status: at("many pages left behind") });
  server.order = () => server.change({ state: "resting", left: { tabs: 0, hosts: [] } });
  const page = await popover({ server });
  await page.press("Close Them");
  assert.equal(server.asked.find((one) => one.startsWith("POST")), "POST /control/v1/close-tabs/idle");
  assert.equal(page.sentence(), "Claude isn\u2019t using Safari now");
});

test("Fix It tries from both ends, says that it tries, and says when it did not help", async () => {
  const server = fakeServer({ status: at("cannot reach Safari") });
  const page = await popover({ server });
  await page.press("Fix It");
  assert.ok(server.asked.includes("POST /control/v1/reconnect"));
  assert.deepEqual(page.browser.sent.filter((one) => one.action === "setEnabled"), [{ action: "setEnabled", enabled: true }]);
  assert.equal(page.detail(), "Connecting them again\u2026");
  await page.time.pass(6500);
  assert.equal(page.detail(), "Still no answer. Quit Safari and open it again.");
  server.change({ state: "resting", trouble: null });
  await settle();
  assert.equal(page.sentence(), "Claude isn\u2019t using Safari now");
});

test("Allow All Sites asks Safari as the direct answer to the click", async () => {
  const browser = fakeBrowser({ local: { ...LOCAL }, sites: false, background: background({ connected: true, enabled: true, auth: "" }) });
  const page = await popover({ browser });
  assert.equal(page.sentence(), "Safari asks on every site");
  const button = [...page.document.querySelectorAll("button")].find((one) => one.textContent === "Allow All Sites");
  button.click();
  assert.equal(browser.asked, 1, "anything awaited before it, and Safari no longer counts it as the person's click");
  await settle();
  assert.equal(page.sentence(), "Claude isn\u2019t using Safari now");
});

test("when Safari refuses, the way through its settings is told", async () => {
  const browser = fakeBrowser({ local: { ...LOCAL }, sites: false, grant: false, background: background({ connected: true, enabled: true, auth: "" }) });
  const page = await popover({ browser });
  await page.press("Allow All Sites");
  assert.match(page.detail(), /^Safari didn\u2019t allow it\. In Safari\u2019s settings/);
});

test("without the permission Safari is not even asked which page is in front, since that would make it ask the person", async () => {
  let asked = 0;
  const browser = fakeBrowser({ local: { ...LOCAL }, sites: false });
  browser.tabs.query = async () => { asked += 1; return []; };
  await popover({ browser });
  assert.equal(asked, 0);
});

test("a button that did not do what it says says so, until the next one", async () => {
  const server = fakeServer({ status: at("working in one page") });
  const page = await popover({ server });
  server.order = () => { throw new TypeError("Load failed"); };
  await page.press("Stop");
  assert.equal(page.shown(".failed"), "That didn\u2019t work. Try again in a moment.");
  assert.equal(page.sentence(), "Claude is filling in a form on facebook.com", "and nothing is claimed that did not happen");
  server.order = () => server.change({ state: "paused", paused: { by: "user", until: null, since: NOW }, jobs: [] });
  await page.press("Stop");
  assert.equal(page.shown(".failed"), "");
  assert.equal(page.sentence(), "You stopped it. Safari is yours");
});

test("while one press is on its way, another one does nothing", async () => {
  const server = fakeServer({ status: at("working in one page") });
  let answer;
  const { fetch } = server;
  server.fetch = async (address, init) => {
    if (init?.method === "POST") await new Promise((resolve) => { answer = resolve; });
    return fetch(address, init);
  };
  const page = await popover({ server });
  await page.press("Stop");
  assert.equal(page.document.querySelector(".face").hasAttribute("data-busy"), true);
  const sent = server.asked.length;
  await page.press("Take Me There");
  assert.equal(server.asked.length, sent);
  answer();
  await settle();
  assert.equal(page.document.querySelector(".face").hasAttribute("data-busy"), false);
});

// ---------- an older server, no server ----------

test("with a server from before the control routes, the switch in the background still stops and starts", async () => {
  let enabled = true;
  const browser = fakeBrowser({
    local: { ...LOCAL },
    background: (message) => {
      if (message.action === "setEnabled") { enabled = message.enabled; return { ok: true }; }
      return message.action === "getStatus" ? { connected: enabled, enabled, auth: "" } : undefined;
    },
  });
  const page = await popover({ browser, server: fakeServer({ mode: "old" }) });
  assert.equal(page.sentence(), "Claude is connected to Safari");
  await page.press("Stop");
  assert.deepEqual([page.sentence(), browser.storage.local.kept.mcpEnabled, enabled], ["You stopped it. Safari is yours", false, false]);
  await page.time.pass(600);
  await page.press("Continue");
  assert.deepEqual([browser.storage.local.kept.mcpEnabled, enabled], [true, true]);
  await page.time.pass(5000);
  assert.equal(page.sentence(), "Claude is connected to Safari");
  assert.ok(page.server.asked.every((one) => one === "GET /control/v1/challenge"), "nothing else is asked of an old server");
});

test("an older server that works through another profile: a moment of patience, then the plain truth", async () => {
  const page = await popover({
    browser: fakeBrowser({ local: { ...LOCAL }, background: background({ connected: false, enabled: true, auth: "" }) }),
    server: fakeServer({ mode: "old" }),
  });
  assert.equal(page.sentence(), "One moment", "the background may only be starting");
  await page.time.pass(4000);
  assert.equal(page.sentence(), "Claude isn\u2019t using Safari here");
});

test("with no server at all it says so at once, and connects when there is one", async () => {
  const server = fakeServer({ mode: "off" });
  const page = await popover({ server });
  assert.equal(page.sentence(), "Claude isn\u2019t connected");
  assert.match(page.detail(), /^Open it and it connects by itself\./);
  server.mode = "new";
  await page.time.pass(5000);
  assert.equal(page.sentence(), "Claude isn\u2019t using Safari now");
});

// ---------- the code ----------

const unpaired = (answer) => fakeBrowser({
  background: background({ connected: false, enabled: true, auth: "unpaired" }, (message) => (message.action === "pairBridge" ? answer(message.code) : undefined)),
});

test("the form for the code opens from a small link, and speaks to the background as before", async () => {
  let reply = { ok: false, error: "That pairing code has expired. Run npx safari-mcp pair for a new one." };
  const browser = unpaired(() => reply);
  const page = await popover({ browser });
  assert.equal(page.sentence(), "Almost done. Just connect Claude");
  assert.ok(page.document.querySelector("#code").closest("[hidden]"), "the field is out of the way");
  await page.press("I Have a Code");
  const field = page.document.querySelector("#code");
  assert.equal(page.document.activeElement, field);

  field.value = "48291376";
  field.dispatchEvent(new page.window.Event("input", { bubbles: true }));
  assert.equal(field.value, "4829-1376");
  await page.press("Connect");
  assert.deepEqual(browser.sent.at(-1), { action: "pairBridge", code: "4829-1376" });
  assert.equal(page.shown(".answer"), "That code no longer works. Ask for a new one.");

  reply = { ok: true };
  browser.storage.local.kept.mcpPairedBridgeTokenV1 = TOKEN; // what the background does with a code that fits
  await page.press("Connect");
  assert.equal(page.sentence(), "Claude isn\u2019t using Safari now", "the popover goes on by itself");
  assert.match(page.detail(), /^It\u2019s connected\./);
  assert.equal(page.shown(".code label"), "", "and the form is gone");
});

test("an empty form asks for the code instead of sending nothing", async () => {
  const browser = unpaired(() => assert.fail("nothing to send"));
  const page = await popover({ browser });
  await page.press("I Have a Code");
  await page.press("Connect");
  assert.equal(page.shown(".answer"), "Type the code first.");
});

test("the code can be typed with any keyboard layout, and pasted in any form", async () => {
  const page = await popover({ browser: unpaired(() => ({ ok: true })) });
  await page.press("I Have a Code");
  const field = page.document.querySelector("#code");
  // The keys of 4 8 2 9 as an Arabic layout, a French one, a Hebrew one with a letter, and a plain one send them.
  const typed = [["\u0664", "Digit4"], ["_", "Digit8"], ["\u00e9", "Digit2"], ["\u00e7", "Digit9"]];
  for (const [key, code] of typed) {
    const event = await page.key(key, { target: field, code });
    assert.equal(event.defaultPrevented, true, `${key} would not be a digit`);
  }
  assert.equal(field.value, "4829");
  await page.key("\u05dc", { target: field, code: "KeyK" });
  assert.equal(field.value, "4829-K", "an older server gives letters as well");
  const plain = await page.key("7", { target: field, code: "Digit7" });
  assert.equal(plain.defaultPrevented, false, "what the browser types correctly by itself is left to it");
  const copy = await page.key("c", { target: field, code: "KeyC", metaKey: true });
  assert.equal(copy.defaultPrevented, false, "shortcuts stay shortcuts");
  for (const [pasted, shown] of [[" 4829 1376 ", "4829-1376"], ["4829\u20111376\n", "4829-1376"], ["\u0664\u0668\u0662\u0669\u0661\u0663\u0667\u0666", "4829-1376"], ["\uff14829-1376-99", "4829-1376"], ["k7qf 3mzd", "K7QF-3MZD"]]) {
    field.value = pasted;
    field.dispatchEvent(new page.window.Event("input", { bubbles: true }));
    assert.equal(field.value, shown);
  }
});

test("a key that no longer fits is told as a new connection, not as a fault", async () => {
  const page = await popover({
    server: fakeServer({ token: OTHER_TOKEN }),
    browser: fakeBrowser({ local: { ...LOCAL }, background: background({ connected: false, enabled: true, auth: "rejected" }) }),
  });
  assert.equal(page.sentence(), "Claude has to be connected again");
});

// ---------- keyboard, VoiceOver, languages ----------

test("Return presses the main button; Escape leaves the form first and then the popover", async () => {
  const server = fakeServer({ status: at("waiting for the person") });
  const page = await popover({ server });
  await page.key("Enter", { target: page.document.body });
  assert.ok(server.asked.includes("POST /control/v1/show/a3"));

  const code = await popover({ browser: unpaired(() => ({ ok: true })) });
  await code.press("I Have a Code");
  await code.key("Escape");
  assert.deepEqual([code.shown(".code label"), code.closed], ["", false]);
  await code.key("Escape");
  assert.equal(code.closed, true);
});

test("Return does nothing when there is no main button, and never presses Stop", async () => {
  const server = fakeServer({ status: at("working in one page") });
  const page = await popover({ server });
  await page.key("Enter", { target: page.document.body });
  assert.equal(server.asked.some((one) => one.startsWith("POST")), false);
});

test("VoiceOver hears the new sentence and keeps its place", async () => {
  const page = await popover({ server: fakeServer({ status: at("working in two pages") }) });
  const live = page.document.querySelector(".sentence").parentElement;
  assert.deepEqual(["role", "aria-live", "aria-atomic"].map((name) => live.getAttribute(name)), ["status", "polite", "true"]);
  assert.ok(live.contains(page.document.querySelector(".detail")), "what is asked is read with the sentence");
  assert.equal(live.querySelectorAll("button").length, 0, "buttons are not read again with every change");
  assert.equal(page.document.querySelector(".mark").getAttribute("aria-hidden"), "true");
  for (const button of page.document.querySelectorAll("button")) assert.ok(button.getAttribute("type"), button.textContent);

  const stop = [...page.document.querySelectorAll("button")].find((one) => one.textContent === "Stop");
  stop.focus();
  page.server.change({ jobs: at("working in many pages, one of them in front").jobs });
  await settle();
  assert.equal(page.sentence(), "Claude is working in 7 pages");
  assert.equal(page.document.querySelector(".sentence").parentElement, live, "the same element, with other words");
  assert.equal(page.document.activeElement, stop, "the focus does not jump");
});

test("the same words are not written twice, so nothing is announced again", async () => {
  const page = await popover({ server: fakeServer({ status: at("working in two pages") }) });
  let changes = 0;
  const observer = new page.window.MutationObserver((records) => { changes += records.length; });
  observer.observe(page.document.querySelector(".sentence").parentElement, { childList: true, characterData: true, subtree: true });
  page.server.change({ tabs: { open: 5, idle: 3 } });
  await settle();
  assert.equal(changes, 0);
});

test("in Hebrew the page reads from right to left, and a name from outside keeps its own direction", async () => {
  const page = await popover({
    browser: fakeBrowser({ lang: "he", local: { ...LOCAL } }), server: fakeServer({ status: at("working in one page") }), language: "he-IL",
  });
  assert.deepEqual([page.document.documentElement.lang, page.document.documentElement.dir], ["he", "rtl"]);
  const [site] = page.document.querySelectorAll(".sentence bdi");
  assert.equal(site.textContent, "facebook.com");
  assert.equal(site.className, "whole", "and is not cut in two at the end of a line");
});

test("text from a web page is text, whatever it looks like", async () => {
  const status = at("working in one page");
  status.jobs[0].task = "<img src=x onerror=alert(1)><b>Buy</b>";
  const page = await popover({ server: fakeServer({ status }) });
  assert.equal(page.document.querySelectorAll(".face img, .face b").length, 0);
  assert.equal(page.detail(), "<img src=x onerror=alert(1)><b>Buy</b>");
});

test("the page in front is named only when the background says that an agent holds it", async () => {
  for (const owned of [true, false]) {
    const browser = fakeBrowser({
      local: { ...LOCAL }, tabs: [{ id: 7, url: "https://www.facebook.com/messages?token=1" }],
      background: background({ connected: true, enabled: true, auth: "" }, (message) => (message.type === "mcpFacePage" ? { owned } : undefined)),
    });
    const page = await popover({ browser, server: fakeServer({ status: at("working in one page") }) });
    assert.equal(page.sentence(), owned ? "Claude is filling in a form here" : "Claude is filling in a form on facebook.com");
    assert.deepEqual(browser.sent.find((one) => one.type === "mcpFacePage"), { type: "mcpFacePage", tabId: 7 });
  }
});

// ---------- the look ----------

test("nothing in the popover moves by itself", () => {
  const css = read("popup/popup.css");
  const scripts = ["popup/popup.js", "popup/render.js", "popup/state.js", "popup/control.js"].map(read).join("\n");
  assert.doesNotMatch(css, /infinite|animation-iteration-count/);
  assert.doesNotMatch(scripts, /setInterval|requestAnimationFrame|\.animate\(/);
  const outside = css.replace(/@media \(prefers-reduced-motion: no-preference\) \{[\s\S]*?\n\}/, "");
  assert.notEqual(outside, css, "the one animation is written for people who did not ask for less motion");
  assert.doesNotMatch(outside, /animation|@keyframes/);
});

test("the look follows Safari's own colors in light and dark, and paints no page of its own", () => {
  const css = read("popup/popup.css");
  assert.match(css, /color-scheme: light dark/);
  assert.doesNotMatch(css, /#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(/i, "no color that would stay the same in the dark");
  assert.doesNotMatch(css, /(^|\})\s*(html|body|:root)[^{]*\{[^}]*background/, "the popover's own material shows through");
  assert.doesNotMatch(css, /outline:\s*(none|0)/, "the focus stays visible");
  assert.doesNotMatch(css, /\b(margin|padding|border|inset)-(left|right)\b|text-align: (left|right)/, "Hebrew needs no second style sheet");
});

test("the popover loads nothing from outside and carries no code in its page", () => {
  assert.doesNotMatch(read("popup/popup.html"), /https?:|<script(?![^>]*src=)|style=|onclick/);
});
