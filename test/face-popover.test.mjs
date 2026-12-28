#!/usr/bin/env node
/**
 * The popover as Safari opens it: popup.html with its own scripts, against a fake background and a server that checks
 * signatures as the real one does. Time is moved by hand, so "after three seconds" is exact and costs nothing.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { NOW } from "../scripts/preview-popup.mjs";
import { backgroundPage, fakeBrowser, fakeServer, OTHER_TOKEN, popover, read, runCode, sampleStatus, settle, TOKEN } from "./face-harness.mjs";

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
  assert.equal(page.sentence(), "Claude is working in 2 pages.");
  assert.deepEqual(page.buttons().filter((words) => words === "stop it"), ["stop it"]);
});

test("what is remembered from long ago is not shown as if it were true", async () => {
  const session = { mcpFaceLast: { status: at("working in two pages"), at: NOW - 3 * 60_000 } };
  const server = fakeServer();
  server.fetch = () => new Promise(() => {});
  const page = await popover({ server, browser: fakeBrowser({ local: { ...LOCAL }, session }) });
  assert.equal(page.sentence(), "One moment.");
});

test("while it is open it follows the server, and asks nothing while nothing changes", async () => {
  const page = await popover({ server: fakeServer({ status: at("working in one page") }) });
  assert.equal(page.sentence(), "Claude is filling in a form on facebook.com.");
  const asked = page.server.asked.length;
  await page.time.pass(20_000);
  assert.deepEqual([page.server.asked.length, page.server.held()], [asked, 1], "one question is held, and no other is asked");

  page.server.change(linkedin);
  await settle();
  assert.deepEqual([page.sentence(), page.detail()], ["Claude needs you on linkedin.com.", "Sign in to LinkedIn."]);
  assert.equal(page.server.asked.at(-1), "GET /control/v1/watch/2", "it goes on from the revision it has");

  await page.time.pass(25_000);
  page.server.release(); // the server's answer when there was no news for so long
  await settle();
  assert.equal(page.sentence(), "Claude needs you on linkedin.com.");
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
  assert.equal(page.sentence(), "One moment.");
  await page.time.pass(200);
  assert.equal(page.sentence(), "Connecting\u2026");
  assert.deepEqual(page.buttons(), []);
});

test("a server that restarts is not a new state; one that stays away is", async () => {
  const page = await popover({ server: fakeServer({ status: at("working in one page") }) });
  page.server.restart();
  page.server.change({});
  await settle();
  assert.equal(page.sentence(), "Claude is filling in a form on facebook.com.");
  assert.equal(page.server.held(), 1, "it signed in again by itself");

  page.server.mode = "off";
  page.server.release();
  await settle();
  await page.time.pass(1000);
  assert.equal(page.sentence(), "Claude is filling in a form on facebook.com.", "a moment away changes nothing");
  await page.time.pass(4000);
  assert.equal(page.sentence(), "Claude isn\u2019t open.");
  page.server.mode = "new";
  await page.time.pass(5000);
  assert.equal(page.sentence(), "Claude is filling in a form on facebook.com.", "and it finds the way back by itself");
});

test("a Safari without storage for the session works the same, only without a memory", async () => {
  const page = await popover({ browser: fakeBrowser({ local: { ...LOCAL }, session: null }), server: fakeServer({ status: at("working in one page") }) });
  assert.equal(page.sentence(), "Claude is filling in a form on facebook.com.");
  await page.press("go there");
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
  await page.press("stop it");
  assert.equal(server.asked.filter((one) => one.startsWith("POST")).join(), "POST /control/v1/pause/0");
  assert.deepEqual([page.sentence(), page.shown(".note")], ["You stopped it. Safari is yours.", "2 jobs are waiting"]);
  await page.press("let Claude go on");
  assert.equal(page.sentence(), "You stopped it. Safari is yours.", "the click that was meant for stopping");
  await page.time.pass(600);
  await page.press("let Claude go on");
  assert.equal(page.sentence(), "Claude isn\u2019t using Safari now.");
  assert.deepEqual(server.asked.filter((one) => one.startsWith("POST")), ["POST /control/v1/pause/0", "POST /control/v1/resume"]);
});

test("\"Take me there\" goes there and closes; back in the popover it is possible to say that it is done", async () => {
  const server = fakeServer({ status: at("waiting for the person") });
  const browser = fakeBrowser({ local: { ...LOCAL } });
  const first = await popover({ server, browser });
  assert.deepEqual(first.buttons(), ["Take me there", "stop everything"]);
  await first.press("Take me there");
  assert.ok(server.asked.includes("POST /control/v1/show/a3"));
  assert.equal(first.closed, true, "the page is what the person wants to see now");

  const second = await popover({ server, browser });
  assert.deepEqual(second.buttons(), ["Take me there", "let Claude go on"]);
  await second.time.pass(600);
  server.order = () => server.change({ state: "working", asks: [], jobs: at("working in one page").jobs });
  await second.press("let Claude go on");
  assert.ok(server.asked.includes("POST /control/v1/ask/a3/done"));
  assert.equal(second.sentence(), "Claude is filling in a form on facebook.com.");
});

test("a double click answers the question that was there, and not the next one, which nobody has read", async () => {
  const [one, two] = [["a3", "Sign in"], ["b7", "Pay 4,800"]].map(([id, what]) => ({ id, what, host: "shop.example", since: NOW }));
  const server = fakeServer({ status: at("waiting for the person", { asks: [one, two] }) });
  server.order = (path) => {
    if (path.startsWith("ask/")) server.change({ asks: server.status.asks.filter((ask) => path !== `ask/${ask.id}/done`) });
  };
  const browser = fakeBrowser({
    local: { ...LOCAL }, tabs: [{ id: 7, url: "https://shop.example/pay" }], background: background({ connected: true, enabled: true }, () => ({ owned: true })),
  });
  const page = await popover({ server, browser });
  const answered = () => server.asked.filter((asked) => asked.includes("/ask/")).map((asked) => asked.split("/")[4]);
  const go = "let Claude go on";
  await page.press(go);
  assert.deepEqual(answered(), [], "it has only just appeared");
  await page.time.pass(600);
  await page.press(go);
  await page.time.pass(200);
  await page.press(go);
  assert.deepEqual([answered(), page.detail()], [["a3"], "Pay 4,800."]);
  await page.time.pass(400);
  await page.key("Enter", { repeat: true }); // the key is still held down
  assert.deepEqual(answered(), ["a3"]);
  await page.key("Enter");
  assert.deepEqual(answered(), ["a3", "b7"]);
});

test("Stop is never kept waiting by a question that changes beside it", async () => {
  const [one, two] = [["a3", "Sign in"], ["b7", "Pay 4,800"]].map(([id, what]) => ({ id, what, host: "shop.example", since: NOW }));
  const server = fakeServer({ status: at("waiting for the person", { asks: [one] }) });
  const page = await popover({ server });
  server.change({ asks: [two] });
  await settle();
  await page.press("Take me there");
  await page.press("stop everything");
  assert.deepEqual(server.asked.filter((asked) => asked.startsWith("POST")), ["POST /control/v1/pause/0"]);
});

test("\"let Claude go on\" is true also when everything was stopped a moment before", async () => {
  const server = fakeServer({ status: at("waiting for the person") });
  const browser = fakeBrowser({ local: { ...LOCAL } });
  await (await popover({ server, browser })).press("Take me there");
  const page = await popover({ server, browser });
  await page.time.pass(600);
  server.order = (path) => {
    // Stopped with the keys or in the terminal, and the news is still on its way here.
    if (path === "ask/a3/done") server.change({ state: "paused", paused: { by: "user", until: null, since: NOW }, asks: [], jobs: [] });
    if (path === "resume") server.change({ state: "working", paused: null, jobs: at("working in one page").jobs });
  };
  await page.press("let Claude go on");
  assert.deepEqual(server.asked.filter((one) => one.startsWith("POST")).slice(-2), ["POST /control/v1/ask/a3/done", "POST /control/v1/resume"]);
  assert.equal(page.sentence(), "Claude is filling in a form on facebook.com.");
});

test("a row of the list leads to its page", async () => {
  const server = fakeServer({ status: at("working in two pages") });
  const page = await popover({ server });
  page.document.querySelectorAll(".jobs button")[1].click();
  await settle();
  assert.equal(server.asked.find((one) => one.startsWith("POST")), `POST /control/v1/show/${server.status.jobs[1].id}`);
  assert.equal(page.closed, true);
});

test("the rows stand still while several agents work, and a click that was meant for one does not go to the next", async () => {
  const server = fakeServer({ status: at("working in many pages, one of them in front") });
  const page = await popover({ server });
  const all = server.status.jobs, rows = () => [...page.document.querySelectorAll(".jobs .task")].map((row) => row.textContent);
  const before = rows();
  server.change({ jobs: [...all].reverse().map((job) => (job === all[6] ? { ...job, doing: "filling" } : job)) }); // another page was used last
  await settle();
  assert.deepEqual(rows(), before);
  server.change({ jobs: all.filter((job) => job !== all[1]) }); // the page in the second row is done
  await settle();
  assert.deepEqual(rows().map((row, index) => row === before[index]), [true, false, true]);
  const second = () => page.document.querySelectorAll(".jobs button")[1];
  second().click();
  await settle();
  assert.deepEqual(server.asked.filter((one) => one.startsWith("POST")), [], "nobody has read this row yet");
  await page.time.pass(600);
  second().click();
  await settle();
  assert.equal(server.asked.find((one) => one.startsWith("POST")), `POST /control/v1/show/${all[3].id}`);
});

test("\"close them\" closes the pages nobody uses, and only those", async () => {
  const server = fakeServer({ status: at("many pages left behind") });
  server.order = () => server.change({ state: "resting", left: { tabs: 0, hosts: [] } });
  const page = await popover({ server });
  await page.press("close them");
  assert.equal(server.asked.find((one) => one.startsWith("POST")), "POST /control/v1/close-tabs/idle");
  assert.equal(page.sentence(), "Claude isn\u2019t using Safari now.");
});

test("\"Connect them again\" tries from both ends, says that it tries, and says when it did not help", async () => {
  const server = fakeServer({ status: at("cannot reach Safari") });
  const page = await popover({ server });
  await page.press("Connect them again");
  assert.ok(server.asked.includes("POST /control/v1/reconnect"));
  assert.deepEqual(page.browser.sent.filter((one) => one.action === "setEnabled"), [{ action: "setEnabled", enabled: true }]);
  assert.deepEqual(page.buttons(), ["Connecting\u2026"]);
  await page.time.pass(6500);
  assert.equal(page.detail(), "Still no answer. Quit Safari and open it again.");
  assert.deepEqual(page.buttons(), ["Try again"]);
  server.change({ state: "resting", trouble: null });
  await settle();
  assert.equal(page.sentence(), "Claude isn\u2019t using Safari now.");
});

test("\"allow all sites\" asks Safari as the direct answer to the click", async () => {
  const browser = fakeBrowser({ local: { ...LOCAL }, sites: false, background: background({ connected: true, enabled: true, auth: "" }) });
  const page = await popover({ browser });
  assert.equal(page.sentence(), "Safari asks on every site.");
  const button = [...page.document.querySelectorAll("button")].find((one) => one.textContent === "allow all sites");
  button.click();
  assert.equal(browser.asked, 1, "anything awaited before it, and Safari no longer counts it as the person's click");
  await settle();
  assert.equal(page.sentence(), "Claude isn\u2019t using Safari now.");
});

test("a profile an agent may be waiting for offers it as well, also after it went to rest", async () => {
  const state = { connected: false, perhaps: true, enabled: true, auth: "", role: "idle" };
  const browser = fakeBrowser({ local: { ...LOCAL, mcpRole: "idle" }, sites: false, background: background(state) });
  const page = await popover({ browser });
  assert.deepEqual([page.sentence(), page.buttons()], ["Safari asks on every site.", ["allow all sites"]]);
  await page.press("allow all sites");
  assert.equal(page.sentence(), "Claude isn\u2019t using Safari now.");

  const other = fakeBrowser({ local: { ...LOCAL, mcpRole: "idle" }, sites: false, background: background({ ...state, perhaps: false }) });
  assert.equal((await popover({ browser: other })).sentence(), "Claude isn\u2019t using Safari now.", "nobody waits for this one");
});

test("when Safari refuses, the way through its settings is told", async () => {
  const browser = fakeBrowser({ local: { ...LOCAL }, sites: false, grant: false, background: background({ connected: true, enabled: true, auth: "" }) });
  const page = await popover({ browser });
  await page.press("allow all sites");
  assert.equal(page.sentence(), "Safari didn\u2019t allow it.");
  assert.match(page.detail(), /^In its settings, under Extensions, /);
  assert.deepEqual(page.buttons(), ["Try again"]);
});

test("what Safari has written down counts, not what it answers", async () => {
  const browser = fakeBrowser({ local: { ...LOCAL }, sites: "denied", background: background({ connected: true, enabled: true, auth: "" }) });
  const page = await popover({ browser });
  await page.press("allow all sites");
  assert.equal(page.sentence(), "Safari didn\u2019t allow it.");
  browser.sites = true; // the person has been to its settings
  await page.press("Try again");
  assert.equal(page.sentence(), "Claude isn\u2019t using Safari now.");
});

test("a permission that Safari counts as given while it shows no page is not one", async () => {
  const state = { connected: true, enabled: true, auth: "", shut: true };
  const page = await popover({ browser: fakeBrowser({ local: { ...LOCAL }, background: (note) => (note.action === "getStatus" ? state : undefined) }) });
  assert.equal(page.sentence(), "Safari didn\u2019t allow it.");
  await page.press("Try again");
  assert.equal(page.sentence(), "Safari didn\u2019t allow it.");
  state.shut = false; // the person has been to its settings
  await page.press("Try again");
  assert.equal(page.sentence(), "Claude isn\u2019t using Safari now.");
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
  await page.press("stop it");
  assert.equal(page.shown(".failed"), "That didn\u2019t work. Try again in a moment.");
  assert.equal(page.sentence(), "Claude is filling in a form on facebook.com.", "and nothing is claimed that did not happen");
  server.order = () => server.change({ state: "paused", paused: { by: "user", until: null, since: NOW }, jobs: [] });
  await page.press("stop it");
  assert.equal(page.shown(".failed"), "");
  assert.equal(page.sentence(), "You stopped it. Safari is yours.");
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
  await page.press("stop it");
  assert.equal(page.document.querySelector(".face").hasAttribute("data-busy"), true);
  const sent = server.asked.length;
  await page.press("go there");
  assert.equal(server.asked.length, sent);
  answer();
  await settle();
  assert.equal(page.document.querySelector(".face").hasAttribute("data-busy"), false);
});

test("stopping waits for nothing: neither for a page that is still being shown nor for one that is being closed", async () => {
  for (const [first, path, status] of [["Take me there", "show/a3", linkedin], ["close them", "close-tabs/idle", { left: { tabs: 2, hosts: [] } }]]) {
    const slow = {}; // what the server still works on
    const server = fakeServer({ status: at("working in one page", status) });
    server.order = (one) => {
      if (one === "pause/0") server.change({ state: "paused", paused: { by: "user", until: null, since: NOW }, asks: [], jobs: [], left: null });
      return one !== path;
    };
    const { fetch } = server;
    server.fetch = async (address, init) => {
      const name = /(show|close-tabs|pause)\/\w+$/.exec(address)?.[1];
      if (name) await new Promise((resolve) => { slow[name] = resolve; });
      return fetch(address, init);
    };
    const page = await popover({ server });
    const busy = () => page.document.querySelector(".face").dataset.busy;
    await page.press(first);
    assert.equal(busy(), path.split("/")[0].replace("close-tabs", "close"));
    await page.press(status === linkedin ? "stop everything" : "stop it");
    assert.equal(busy(), "pause", "the server hears of it now");
    slow[path.split("/")[0]](); // the first one ends before the server has answered, and did not work
    await settle();
    assert.deepEqual([page.closed, page.shown(".failed")], [false, ""], "the popover stays open for the stop, and speaks of nothing else");
    slow.pause();
    await settle();
    assert.equal(page.sentence(), "You stopped it. Safari is yours.");
    assert.equal(busy(), undefined);
  }
});

test("a page that comes to the front after a stop leaves the popover open, which says how to go on", async () => {
  const server = fakeServer({ status: at("working in one page", linkedin) });
  server.order = (path) => { if (path === "pause/0") server.change({ state: "paused", paused: { by: "user", until: null, since: NOW } }); };
  const { fetch } = server;
  let shown;
  server.fetch = async (address, init) => {
    if (address.includes("/show/")) await new Promise((resolve) => { shown = resolve; });
    return fetch(address, init);
  };
  const page = await popover({ server });
  await page.press("Take me there");
  await page.press("stop everything");
  shown();
  await settle();
  assert.deepEqual([page.closed, page.sentence(), page.buttons()[0]], [false, "You stopped it. Safari is yours.", "let Claude go on"]);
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
  assert.equal(page.sentence(), "Claude is connected to Safari.");
  await page.press("stop it");
  assert.deepEqual([page.sentence(), browser.storage.local.kept.mcpEnabled, enabled], ["You stopped it. Safari is yours.", false, false]);
  await page.time.pass(600);
  await page.press("let Claude go on");
  assert.deepEqual([browser.storage.local.kept.mcpEnabled, enabled], [true, true]);
  await page.time.pass(5000);
  assert.equal(page.sentence(), "Claude is connected to Safari.");
  assert.ok(page.server.asked.every((one) => one === "GET /control/v1/challenge"), "nothing else is asked of an old server");
});

test("an older server that works through another profile: a moment of patience, then the plain truth", async () => {
  const page = await popover({
    browser: fakeBrowser({ local: { ...LOCAL }, background: background({ connected: false, enabled: true, auth: "" }) }),
    server: fakeServer({ mode: "old" }),
  });
  assert.equal(page.sentence(), "One moment.", "the background may only be starting");
  await page.time.pass(4000);
  assert.equal(page.sentence(), "Claude isn\u2019t using Safari here.");
});

test("with no server at all it says so at once, and connects when there is one", async () => {
  const server = fakeServer({ mode: "off" });
  const page = await popover({ server });
  assert.deepEqual([page.sentence(), page.detail()], ["Claude isn\u2019t connected yet.", "Open it and it connects by itself."]);
  assert.match(page.shown(".note"), /^If it\u2019s open already, /);
  server.mode = "new";
  await page.time.pass(5000);
  assert.equal(page.sentence(), "Claude isn\u2019t using Safari now.");
});

test("a key that arrives while it is open reaches the background at once too, not after a minute", async () => {
  let key = "";
  let back = null;
  const browser = fakeBrowser({
    native: async () => (key ? { ok: true, token: key } : { ok: false }), background: (message) => back?.message(message),
  });
  const server = fakeServer();
  back = await backgroundPage({ server, browser });
  const page = await popover({ server, browser });
  const pass = async (ms) => { for (let time = 0; time < ms; time += 250) for (const { time: one } of [back, page]) await one.pass(250); };
  await pass(8000);
  assert.equal(page.sentence(), "Claude is almost connected.");
  key = TOKEN;
  for (let time = 0; time < 24 && page.sentence() === "Claude is almost connected."; time += 1) await pass(250);
  assert.equal(page.sentence(), "Claude isn\u2019t using Safari now.");
  await pass(2500);
  assert.equal(runCode(back.window, "isConnected"), true, "the popover says that all is well, and no call of an agent can reach Safari");
});

test("the background is asked until it is there, and in a profile where no agent works only twice", async () => {
  const state = { connected: false, enabled: true, auth: "" };
  const asked = async (local, there = Infinity) => {
    let questions = 0;
    const answer = background(state);
    const browser = fakeBrowser({
      local, background: (message) => {
        if (message.action === "getStatus") state.connected = (questions += 1) >= there;
        return answer(message);
      },
    });
    const page = await popover({ browser });
    await page.time.pass(30_000);
    return questions;
  };
  assert.equal(await asked({ ...LOCAL }, 4), 4);
  assert.ok(await asked({ ...LOCAL }) <= 8, "less and less often");
  assert.equal(await asked({ ...LOCAL, mcpRole: "idle" }), 2);
});

// ---------- the code ----------

const unpaired = (answer) => fakeBrowser({
  background: background({ connected: false, enabled: true, auth: "unpaired" }, (message) => (message.action === "pairBridge" ? answer(message.code) : undefined)),
});

test("the field for the code opens from the word that asks for it, and speaks to the background as before", async () => {
  let reply = { ok: false, error: "That pairing code has expired. Run npx safari-mcp pair for a new one." };
  const browser = unpaired(() => reply);
  const page = await popover({ browser });
  assert.equal(page.sentence(), "Claude is almost connected.");
  assert.ok(page.document.querySelector("#code").closest("[hidden]"), "the field is out of the way");
  const opener = page.document.querySelector(".say .word");
  assert.equal(opener.getAttribute("aria-expanded"), "false");
  await page.press("I have a code");
  const field = page.document.querySelector("#code");
  assert.equal(page.document.activeElement, field);
  assert.equal(opener.getAttribute("aria-expanded"), "true");

  field.value = "48291376";
  field.dispatchEvent(new page.window.Event("input", { bubbles: true }));
  assert.equal(field.value, "4829-1376");
  await page.press("Connect");
  assert.deepEqual(browser.sent.at(-1), { action: "pairBridge", code: "4829-1376" });
  assert.equal(page.shown(".answer"), "That code no longer works. Ask for a new one.");

  reply = { ok: true };
  browser.storage.local.kept.mcpPairedBridgeTokenV1 = TOKEN; // what the background does with a code that fits
  await page.press("Connect");
  assert.equal(page.sentence(), "Claude isn\u2019t using Safari now.", "the popover goes on by itself");
  assert.equal(page.detail(), "It\u2019s ready. Just ask it for something.");
  assert.equal(page.shown(".code label"), "", "and the form is gone");
  assert.equal(page.document.querySelector("[aria-expanded]"), null);
});

test("a code that is typed at once finds its field: the setup says \"click the icon, type the code and press Return\"", async () => {
  const browser = unpaired(() => ({ ok: true }));
  const page = await popover({ browser });
  const field = page.document.querySelector("#code");
  for (const key of ["x", " ", "\u05d0"]) assert.equal((await page.key(key, { target: page.document.body, code: "KeyX" })).defaultPrevented, false);
  assert.equal(page.shown(".code label"), "", "nothing but a digit opens it");
  const first = await page.key("4", { target: page.document.body, code: "Digit4" });
  assert.deepEqual([first.defaultPrevented, page.document.activeElement, field.value], [true, field, "4"]);
  field.value = "48291";
  field.blur();
  await page.key("\u0663", { target: page.document.body, code: "Digit3" });
  assert.deepEqual([page.document.activeElement, field.value], [field, "4829-13"], "and leads back to it with the rest");
  field.value = "4829-1376";
  field.form.dispatchEvent(new page.window.Event("submit", { cancelable: true })); // what Return does in a form
  await page.time.pass(20);
  assert.deepEqual(browser.sent.filter(({ action }) => action === "pairBridge"), [{ action: "pairBridge", code: "4829-1376" }]);

  const connected = await popover({ server: fakeServer({ status: at("working in one page") }) });
  await connected.key("4", { target: connected.document.body, code: "Digit4" });
  assert.equal(connected.shown(".code label"), "", "where no code is asked for a digit means nothing");
});

test("the word that opened the field closes it as well, and news while a person types moves nothing", async () => {
  const page = await popover({ browser: unpaired(() => ({ ok: true })) });
  await page.press("I have a code");
  const field = page.document.querySelector("#code");
  field.value = "4829";
  await page.time.pass(20_000); // it goes on looking for a server that knows it
  assert.deepEqual([page.document.activeElement, field.value, page.shown(".code label")], [field, "4829", "The code you got"]);
  await page.press("I have a code");
  assert.equal(page.shown(".code label"), "");
  assert.equal(page.document.querySelector(".say .word").getAttribute("aria-expanded"), "false");
});

test("an empty form asks for the code instead of sending nothing", async () => {
  const browser = unpaired(() => assert.fail("nothing to send"));
  const page = await popover({ browser });
  await page.press("I have a code");
  await page.press("Connect");
  assert.equal(page.shown(".answer"), "Type the code first.");
});

test("the code can be typed with any keyboard layout, and pasted in any form", async () => {
  const page = await popover({ browser: unpaired(() => ({ ok: true })) });
  await page.press("I have a code");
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
  assert.equal(page.sentence(), "Claude isn\u2019t connected any more.");
});

// ---------- keyboard, VoiceOver, languages ----------

test("Return presses the main button; Escape leaves the form first and then the popover", async () => {
  const server = fakeServer({ status: at("waiting for the person") });
  const page = await popover({ server });
  await page.key("Enter", { target: page.document.body });
  assert.ok(server.asked.includes("POST /control/v1/show/a3"));

  const code = await popover({ browser: unpaired(() => ({ ok: true })) });
  const field = code.document.querySelector("#code");
  await code.key("Enter", { target: code.document.body });
  assert.equal(code.document.activeElement, field, "the main button opens the field");
  field.blur();
  await code.key("Enter", { target: code.document.body });
  assert.equal(code.document.activeElement, field, "and with the field open Return leads back to it");
  await code.key("Escape");
  assert.deepEqual([code.shown(".code label"), code.closed], ["", false]);
  assert.equal(code.document.activeElement.textContent, "I have a code", "the focus goes back to the word that opened it");
  await code.key("Escape");
  assert.equal(code.closed, true);
});

test("Return does nothing when there is no main button, and never stops the agent", async () => {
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
  for (const button of page.document.querySelectorAll("button")) assert.ok(button.getAttribute("type"), button.textContent);

  const stop = [...page.document.querySelectorAll("button")].find((one) => one.textContent === "stop it");
  stop.focus();
  page.server.change({ jobs: at("working in many pages, one of them in front").jobs });
  await settle();
  assert.equal(page.sentence(), "Claude is working in 7 pages.");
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
  const [agent, site] = page.document.querySelectorAll(".sentence bdi");
  assert.ok(agent.parentElement.matches(".agent"), "the agent's name is the tag it carries on the page");
  assert.equal(site.textContent, "facebook.com");
  assert.equal(site.className, "whole", "and is not cut in two at the end of a line");
});

test("a long site name breaks after its dots, and a short one in one piece", async () => {
  const status = at("long names");
  const page = await popover({ server: fakeServer({ status }) });
  const name = page.document.querySelector(".jobs bdi");
  assert.equal(name.className, "");
  assert.match(name.innerHTML, /customers\.<wbr>example-company\.<wbr>co\.<wbr>uk$/);
  assert.equal(page.document.querySelectorAll(".jobs .place bdi")[1].className, "whole");
});

test("text from a web page is text, whatever it looks like", async () => {
  const status = at("working in one page");
  status.jobs[0].task = "<img src=x onerror=alert(1)><b>Buy</b> \ue000Claude\ue001";
  const page = await popover({ server: fakeServer({ status }) });
  assert.equal(page.document.querySelectorAll(".face img, .face b").length, 0);
  assert.equal(page.document.querySelectorAll(".agent").length, 1, "nor can it draw a second tag");
  assert.equal(page.detail(), "<img src=x onerror=alert(1)><b>Buy</b> Claude.");
});

test("the page in front is named only when the background says that an agent holds it", async () => {
  for (const owned of [true, false]) {
    const browser = fakeBrowser({
      local: { ...LOCAL }, tabs: [{ id: 7, url: "https://www.facebook.com/messages?token=1" }],
      background: background({ connected: true, enabled: true, auth: "" }, (message) => (message.type === "mcpFacePage" ? { owned } : undefined)),
    });
    const page = await popover({ browser, server: fakeServer({ status: at("working in one page") }) });
    assert.equal(page.sentence(), owned ? "Claude is filling in a form here." : "Claude is filling in a form on facebook.com.");
    assert.deepEqual(browser.sent.find((one) => one.type === "mcpFacePage"), { type: "mcpFacePage", tabId: 7 });
  }
});

test("on the person's own page of the site the popover shows the way to the question, and it looks again when one arrives", async () => {
  const status = at("waiting for the person");
  const [ask] = status.asks;
  const asks = {}; // what the background knows of the question's page
  const browser = fakeBrowser({
    local: { ...LOCAL }, tabs: [{ id: 7, url: `https://${ask.host}/feed` }],
    background: background({ connected: true, enabled: true, auth: "" }, (message) => (message.type === "mcpFacePage" ? { owned: false, asks } : undefined)),
  });
  asks[ask.id] = false;
  const own = await popover({ browser, server: fakeServer({ status }) });
  assert.equal(own.sentence(), `Claude needs you on ${ask.host}.`);
  assert.equal(own.buttons()[0], "Take me there");

  asks[ask.id] = true;
  const page = await popover({ browser, server: fakeServer() });
  page.server.change({ state: status.state, asks: status.asks });
  await settle();
  assert.equal(page.sentence(), "Claude is waiting for you here.");
  assert.equal(page.buttons()[0], "let Claude go on");
});

test("with two pages of one site the popover knows which one it is opened on, and looks again when an agent begins in one", async () => {
  const [job] = at("working in one page").jobs;
  const jobs = { [job.id]: false }; // what the background knows of the tabs
  const browser = fakeBrowser({
    local: { ...LOCAL }, tabs: [{ id: 7, url: `https://${job.host}/first` }],
    background: background({ connected: true, enabled: true, auth: "" }, (message) => (message.type === "mcpFacePage" ? { owned: true, jobs } : undefined)),
  });
  const page = await popover({ browser, server: fakeServer({ status: at("working in one page") }) });
  assert.equal(page.sentence(), `Claude is filling in a form on ${job.host}.`);
  assert.equal(page.buttons()[1], "go there");

  jobs.j9 = true;
  page.server.change({ jobs: [{ ...job, id: "j9", doing: "reading" }, { ...job, at: NOW - 90_000 }] });
  await settle();
  assert.equal(page.sentence(), "Claude is reading this page.");
  const looks = () => browser.sent.filter((one) => one.type === "mcpFacePage").length;
  const before = looks();
  page.server.change({ jobs: [{ ...job, doing: "clicking" }, { ...job, id: "j9", doing: "reading" }] });
  await settle();
  assert.equal(looks(), before, "the same pages in another order are nothing new");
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

const css = () => read("popup/popup.css").replace(/\/\*[\s\S]*?\*\//g, "");
/** The named colors a style sheet sets, by the look they are for. */
function namedColors() {
  const named = (text) => Object.fromEntries([...text.matchAll(/(--[\w-]+): (#[0-9A-F]{6});/g)].map(([, name, color]) => [name, color]));
  const block = (query) => css().split(`@media ${query} {\n`)[1].split("\n}")[0];
  const light = named(css().split("@media")[0]);
  return {
    light, dark: { ...light, ...named(block("(prefers-color-scheme: dark)")) },
    "light with more contrast": { ...light, ...named(block("(prefers-contrast: more) and (prefers-color-scheme: light)")) },
    changed: Object.keys(named(block("(prefers-color-scheme: dark)"))),
  };
}
const contrast = (one, other) => {
  const light = (color) => [1, 3, 5].map((at) => parseInt(color.slice(at, at + 2), 16) / 255)
    .map((part) => (part <= 0.04045 ? part / 12.92 : ((part + 0.055) / 1.055) ** 2.4))
    .reduce((sum, part, index) => sum + part * [0.2126, 0.7152, 0.0722][index], 0);
  const [high, low] = [light(one), light(other)].sort((a, b) => b - a);
  return (high + 0.05) / (low + 0.05);
};

test("only the agent and the person have a color of their own, and each has one for the dark", () => {
  const { light, changed } = namedColors();
  assert.deepEqual(Object.keys(light).sort(), ["--agent", "--on-agent", "--on-you", "--you"]);
  assert.deepEqual(changed.sort(), Object.keys(light).sort(), "no color stays the same in the dark");
  const others = css().replace(/--[\w-]+: #[0-9A-F]{6};/g, "");
  assert.doesNotMatch(others, /#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(/i, "everything else is Safari's own color");
  assert.match(css(), /color-scheme: light dark/);
});

test("the words on a filled tag and on a filled button are easy to read in every look", () => {
  const { changed, ...looks } = namedColors();
  assert.ok(changed.length);
  const ground = { light: "#F4F4F4", dark: "#1E1E1E", "light with more contrast": "#F4F4F4" }; // about what Safari draws below
  for (const [look, colors] of Object.entries(looks)) {
    assert.ok(contrast(colors["--agent"], colors["--on-agent"]) >= 4.5, `${look}: the tag`);
    assert.ok(contrast(colors["--you"], colors["--on-you"]) >= 7, `${look}: the main button`);
    assert.ok(contrast(colors["--agent"], ground[look]) >= 3, `${look}: the outlined tag, whose letters are large and bold`);
    assert.ok(contrast(colors["--you"], ground[look]) >= 7, `${look}: the outlined buttons`);
  }
});

test("the popover paints no page of its own, keeps the focus visible, and needs no second style sheet for Hebrew", () => {
  assert.doesNotMatch(css(), /(^|\})\s*(html|body|:root)[^{]*\{[^}]*background/, "the popover's own material shows through");
  assert.doesNotMatch(css(), /outline:\s*(none|0)/, "the focus stays visible");
  // The pointer points to the upper left in every language, so its tag alone may name a side.
  const others = css().replace(/(\[dir="rtl"\] )?\.agent(::before)? \{[^}]*\}/g, "");
  assert.doesNotMatch(others, /\b(margin|padding|border|inset)-(left|right)\b|text-align: (left|right)|[\s;{](left|right):/, "every other side is a start or an end");
});

test("the popover loads nothing from outside and carries no code in its page", () => {
  assert.doesNotMatch(read("popup/popup.html"), /https?:|<script(?![^>]*src=)|style=|onclick/);
});
