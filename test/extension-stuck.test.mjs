// A Mac that is locked and has much to do loses answers: the extension asks Safari something, and nothing ever
// comes back, no error either. Once that kept a background from its server for hours, because one lost answer held
// its attempt to connect, and every later attempt found it "connecting". So here every single answer is lost once.
import { test } from "node:test";
import assert from "node:assert/strict";
import { backgroundSource, sleep, startLab, until } from "./extension-lab.mjs";

// Everything that waits for Safari waits shorter than in life. A busy computer needs some room all the same.
const TUNE = { _ANSWER_MS: 120, _STUCK_MS: 700, _PAGE_MS: 400, _WEDGED_COMMAND_MS: 2500 };
const KNOWN = { mcpRole: "automation", mcpWake: "bell", mcpVerifiedProfile: "Home" };

const PAGE = "https://agent.example/page";
/** What it does once, and what a second time would do again. */
const DOES = /^(tabs\.(create|update|remove|sendMessage|captureVisibleTab|reload)|windows\.(create|update)|scripting\.executeScript|action\.)/;

const reads = (tab) => tab.send("evaluate", { script: "return document.title" });
// The limit is generous: beside other work this Mac pauses a process for seconds.
const done = (work, what, ms = 40000) => Promise.race([
  work,
  sleep(ms).then(() => assert.fail(`${typeof what === "function" ? what() : what}: nobody answered in ${ms} ms`)),
]);

/** Safari unloads the background while its request is open. The server knows then that nobody asks it any more. */
async function unload({ safari, bridge }) {
  await until(() => bridge.held() === 1 && bridge.polling(), "the page that is rung, and an open request");
  safari.unload();
  await until(() => !bridge.polling(), "the end of that request");
}

/** An agent has a tab, Safari has unloaded the background, and the next command loads it again. */
async function asleepWithATab(options = {}) {
  const lab = await startLab({ bridge: { profile: "Home" }, stored: KNOWN, tune: TUNE, ...options });
  const tab = await lab.bridge.open("S", PAGE);
  await unload(lab);
  lab.bridge.state.ringsAgain = 60;
  return { lab, tab };
}

for (const lost of ["answer", "question"]) {
  test(`whichever ${lost} of Safari is lost, the next commands find their tab and are done`, async () => {
    const one = async (which) => { // the nth call, or the first one with that name
      const { lab, tab } = await asleepWithATab();
      let asked = 0;
      let name = "";
      lab.safari.loses = (call) => {
        if (name || DOES.test(call) || (++asked !== which && call !== which)) return undefined;
        name = call;
        return lost;
      };
      try {
        const said = (what) => () => `${what}, ${lost} ${which} (${name || "none"}) lost`;
        const first = await done(reads(tab), said("the first command"));
        assert.equal(first.error, null, said(first.error)());
        const opened = await done(lab.bridge.send("new_tab", { url: PAGE + "?second", sessionId: "T" }, "T"), said("a new tab"));
        assert.equal(opened.error, null, said(opened.error)());
        assert.ok(opened.result.receipt, said("a tab without a receipt")());
        const closed = await done(tab.send("close_tab"), said("closing"));
        assert.equal(closed.error, null, said(closed.error)());
        assert.equal(lab.safari.seen.loaded, 2, said("loaded more than once for the command")());
      } finally {
        await lab.stop();
      }
      return name;
    };
    // Some at a time, until there is no answer left to lose.
    const names = [];
    for (let from = 1; !names.includes(""); from += 8) {
      names.push(...await Promise.all(Array.from({ length: 8 }, (_, n) => one(from + n))));
    }
    const lostOnes = names.filter(Boolean);
    assert.ok(lostOnes.length > 15, `only ${lostOnes.length} answers were lost: ${lostOnes.join(", ")}`);
    // Two questions that go out together change places from run to run, so counting can pass one by.
    for (const name of ["storage.local.get", "windows.getAll", "tabs.query", "storage.local.set"]) {
      if (!names.includes(name)) assert.equal(await one(name), name, `${name} was never lost`);
    }
  });
}

// Which profile this is has to be found out first, with a mark in the title of a page the person has open.
for (const lost of ["answer", "question"]) {
  test(`whichever ${lost} is lost in a profile that no server knows yet, it is found and its page keeps its title`, async () => {
    const called = new Set();
    const one = async (which) => { // the nth call, or the first one with that name
      let asked = 0;
      let name = "";
      const loses = (call) => {
        called.add(call);
        if (name || (++asked !== which && call !== which)) return undefined;
        name = call;
        return lost;
      };
      const lab = await startLab({
        bridge: { profile: "Home" }, safari: { loses }, known: false, tune: { ...TUNE, MAIN_WORLD_INJECT_MS: 300, _TITLE_BACK_MS: 900 },
      });
      try {
        const { bridge, safari, mine } = lab;
        const without = () => `without ${lost} ${which} (${name || "none"})`;
        await done(until(() => bridge.polling() && bridge.held() === 1, "it", 45000), () => `a first connection ${without()}`);
        const page = safari.pages.get(mine.id).world.document;
        await until(() => page.title === "title of https://person.example/", `the page's own title ${without()}, not ${page.title}`);
        await until(() => safari.kept.local.mcpVerifiedProfile === "Home", `the name of the profile ${without()}`);
        assert.deepEqual([...safari.tabs.values()].map((tab) => tab.url), ["https://person.example/"], `a tab was opened ${without()}`);
      } finally {
        await lab.stop();
      }
      return name;
    };
    const names = [];
    for (let from = 1; !names.includes(""); from += 8) {
      names.push(...await Promise.all(Array.from({ length: 8 }, (_, n) => one(from + n))));
    }
    // Their order is not always the same, so one of them can have escaped.
    names.push(...await Promise.all([...called].filter((name) => !names.includes(name)).map(one)));
    for (const name of ["scripting.executeScript", "permissions.contains", "windows.getAll", "offscreen.createDocument"]) {
      assert.ok(names.includes(name), `${name} was never lost, only ${names.join(", ")}`);
    }
  });
}

test("every question to Safari that may be asked twice goes through _ask", () => {
  const question = /browser\.(?:tabs\.(?:get|query)|windows\.(?:get|getAll)|storage\.(?:local|session)\.get|permissions\.(?:contains|getAll)|alarms\.get|offscreen\.hasDocument|scripting\.getRegisteredContentScripts)\(/g;
  const bare = ["background.js", "face.js"].flatMap((name) => backgroundSource([name]).split("\n").flatMap((line, n) => [...line.matchAll(question)]
    .filter(({ index }) => !line.slice(0, index).includes("//") && !line.slice(0, index).endsWith("ask(() => "))
    .map(() => `${name} line ${n + 1}: ${line.trim()}`)));
  assert.deepEqual(bare, [], "a lost answer would hold whoever waits here for good. Write _ask(() => browser.…) instead");
});

test("a tab whose answer is lost costs that command, and the next ones are done", async (t) => {
  const { lab, tab } = await asleepWithATab();
  t.after(() => lab.stop());
  lab.safari.loses = (call) => (call === "tabs.create" ? "answer" : undefined);
  const lost = lab.bridge.send("new_tab", { url: PAGE, sessionId: "T" }, "T");
  assert.equal((await done(reads(tab), "a command beside it")).error, null);
  assert.match((await done(lost, "the lost one")).error, /did not settle/);
  lab.safari.loses = null;
  assert.equal((await done(lab.bridge.send("new_tab", { url: PAGE, sessionId: "T" }, "T"), "the next one")).error, null);
});

// The timers of a script that macOS lets rest may not run. Its events come all the same.
for (const lost of ["answer", "question"]) {
  test(`without a single timer the background still finds its server, whichever ${lost} is lost`, async () => {
    const one = async (nth) => {
      const lab = await startLab({ bridge: { profile: "Home" }, stored: KNOWN, tune: TUNE });
      await lab.connected();
      await unload(lab);
      let asked = 0;
      let name = "";
      lab.safari.timersRest = true;
      lab.safari.loses = (call) => {
        if (++asked !== nth) return undefined;
        name = call;
        return lost;
      };
      try {
        const before = lab.bridge.state.requests.length;
        const rings = setInterval(() => lab.bridge.ring(1, "automation"), 60);
        try {
          await until(() => lab.bridge.polling(), `the connection without ${lost} ${nth}`, 40000);
        } catch (error) {
          throw new Error(`${error.message}; lost: ${name}; asked since: ${lab.bridge.state.requests.slice(before).map(({ path }) => path).join(" ")}`, { cause: error });
        } finally {
          clearInterval(rings);
        }
      } finally {
        await lab.stop();
      }
      return Boolean(name);
    };
    let count = 0;
    for (let from = 1, more = true; more; from += 8) {
      const found = await Promise.all(Array.from({ length: 8 }, (_, n) => one(from + n)));
      count += found.filter(Boolean).length;
      more = found.every(Boolean);
    }
    assert.ok(count > 6, `only ${count} answers were lost`);
  });
}

test("a call that hears from Safari late does not end the connection that another call has made since", async (t) => {
  const { lab, tab } = await asleepWithATab({ tune: { ...TUNE, _ANSWER_MS: 5000 } });
  t.after(() => lab.stop());
  const { bridge, safari } = lab;
  const before = bridge.state.connects.length;
  let late = 0;
  safari.loses = (call, what) => (call === "storage.local.get" && what === "mcpOrphanUntilV1" && ++late === 1 ? 500 : undefined);
  assert.equal((await done(reads(tab), "the first command")).error, null);
  await sleep(700);
  assert.equal(late, 1, "nobody had to wait");
  assert.equal(bridge.state.connects.length, before + 1, "a second attempt took the place of a connection that works");
  assert.equal((await done(reads(tab), "the next command")).error, null);
});

test("an attempt that stands still gives its place away, and what it does later disturbs nobody", async (t) => {
  // Nothing is asked twice here, so only the clock of the place helps.
  const lab = await startLab({ bridge: { profile: "Home" }, stored: KNOWN, tune: { ...TUNE, _ANSWER_MS: 60000, _STUCK_MS: 300 } });
  t.after(() => lab.stop());
  const { bridge, safari } = lab;
  await lab.connected();
  await unload(lab);
  let late = 0;
  safari.loses = (call) => (call === "windows.getAll" && !late++ ? 4000 : undefined);
  bridge.state.ringsAgain = 60;
  const connects = bridge.state.connects.length;
  const started = Date.now();
  assert.equal((await done(bridge.send("list_tabs"), "a command")).error, null);
  assert.ok(Date.now() - started < 3900, "the command waited for the late answer");
  assert.equal(bridge.state.connects.length, connects + 2);
  await sleep(4300 - (Date.now() - started)); // the old attempt has its answer now
  assert.equal(bridge.state.connects.length, connects + 2, "the old attempt began again");
  assert.equal(bridge.state.requests.filter(({ path }) => path === "/extension-verified").length, 2, "the old attempt went on");
  assert.equal((await done(bridge.send("list_tabs"), "the next command")).error, null);
  assert.equal(lab.extension.peek("isConnected && !_connecting"), true);
});

test("an attempt that is slow and moves keeps its place, whoever else comes", async (t) => {
  const lab = await startLab({ bridge: { profile: "Home" }, stored: KNOWN, safari: { apiMs: 120 }, tune: { ...TUNE, _ANSWER_MS: 5000 } });
  t.after(() => lab.stop());
  const { bridge } = lab;
  await lab.connected();
  await unload(lab);
  bridge.state.ringsAgain = 30;
  const connects = bridge.state.connects.length;
  const started = Date.now();
  assert.equal((await done(bridge.send("list_tabs"), "a command")).error, null);
  assert.ok(Date.now() - started > TUNE._STUCK_MS, "this attempt was not slow");
  assert.equal(bridge.state.connects.length, connects + 1);
});

test("a Safari that needs longer for each answer than an attempt may stand still gets there all the same", async (t) => {
  const slow = { ...TUNE, _ANSWER_MS: 5000, _STUCK_MS: 100, _WEDGED_COMMAND_MS: 20000 };
  const lab = await startLab({ bridge: { profile: "Home" }, stored: KNOWN, tune: slow });
  t.after(() => lab.stop());
  const { bridge, safari } = lab;
  await lab.connected();
  await unload(lab);
  safari.loses = () => 250;
  bridge.state.ringsAgain = 30;
  assert.equal((await done(bridge.send("list_tabs"), "a command", 15000)).error, null);
});

test("an attempt that waits for a command of before does not stand still", async (t) => {
  // A server from before the lanes: nothing else may run beside a command.
  const lab = await startLab({ bridge: { lanes: null, wake: null }, tune: { ...TUNE, _STUCK_MS: 150, _WEDGED_COMMAND_MS: 20000 } });
  t.after(() => lab.stop());
  const { bridge, safari } = lab;
  const tab = await bridge.open("S", PAGE);
  const { id } = [...safari.tabs.values()].find(({ url }) => url === PAGE);
  let answer;
  safari.pages.get(id).busy = new Promise((resolve) => { answer = resolve; });
  const slow = reads(tab);
  await sleep(100);
  const popup = { url: "safari-web-extension://0123ABCD-test/popup/popup.html" };
  await safari.deliver({ action: "setEnabled", enabled: false }, popup);
  const connects = bridge.state.connects.length;
  await safari.deliver({ action: "setEnabled", enabled: true }, popup);
  await until(() => bridge.state.connects.length > connects, "the new attempt");
  for (let n = 0; n < 12; n++) { // the person looks at the popup meanwhile, and looks again
    await safari.deliver({ action: "setEnabled", enabled: true }, popup);
    await sleep(50);
  }
  assert.equal(bridge.state.connects.length, connects + 1, "another attempt took the place of one that only waits its turn");
  answer();
  assert.equal((await done(slow, "the slow command")).error, null);
  assert.equal((await done(bridge.send("list_tabs"), "the next command")).error, null);
});

test("a request for the next command that the server no longer has is made again", async (t) => {
  const lab = await startLab({ bridge: { profile: "Home" }, stored: KNOWN, tune: { ...TUNE, _POLL_LOST_MS: "{ bell: 500, tab: 500, legacy: 500 }" } });
  t.after(() => lab.stop());
  const { bridge } = lab;
  await lab.connected();
  await until(() => bridge.held() === 1, "the page that is rung");
  bridge.state.silent = "/poll"; // the server has answered the open one, and the answer gets lost
  await until(() => !bridge.polling(), "the end of the request at the server");
  await sleep(50);
  bridge.state.silent = null;
  bridge.state.ringsAgain = 60;
  assert.equal(lab.extension.peek("isConnected"), true, "it knows already, so this test shows nothing");
  assert.equal((await done(bridge.send("list_tabs"), "a command")).error, null);
});

test("switched off by the person, it stays off when the answer that says so is lost", async (t) => {
  const lab = await startLab({ stored: { ...KNOWN, mcpEnabled: false }, tune: TUNE, window: true });
  t.after(() => lab.stop());
  const { bridge, safari } = lab;
  await sleep(100);
  assert.equal(bridge.state.connects.length, 0);
  let lost = 0;
  safari.loses = (call) => (call === "storage.local.get" && !lost++ ? "answer" : undefined);
  safari.background.start();
  for (let n = 0; n < 10; n++) {
    safari.deliver({ action: "mcpContentKeepalivePingV1" }, { url: `${bridge.base}/wake?n=1`, tab: { id: 100 } });
    await sleep(60);
  }
  assert.ok(lost > 1, "its first question was not asked again");
  assert.equal(lab.extension.peek("_enabled"), false);
  assert.equal(bridge.state.connects.length, 0, "it went to the server");
});

test("a background that Safari answers nothing any more loads its page anew, once", async (t) => {
  const lab = await startLab({ bridge: { profile: "Home" }, stored: KNOWN, tune: { ...TUNE, _STUCK_MS: 150 } });
  t.after(() => lab.stop());
  const { bridge, safari } = lab;
  await lab.connected();
  await unload(lab);
  let deaf = true; // the page of the background that is loaded next hears nothing
  safari.loses = () => {
    if (safari.seen.reloaded) deaf = false;
    return deaf ? "question" : undefined;
  };
  bridge.state.ringsAgain = 60;
  assert.equal((await done(bridge.send("list_tabs"), "a command", 15000)).error, null);
  assert.equal(safari.seen.reloaded, 1);

  safari.unload();
  safari.loses = () => "question"; // and one that no new page helps
  bridge.send("list_tabs");
  await until(() => safari.seen.reloaded === 2, "the next life's one reload", 15000);
  await sleep(1500);
  assert.equal(safari.seen.reloaded, 2, "it loads itself again and again");
});

test("with an older server a page that has gone does not keep the place of the one that pings", async (t) => {
  const lab = await startLab({ bridge: { wake: null, lanes: null }, tune: { ...TUNE, _PORT_QUIET_MS: 200 } });
  t.after(() => lab.stop());
  await lab.connected();
  const port = (tab) => {
    const said = new Set();
    return {
      name: "mcp-content-keepalive-v1", sender: { tab: { id: tab } }, refused: false,
      disconnect() { this.refused = true; },
      onDisconnect: { addListener() {} }, onMessage: { addListener: (listener) => said.add(listener) },
      ping: () => { for (const listener of said) listener({ type: "ping" }); },
    };
  };
  const gone = port(100);
  lab.safari.events.onConnect.emit(gone);
  assert.equal(gone.refused, false);
  const early = port(101);
  lab.safari.events.onConnect.emit(early);
  assert.equal(early.refused, true, "one page is enough");
  await sleep(120);
  gone.ping();
  await sleep(120);
  const second = port(102);
  lab.safari.events.onConnect.emit(second);
  assert.equal(second.refused, true, "the first one was heard a moment ago");
  await sleep(250); // and now it says nothing any more, and nobody says that it has gone
  const third = port(103);
  lab.safari.events.onConnect.emit(third);
  assert.equal(third.refused, false);
  assert.equal(gone.refused, true, "two pages at once");
});

test("with an older server a script whose place was taken asks for it again, and not at once", async (t) => {
  const lab = await startLab({ bridge: { wake: null, lanes: null }, tune: { ...TUNE, _SUPERSEDED_MS: 600, _RECONNECT_MAX: 50 } });
  t.after(() => lab.stop());
  await lab.connected();
  const { bridge, safari, extension } = lab;
  const taken = () => safari.background.running.peek("_bridgeWorkerSuperseded");
  bridge.state.taken = true; // another script of this profile has it
  await until(taken, "the news of it");
  const asked = bridge.state.connects.length;
  extension.alarm("keepalive");
  await sleep(250);
  assert.equal(bridge.state.connects.length, asked, "it takes the place back from the one that has just got it");
  await sleep(400); // the pages of an older server keep this script loaded, and the other one goes
  bridge.state.taken = false;
  extension.alarm("keepalive");
  await until(() => bridge.polling(), "its place", 6000);
  assert.equal(taken(), false);
});

// The pauses between two questions doubled without an end: after an hour of silence the next one came up to an hour later,
// and every command waited for it, because they all wait for the same look at the tabs.
test("after a long silence of Safari the next command does not have to wait as long again", async (t) => {
  const { lab, tab } = await asleepWithATab({ tune: { ...TUNE, _ANSWER_MS: 20, _ANSWER_MAX_MS: 100, _WEDGED_COMMAND_MS: 30000 } });
  t.after(() => lab.stop());
  let lost = 0;
  let last = 0; // when the last question was asked that nobody answers. Doubled each time, the next one comes after 2.5 seconds
  lab.safari.loses = (call) => {
    if (call !== "tabs.query" || lost === 8) return undefined;
    lost += 1;
    last = Date.now();
    return "question";
  };
  assert.equal((await done(reads(tab), "a command")).error, null);
  assert.equal(lost, 8);
  assert.ok(Date.now() - last < 1500, `it waited ${Date.now() - last} ms more`);
});

// safari_reload_extension. While Safari loads the new code, the old script must not take a command, and so it takes none.
for (const wake of ["bell", null]) {
  test(`a script that Safari never loads anew goes on, with a server that ${wake ? "rings" : "does not ring"}`, async (t) => {
    const reload = "browser.runtime.reload();";
    const source = backgroundSource();
    assert.ok(source.includes(reload));
    const lab = await startLab({
      bridge: { profile: "Home", wake }, stored: { ...KNOWN, mcpWake: wake || "legacy" }, tune: { ...TUNE, _STUCK_MS: 400 },
      source: source.replace(reload, "globalThis.reloads = 1;"),
    });
    t.after(() => lab.stop());
    const { bridge, extension } = lab;
    await lab.connected();
    bridge.state.ringsAgain = 60;
    assert.equal((await done(bridge.send("reload_extension", { reloadHandoff: "a".repeat(32) }, "*"), "the reload")).error, null);
    await until(() => extension.peek("globalThis.reloads"), "the order to load itself anew");
    const command = bridge.send("list_tabs");
    await sleep(100);
    assert.equal(bridge.polling(), false, "it asked for a command that the reload would have ended");
    const alarms = setInterval(() => extension.alarm("keepalive"), 100);
    t.after(() => clearInterval(alarms));
    assert.equal((await done(command, "the next command")).error, null);
  });
}

// Safari unloads the script 30 seconds after its last event, however far it has come. After an update of the app there is no
// bell and no alarm from before, so a start that ends before either is there would be the last one.
test("a start that Safari ends halfway is begun again, and its own alarm goes when it is over", async (t) => {
  const lab = await startLab({ bridge: { profile: "Home" }, stored: KNOWN, tune: TUNE });
  t.after(() => lab.stop());
  const { bridge, safari } = lab;
  await until(() => bridge.held() === 1 && bridge.polling(), "a first start");
  await until(() => !safari.kept.alarms.has("start"), "the end of its alarm");
  safari.loses = (call) => (call === "storage.local.get" ? "question" : undefined);
  safari.renew();
  await sleep(100);
  safari.unload();
  safari.loses = null;
  const alarm = safari.kept.alarms.get("start");
  assert.ok(alarm, "nothing would load it again");
  safari.events.onAlarm.emit({ name: alarm.name });
  await until(() => bridge.held() === 1, "the page that is rung");
  await until(() => !safari.kept.alarms.has("start"), "the end of the alarm");
});
