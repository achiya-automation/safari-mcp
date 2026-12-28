#!/usr/bin/env node
/**
 * wake.js on a clock of its own: when the extension is woken, with what, and when nothing happens at
 * all. The bridge around it is scripted here; test/wake-bridge.test.mjs runs the real server.
 */
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { test } from "node:test";
import { BELL_AGAIN_MS, BELL_HOLD_MS, bellCapability, createBells, createWaker, wakeMode } from "../src/wake.js";

const TOKEN = "ab".repeat(32);
const PORT = 9224;
const CTX = "c0".repeat(16);

/** Time that moves only when a test says so. */
function fakeClock() {
  let now = 1_800_000_000_000;
  let timers = [];
  return {
    now: () => now,
    after(fn, ms) {
      const timer = { at: now + ms, fn };
      timers.push(timer);
      return timer;
    },
    cancel(timer) { timers = timers.filter((other) => other !== timer); },
    pending: () => timers.length,
    /** Lets `ms` pass: every timer in order, and what it set going. */
    async pass(ms) {
      const end = now + ms;
      for (;;) {
        await settle();
        const next = timers.filter((timer) => timer.at <= end).sort((a, b) => a.at - b.at)[0];
        if (!next) break;
        now = Math.max(now, next.at);
        this.cancel(next);
        next.fn();
      }
      now = end;
      await settle();
    },
  };
}
async function settle() { for (let i = 0; i < 20; i++) await null; }

function request(bells, { ctx = CTX, on = "automation", cap = bellCapability(TOKEN, ctx, PORT) } = {}) {
  const res = Object.assign(new EventEmitter(), {
    status: 0, body: null, headers: {}, writableEnded: false,
    setHeader(name, value) { this.headers[name] = value; },
    writeHead(status) { this.status = status; },
    end(body) { this.body = body ? JSON.parse(body) : null; this.writableEnded = true; },
  });
  bells.handle({ url: `/bell?ctx=${ctx}&cap=${cap}&on=${on}` }, res);
  return res;
}

// ---------- the bells ----------

test("the switch knows three words, and anything else means the bell", () => {
  assert.equal(wakeMode("legacy"), "legacy");
  assert.equal(wakeMode(" TAB "), "tab");
  for (const other of ["bell", "", undefined, "off"]) assert.equal(wakeMode(other), "bell");
});

test("a bell needs its own capability, and is held without an answer", async () => {
  const clock = fakeClock();
  const bells = createBells({ token: TOKEN, port: PORT, clock });
  assert.equal(request(bells, { ctx: "short" }).status, 400);
  assert.equal(request(bells, { cap: "" }).status, 401);
  assert.equal(request(bells, { cap: TOKEN }).status, 401, "not the token itself");
  assert.equal(request(bells, { cap: bellCapability(TOKEN, CTX, PORT + 4) }).status, 401, "another server's port");
  assert.equal(request(bells, { cap: bellCapability(TOKEN, "d1".repeat(16), PORT) }).status, 401, "another context");
  assert.deepEqual(bells.counts(), { automation: 0, idle: 0 });

  const res = request(bells);
  assert.equal(res.writableEnded, false);
  assert.equal(res.headers["Cache-Control"], "no-store");
  assert.deepEqual(bells.counts(), { automation: 1, idle: 0 });
  await clock.pass(BELL_HOLD_MS - 1);
  assert.equal(res.writableEnded, false);
  await clock.pass(1);
  assert.equal(res.status, 204, "answered before Safari gives up on it");
  assert.equal(clock.pending(), 0);
});

test("a ring says only that there is something to ask for, with a number that always grows", () => {
  const bells = createBells({ token: TOKEN, port: PORT, clock: fakeClock() });
  assert.equal(bells.ringAutomation(), false, "nobody holds one");
  const first = request(bells);
  assert.equal(bells.ringAutomation(), true);
  assert.equal(first.status, 200);
  assert.deepEqual(Object.keys(first.body), ["ring"]);
  const second = request(bells);
  bells.ringAutomation();
  assert.ok(second.body.ring > first.body.ring);
});

test("a ring between two requests of the page is heard on the next one", async () => {
  const clock = fakeClock();
  const bells = createBells({ token: TOKEN, port: PORT, clock });
  request(bells);
  bells.ringAutomation();
  await clock.pass(5);
  assert.equal(bells.ringAutomation(), true, "it still counts as there");
  assert.equal(request(bells).status, 200);
  assert.equal(request(bells).writableEnded, false, "once");
});

test("a page that has gone holds no bell", async () => {
  const clock = fakeClock();
  const bells = createBells({ token: TOKEN, port: PORT, clock });
  request(bells).emit("close");
  await clock.pass(20_000);
  assert.deepEqual(bells.counts(), { automation: 0, idle: 0 });
  assert.equal(bells.ringAutomation(), false);
  assert.equal(clock.pending(), 0);
});

test("two copies of the app share a context: both are held and rung, and neither drives the other out", async () => {
  const clock = fakeClock();
  const bells = createBells({ token: TOKEN, port: PORT, clock });
  const both = [request(bells), request(bells)];
  await clock.pass(1000);
  assert.deepEqual(both.map((res) => res.writableEnded), [false, false]);
  assert.deepEqual(bells.counts(), { automation: 1, idle: 0 }, "one bell all the same");
  bells.ringAutomation();
  assert.deepEqual(both.map((res) => res.status), [200, 200]);

  const many = Array.from({ length: 5 }, () => request(bells));
  assert.deepEqual(many.map((res) => res.status), [0, 0, 0, 0, 503], "a page gone wrong is told to wait");
  assert.equal(many[4].headers["Retry-After"], "15");
});

test("an idle page is rung only when what its icon shows has changed", async () => {
  const clock = fakeClock();
  const bells = createBells({ token: TOKEN, port: PORT, clock });
  const idle = request(bells, { on: "idle" });
  bells.ringAutomation();
  assert.equal(idle.writableEnded, false, "a command is nothing to it");
  bells.ringIdle();
  assert.equal(idle.status, 200);
  bells.ringIdle(); // while it is between two requests
  assert.equal(request(bells, { on: "idle" }).status, 200);
  assert.equal(request(bells, { on: "idle" }).writableEnded, false);
});

test("where bells are switched off, the page is told to go away", () => {
  for (const mode of ["legacy", "tab"]) {
    const bells = createBells({ token: TOKEN, port: PORT, mode, clock: fakeClock() });
    assert.deepEqual(request(bells).body, { retire: true });
    assert.equal(request(bells, { cap: "" }).status, 401, "and still only the extension's own page");
  }
});

// ---------- waking ----------

/** A bridge, a Safari and an extension that do what the test says. */
function world({ mode = "bell", hasProfile = true, bell = false, met = true, safari = true, tab = () => "opened", ping = false, canOpenTab = true } = {}) {
  const clock = fakeClock();
  const state = { listening: false, waiting: false, running: false, lifeAt: -Infinity, connected: true, met };
  const seen = []; // what was done, with the time it was done at
  const start = clock.now();
  const did = (what) => seen.push(`${clock.now() - start} ${what}`);
  const w = {
    clock, state, seen, logs: [], safari, held: bell,
    waker: createWaker({
      mode, hasProfile, canOpenTab, clock, line: () => ({ ...state }),
      log: (line) => w.logs.push(line),
      bells: {
        ringAutomation() { if (w.held) did("ring"); return w.held; },
        ring: () => did("ring once"),
        counts: () => ({ automation: w.held ? 1 : 0, idle: 0 }),
      },
      safariRunning: () => w.safari,
      openSafari: async () => did("open Safari"),
      safariGone: () => did("Safari is gone"),
      openTab: async () => { did("open tab"); return tab(); },
      closeTab: async () => { did("close tab"); return 1; },
      openWindow: () => did("open window"),
      pingPages: () => { if (ping) did("ping pages"); return ping; },
      mayLead: (origin) => origin !== "old copy",
      lost: (why) => { did(`lost: ${why}`); state.connected = false; },
    }),
    /** A command arrives. */
    command() { state.waiting = true; w.waker.wake(); },
    /** The extension connects, and asks for a command after `handshake` ms. */
    async comes(id = "new", handshake = 20) {
      w.waker.connected(id);
      await clock.pass(handshake);
      state.listening = true;
      state.connected = true;
      w.waker.polled(id);
      if (state.waiting) Object.assign(state, { waiting: false, listening: false, running: true, lifeAt: clock.now() });
    },
    answers() { Object.assign(state, { running: false, listening: true }); w.waker.answered(); },
  };
  return w;
}

test("the bell is rung in the same turn as the command, and the wake is logged with its parts", async () => {
  const w = world({ bell: true });
  w.command();
  assert.deepEqual(w.seen, ["0 ring"]);
  await w.clock.pass(60);
  await w.comes("new", 25);
  await w.clock.pass(300);
  w.answers();
  assert.deepEqual(w.seen, ["0 ring"], "no tab");
  assert.deepEqual(w.logs, ["the extension woke with the bell in 385 ms (wake 60, handshake 25, first command 300)"]);
  assert.match(w.waker.report().join("\n"), /wake: bell, held.*\nlast wake: 0 s ago, with the bell in 385 ms/);
});

test("without a bell the local page opens once, and closes when the extension asks for a command", async () => {
  const w = world();
  w.command();
  await w.clock.pass(249);
  assert.deepEqual(w.seen, [], "an extension that is awake has asked by then");
  await w.clock.pass(300);
  w.waker.wake(); // another session
  await w.comes();
  w.answers();
  await w.clock.pass(60_000);
  assert.deepEqual(w.seen, ["250 open tab", "569 close tab"]);
});

test("pages that can wake it are asked first, and get a second", async () => {
  const w = world({ ping: true });
  w.command();
  await w.clock.pass(900);
  assert.deepEqual(w.seen, ["0 ping pages"]);
  await w.clock.pass(100);
  assert.deepEqual(w.seen, ["0 ping pages", "1000 open tab"]);
});

test("a ring can meet the background just as Safari unloads it, so it is repeated after a second", async () => {
  const w = world({ bell: true });
  w.command();
  await w.clock.pass(1050);
  assert.deepEqual(w.seen, ["0 ring", "1000 ring"]);
  await w.comes();
  w.answers();
  assert.deepEqual(w.seen, ["0 ring", "1000 ring"], "and no page is opened");
  assert.match(w.logs.join(), /woke with the bell in 1070 ms/);
});

test("a bell that brings nobody is followed by the page after two seconds", async () => {
  const w = world({ bell: true });
  w.command();
  await w.clock.pass(2000);
  assert.deepEqual(w.seen, ["0 ring", "1000 ring", "2000 ring", "2000 open tab"]);
  await w.clock.pass(28_000);
  assert.ok(w.seen.filter((line) => line.endsWith("ring")).length <= 10, "after that it is rung now and then");
  assert.match(w.logs.join(), /did not wake \(with the bell, then with a local page, then with the bell\)/);
});

test("a page that wakes nobody closes after 20 s, and the next tries come further and further apart", async () => {
  const w = world();
  w.command();
  await w.clock.pass(200_000);
  assert.deepEqual(w.seen.filter((line) => line.includes("tab")), [
    "250 open tab", "20250 close tab", "30250 open tab", "50250 close tab", "90250 open tab", "110250 close tab",
  ]);
  assert.equal(w.seen.filter((line) => line.includes("lost")).join(), "25000 lost: it did not answer");
  assert.match(w.logs.join("\n"), /did not wake \(with a local page\): it did not answer/);
});

test("nothing is tried for an extension that is awake", async () => {
  const w = world({ bell: true });
  w.state.listening = true;
  w.state.waiting = true;
  w.waker.wake();
  await w.clock.pass(100);
  assert.deepEqual(w.seen, []);
});

test("between two requests of an extension that is awake there is time for the next one", async () => {
  const w = world();
  w.waker.answered(); // it has just finished a command
  w.command();
  await w.clock.pass(40);
  w.state.listening = true;
  w.waker.polled("same");
  await w.clock.pass(5000);
  assert.deepEqual(w.seen, []);
  assert.deepEqual(w.logs, [], "and it is no wake");
});

test("a long command keeps the bell ringing every 20 s, and it stops with the command", async () => {
  const w = world({ bell: true });
  w.command();
  await w.comes();
  const work = setInterval(() => {}, 1e9);
  for (let i = 0; i < 13; i++) { await w.clock.pass(5000); w.state.lifeAt = w.clock.now(); }
  clearInterval(work);
  w.answers();
  const rings = w.seen.filter((line) => line.endsWith("ring")).map((line) => parseInt(line, 10));
  assert.equal(rings.length, 4, w.seen.join(", "));
  for (let i = 1; i < rings.length; i++) assert.ok(rings[i] - rings[i - 1] >= BELL_AGAIN_MS && rings[i] - rings[i - 1] <= 25_000);
  await w.clock.pass(120_000);
  assert.equal(w.seen.length, 4);
  assert.equal(w.clock.pending(), 0, "nothing is left running");
});

test("a worker that went silent in the middle of a command is rung after its first missed report", async () => {
  const w = world({ bell: true });
  w.command();
  await w.comes();
  await w.clock.pass(9000);
  assert.deepEqual(w.seen, ["0 ring"], "it reports every five seconds");
  await w.clock.pass(1000);
  assert.deepEqual(w.seen, ["0 ring", "10000 ring"]);
});

test("without a bell a silent worker gets fifteen seconds before a page is opened", async () => {
  const w = world();
  w.command();
  await w.comes();
  await w.clock.pass(14_000);
  assert.deepEqual(w.seen, []);
  await w.clock.pass(7000);
  assert.deepEqual(w.seen, ["20250 open tab"]);
});

test("Safari closed: what was under way there is settled, and it is opened in the background once", async () => {
  const w = world({ bell: true, safari: false });
  w.held = false;
  w.command();
  await w.clock.pass(3000);
  assert.deepEqual(w.seen, ["0 Safari is gone", "0 open Safari"]);
  w.safari = true;
  await w.clock.pass(1000);
  w.held = true; // the extension's page is there again and asks
  w.waker.bellArrived({});
  assert.deepEqual(w.seen.slice(2), ["4000 ring"]);
  await w.comes();
  w.answers();
  assert.match(w.logs.at(-1), /the extension woke with the bell in 4020 ms/);

  w.safari = false;
  w.held = false;
  w.state.listening = false;
  w.command();
  await w.clock.pass(30_000);
  assert.equal(w.seen.filter((line) => line.endsWith("open Safari")).length, 1, "a person who quits it again means it");
  assert.match(w.logs.at(-1), /did not wake.*Safari is closed/);
});

test("a Safari that has just opened gets four seconds before a page is opened in it", async () => {
  const w = world({ safari: false });
  w.command();
  await w.clock.pass(1500);
  w.safari = true;
  await w.clock.pass(4400);
  assert.equal(w.seen.some((line) => line.includes("tab")), false);
  await w.clock.pass(700);
  assert.ok(w.seen.includes("6000 open tab"), w.seen.join(", "));
});

test("the profile's window is closed: it is asked for, and the reason is said", async () => {
  const w = world({ tab: () => "nowindow" });
  w.command();
  await w.clock.pass(26_000);
  assert.deepEqual(w.seen.slice(0, 2), ["250 open tab", "250 open window"]);
  assert.match(w.logs.join("\n"), /the profile has no open window/);
});

test("on a locked screen nobody can say whether the profile has a window, so none is opened", async () => {
  const w = world({ tab: () => "unreadable" });
  w.command();
  await w.clock.pass(26_000);
  assert.equal(w.seen.includes("250 open tab"), true);
  assert.equal(w.seen.some((line) => line.includes("open window")), false);
  assert.match(w.logs.join("\n"), /while the screen is locked/);
});

test("a page that may have opened after all is looked for and closed", async () => {
  const w = world({ tab: () => { throw new Error("osascript timed out"); } });
  w.command();
  await w.clock.pass(300);
  assert.deepEqual(w.seen, ["250 open tab", "250 close tab"]);
});

test("without a profile AppleScript takes over after 8 s, and nobody waits for a second wake that has nothing to try", async () => {
  const w = world({ hasProfile: false });
  w.waker.wake();
  assert.equal(w.waker.busy(), true);
  await w.clock.pass(8000);
  assert.equal(w.waker.busy(), false);
  assert.ok(w.seen.includes("8000 lost: it did not answer"));
  w.waker.wake(); // the next call, one second later: the page was tried 9 s ago
  await w.clock.pass(300);
  assert.equal(w.waker.busy(), false);
});

test("without a profile, an extension that was never here is not looked for, but a closed Safari is opened", async () => {
  const w = world({ hasProfile: false, met: false });
  w.command();
  await w.clock.pass(10_000);
  assert.deepEqual(w.seen, []);
  assert.equal(w.waker.busy(), false);
  w.safari = false;
  w.command();
  assert.equal(w.waker.busy(), true);
  await w.clock.pass(1000);
  w.safari = true;
  await w.clock.pass(1000);
  assert.equal(w.waker.busy(), false, "AppleScript can work now");
  assert.deepEqual(w.seen, ["10000 Safari is gone", "10000 open Safari"]);
});

test("a command that gives up before the wake does still leaves word that nobody came", async () => {
  const w = world();
  w.command();
  await w.clock.pass(10_000);
  w.state.waiting = false; // its own time was up
  await w.clock.pass(5000);
  assert.equal(w.seen.filter((line) => line.includes("lost")).length, 1, "the next call waits for the extension instead of counting on it");

  const brief = world();
  brief.command();
  await brief.clock.pass(3000);
  brief.state.waiting = false;
  await brief.clock.pass(30_000);
  assert.equal(brief.seen.some((line) => line.includes("lost")), false, "a call that was over at once says nothing about it");
});

test("only the context that led counts as the answer, and after four seconds another one may lead", async () => {
  const w = world({ bell: true });
  w.command();
  w.waker.connected("other", "old copy");
  await w.clock.pass(3900);
  assert.equal(w.waker.overdue(), false);
  await w.clock.pass(200);
  assert.equal(w.waker.overdue(), true);
  w.waker.connected("other2", "a newer copy");
  assert.equal(w.waker.overdue(), true, "until this wake is over");
  w.state.listening = true;
  w.waker.polled("other2");
  assert.equal(w.waker.overdue(), false);
});

test("the reply to /connect says how the worker will be woken", () => {
  const cases = [
    ["bell", "bell,lanes", "bell", true], ["bell", "lanes", "tab", true], ["bell", null, "tab", false],
    ["tab", "bell", "tab", true], ["legacy", "bell", "legacy", false],
  ];
  for (const [mode, can, told, sleeps] of cases) {
    const { waker } = world({ mode });
    assert.equal(waker.tell("w", can), told, `${mode}, can=${can}`);
    assert.equal(waker.sleeps("w"), sleeps, `${mode}, can=${can}: only one that says what it can do sleeps by design`);
  }
  assert.equal(world().waker.sleeps(""), false);
});

test("where nothing here could wake it, the extension stays awake by itself", () => {
  for (const [mode, can, told, sleeps] of [["bell", "bell,lanes", "bell", true], ["bell", "lanes", "legacy", false], ["tab", "bell", "legacy", false]]) {
    const { waker } = world({ mode, canOpenTab: false });
    assert.equal(waker.tell("w", can), told, `${mode}, can=${can}`);
    assert.equal(waker.sleeps("w"), sleeps, `${mode}, can=${can}`);
  }
  assert.match(world({ canOpenTab: false }).waker.report()[0], /^wake: no bell held .+, so the extension stays awake by itself$/);
});

test("the worker that leads stays known however long it sleeps and however many others come by", () => {
  const { waker } = world();
  waker.tell("leads", "bell");
  for (let i = 0; i < 500; i++) {
    waker.tell(`other profile ${i}`, null); // an older copy of the extension, once a minute
    assert.equal(waker.sleeps("leads"), true, `after ${i}`);
  }
});

test("the page of the automation profile is rung once when nobody leads, as after a restart", () => {
  const w = world({ bell: true });
  const bell = {};
  w.waker.bellArrived(bell);
  assert.deepEqual(w.seen, [], "a worker leads");
  w.state.connected = false;
  w.waker.bellArrived(bell);
  w.waker.bellArrived(bell);
  assert.deepEqual(w.seen, ["0 ring once"]);
});

test("SAFARI_MCP_WAKE=legacy leaves everything to the extension's alarm and to pages that are open anyway", async () => {
  const w = world({ mode: "legacy", bell: true, safari: false, ping: true });
  for (let i = 0; i < 12; i++) { w.command(); await w.clock.pass(250); } // a call that waits asks four times a second
  assert.deepEqual(w.seen, ["0 ping pages", "1000 ping pages", "2000 ping pages"]);
  await w.clock.pass(120_000);
  assert.equal(w.seen.length, 3);
  assert.equal(w.clock.pending(), 0);
  assert.match(w.waker.report()[0], /only the extension's own alarm/);
});
