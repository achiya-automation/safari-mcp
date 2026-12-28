// The person's side of the server (control.js): the pause record, the gate around every tool, the question
// for the person, and closing the pages nobody uses. Driven with a fake extension bridge; the signed routes
// and the whole server are in control-server.test.mjs.
import test from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, mkdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { controlKey, createControl, createHoldFile, idleMinutes, pauseText } from "../src/control.js";
import { noteTask } from "../src/jobs.js";

const RECEIPT_A = "receipt_AAAAAAAAAAAAAAAAAAAA1";
const RECEIPT_B = "receipt_BBBBBBBBBBBBBBBBBBBB2";
const RECEIPT_D = "receipt_DDDDDDDDDDDDDDDDDDDD4";
const MIN = 60_000;
const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

const folder = mkdtempSync(join(tmpdir(), "safari-mcp-control-"));
test.after(() => rmSync(folder, { recursive: true, force: true }));
// Nothing with which the server waits keeps its process alive, and Node 20 ends a test in which only such things are left.
const alive = setInterval(() => {}, 1000);
test.after(() => clearInterval(alive));
let files = 0;
const newFile = () => join(folder, `state-${++files}`, "control.json");

// ---------- the key and the record ----------

test("the control key comes only from a proper bridge token, and is not that token", () => {
  const token = "ab".repeat(32);
  assert.match(controlKey(token), /^[0-9a-f]{64}$/);
  assert.notEqual(controlKey(token), token);
  for (const bad of ["", undefined, null, "short", "g".repeat(64), `${token}\n`]) assert.equal(controlKey(bad), "", String(bad));
});

test("a missing, broken or foreign record means working", () => {
  const file = newFile();
  assert.equal(createHoldFile(file).active(), null);
  mkdirSync(join(file, ".."), { recursive: true });
  for (const text of ["{broken", "", "null", "[]", '{"v":2,"holds":{"user":{"until":null,"at":1}}}', '{"v":1}',
    '{"v":1,"holds":{"user":{"until":"soon","at":1}}}', '{"v":1,"holds":{"somebody":{"until":null,"at":1}}}']) {
    writeFileSync(file, text);
    assert.equal(createHoldFile(file).active(), null, text);
  }
});

test("the record is private to the person, whole at every moment, and shared by every process", () => {
  const file = newFile();
  const mine = createHoldFile(file);
  mine.pause(0);
  assert.equal(statSync(file).mode & 0o777, 0o600);
  assert.equal(statSync(join(file, "..")).mode & 0o777, 0o700);
  const record = JSON.parse(readFileSync(file, "utf8"));
  assert.deepEqual([record.v, record.rev, record.holds.user.until], [1, 1, null]);
  assert.deepEqual(createHoldFile(file).active()?.by, "user");
});

test("another process hears of a pause at once, and of its end", async () => {
  const file = newFile();
  const theirs = createHoldFile(file);
  let told = 0;
  theirs.onChange(() => { told += 1; });
  // macOS reports nothing in the first moments of watching. A look at the record finds the change then, and
  // tells whoever listens just the same.
  const mine = createHoldFile(file);
  mine.pause(30);
  for (let i = 0; i < 100 && !told; i++) { await sleep(20); if (i > 20) theirs.active(); }
  assert.ok(told);
  assert.equal(theirs.active()?.by, "user");
  const before = told;
  mine.resume();
  for (let i = 0; i < 250 && told === before; i++) await sleep(20);
  assert.ok(told > before, "told without a look");
  assert.equal(theirs.active(), null);
  theirs.close();
});

test("the end of a Focus never cancels the person's own pause, and one press resumes everything", () => {
  let t = 1_000_000;
  const holds = createHoldFile(newFile(), { now: () => t, checkEveryMs: 0 });
  holds.pause(0, "user");
  holds.pause(0, "focus");
  holds.resume("focus");
  assert.deepEqual(holds.active(), { by: "user", until: null, since: t });
  holds.pause(0, "focus");
  holds.resume();
  assert.equal(holds.active(), null);

  // A Focus that began during a timed pause goes on after it, and a longer pause of the person covers it.
  holds.pause(30, "user");
  holds.pause(0, "focus");
  assert.equal(holds.active().by, "focus");
  t += 31 * MIN;
  assert.equal(holds.active().by, "focus");
  holds.resume("focus");
  assert.equal(holds.active(), null, "the person's own pause had ended by then");
});

test("a timed pause ends by itself, with no timer, and pressing again only moves its end", () => {
  let t = 1_000_000;
  const holds = createHoldFile(newFile(), { now: () => t, checkEveryMs: 0 });
  holds.pause(30);
  t += 20 * MIN;
  holds.pause(60);
  assert.deepEqual(holds.active(), { by: "user", until: t + 60 * MIN, since: 1_000_000 });
  t += 60 * MIN;
  assert.equal(holds.active(), null);
  holds.pause(30);
  assert.equal(holds.active().since, t, "a new pause, not the old one");
});

test("a record that cannot be written still stops the process it was asked of", () => {
  const dir = mkdtempSync(join(folder, "locked-"));
  const lines = [];
  const holds = createHoldFile(join(dir, "control.json"), { log: (line) => lines.push(line), checkEveryMs: 0 });
  chmodSync(dir, 0o500);
  try {
    holds.pause(0);
    assert.equal(holds.active()?.by, "user");
    assert.equal(lines.length, 1);
    assert.doesNotMatch(lines[0], /locked-/, "no path in the log");
  } finally {
    chmodSync(dir, 0o700);
  }
});

test("what the person wants to be told is kept beside the pause, and neither touches the other", () => {
  let t = 1_000_000;
  const file = newFile();
  const holds = createHoldFile(file, { now: () => t, checkEveryMs: 0 });
  assert.equal(holds.notify(), "needs");
  holds.pause(0);
  holds.setNotify("all");
  assert.deepEqual([holds.active()?.by, JSON.parse(readFileSync(file, "utf8")).notify], ["user", "all"]);
  assert.equal(holds.resumedAt(), 0);
  holds.resume();
  assert.deepEqual([holds.active(), holds.notify(), holds.resumedAt()], [null, "all", t]);
  t += MIN;
  holds.setNotify("off");
  assert.equal(holds.resumedAt(), t - MIN, "changing this is no resume");
  assert.equal(createHoldFile(file).notify(), "off", "in every process");
  writeFileSync(file, '{"v":1,"rev":9,"holds":{},"notify":"loudly"}');
  assert.equal(holds.notify(), "needs");
});

// ---------- the words ----------

test("the pause reply is word for word what every tool answers", () => {
  assert.equal(pauseText("until 14:30"),
    "PAUSED_BY_USER until 14:30. The user paused browser agents; nothing was done. Do not retry, do not use another way " +
    "into the browser, and do not resume it yourself. Continue with work that needs no browser, or tell the user and stop.");
  assert.match(pauseText("until the user resumes"), /^PAUSED_BY_USER until the user resumes\. The user paused browser agents; nothing was done\./);
  assert.match(pauseText("until 14:30", { started: true }), /what had already started was finished, and nothing after it was done\. Do not retry/);
});

test("the idle limit: two hours unless the person says otherwise, 0 = never", () => {
  assert.deepEqual([undefined, "", " ", "abc", "30", "0.5", "0", "-5"].map(idleMinutes), [120, 120, 120, 120, 30, 0.5, 0, 0]);
});

// ---------- a server with a fake extension ----------

const text = (reply) => reply.content.map((part) => part.text).join("\n");
const ok = (value) => ({ content: [{ type: "text", text: typeof value === "string" ? value : JSON.stringify(value) }] });

function world(options = {}) {
  /** @type {any} */
  const w = {
    file: newFile(), session: "s1", active: "", opened: new Map(), origins: new Map(), sent: [], closed: [], forgotten: [], log: [], woken: [],
    safari: "101:start", statuses: [], reads: 0, queue: [], closeOutcome: () => "closed", reconnects: 0, appStarts: 0,
    bridge: { host: true, ready: true, present: true, generation: 1, refused: false }, onSend: () => ({}), ...options,
  };
  const server = { server: { getClientVersion: () => ({ name: w.client || "claude-code" }) } };
  w.control = createControl({
    file: w.file, port: w.port || 9, profile: w.profile ?? "", token: "ab".repeat(32), peerToken: "peer-token",
    peerTokenMatches: (value) => value === "peer-token", idleMin: w.idleMin, askHoldMs: w.askHoldMs, watchMs: w.watchMs, now: w.now,
    log: (line) => w.log.push(line),
    openedTabs: () => w.opened, newestReceipt: (receipt) => String(receipt || ""), originOf: (receipt) => w.origins.get(receipt) || null,
    activeReceipt: () => w.active, sessionKey: () => w.session, safariSession: () => w.safari || "",
    safariClosed: () => w.safari === "",
    storedStatuses: async () => { w.reads += 1; if (w.readError) throw w.readError; return w.statuses; },
    bridge: {
      isHost: () => w.bridge.host, ready: () => w.bridge.ready, present: () => w.bridge.present,
      generation: () => w.bridge.generation, refusedToken: () => w.bridge.refused, pointer: () => Boolean(w.bridge.pointer),
    },
    dropQueued: (matches, error) => {
      for (const waiting of w.queue.splice(0).filter((one) => matches(one.type) || (w.queue.push(one), false))) waiting.reject(error());
    },
    closeTab: async (page) => { w.closed.push(page); return w.closeOutcome(page); },
    inFront: async (page) => Boolean(w.inFront?.(page)),
    forgetTab: (key, why) => { w.forgotten.push(key); w.why = why; w.opened.delete(key); },
    send: async (type, payload) => { w.sent.push({ type, payload }); return w.onSend(type, payload); },
    wake: (why) => { w.woken.push(why); w.onWake?.(); }, reconnect: () => { w.reconnects += 1; },
    notices: w.notices, openApp: () => { w.appStarts += 1; }, endIfTakenBack: w.endIfTakenBack,
  });
  // A tool as index.js registers it, and a command as every tool sends it.
  w.tool = (name, handler) => w.control.gate(name, server, handler);
  w.command = async (type, run = async () => ({})) => {
    const refused = w.control.refuseCommand(type);
    if (refused) throw refused;
    return run();
  };
  w.open = (receipt, url, at = (w.now || Date.now)()) => {
    w.opened.set(receipt, { url, openedAt: at, sessionId: w.session, receipt, marker: "" });
    w.origins.set(receipt, new URL(url).origin);
  };
  w.newTab = w.tool("safari_new_tab", async ({ url, receipt = RECEIPT_A }) => {
    await w.command("new_tab");
    w.open(receipt, url);
    return ok({ receipt, safeUrl: url });
  });
  // The person's buttons, as another process of the same Mac would press them.
  w.person = createHoldFile(w.file, { checkEveryMs: 0, now: w.now });
  test.after(() => w.control.close());
  return w;
}

const pointers = (w) => w.sent.filter((one) => one.type === "pointer").map((one) => one.payload);

// Moves the mocked clock in steps, so that what one timer starts can finish before the next one is due.
async function tick(t, ms, step = ms > 10 * MIN ? 20_000 : 1000) {
  for (let left = ms; left > 0; left -= step) {
    t.mock.timers.tick(Math.min(step, left));
    await new Promise(setImmediate);
  }
  for (let i = 0; i < 5; i++) await new Promise(setImmediate);
}

// What safari_new_tab does in a profile whose extension is not there yet.
async function waitForExtension(w, timeoutMs = 5000) {
  for (const end = Date.now() + timeoutMs; Date.now() < end; await sleep(50)) w.control.whileWaiting();
  throw new Error("Extension not connected");
}

// Runs a signed-in button press without a server: the routes end in the same function.
async function press(w, path, options = undefined) {
  const { createServer } = await import("node:http");
  const { signedClient } = await import("./control-harness.mjs");
  if (!w.http) {
    w.http = createServer((req, res) => { if (!w.control.routes(req, res)) { res.writeHead(404); res.end(); } });
    await new Promise((resolve) => { w.http.listen(0, "127.0.0.1", resolve); });
    test.after(() => { w.http.closeAllConnections(); w.http.close(); });
  }
  // The proof names the port the server believes it has.
  return signedClient(w.http.address().port, controlKey("ab".repeat(32)), { signedPort: w.port || 9 })(path, options);
}

test("a call during a pause answers in under 100 ms, says so, and does nothing", async () => {
  const w = world();
  w.person.pause(30);
  await sleep(300);
  let ran = 0;
  const click = w.tool("safari_click", async () => { ran += 1; await w.command("click"); return ok("clicked"); });
  let reply;
  const times = [];
  for (let i = 0; i < 3; i++) { // the best of three: the Mac that runs this may be busy with something else
    const began = performance.now();
    reply = await click({ selector: "#buy" }, {});
    times.push(performance.now() - began);
  }
  assert.ok(Math.min(...times) < 100, `${times}`);
  assert.equal(reply.isError, true);
  assert.match(text(reply), /^PAUSED_BY_USER until \d\d:\d\d\. The user paused browser agents; nothing was done\./);
  assert.equal(ran, 0);

  for (const name of ["safari_doctor", "safari_close_tab", "safari_setup"]) {
    assert.equal(text(await w.tool(name, async () => { await w.command("evaluate"); return ok("fine"); })({}, {})), "fine", name);
  }
  w.person.resume();
  await sleep(300);
  assert.equal(text(await click({}, {})), "clicked");
});

test("a pause ends the wait for the extension at once", async () => {
  const w = world({ profile: "Work" });
  w.bridge.ready = w.bridge.present = false;
  const open = w.tool("safari_new_tab", () => waitForExtension(w));
  const waiting = open({ url: "https://example.com" }, {});
  await sleep(120);
  const began = performance.now();
  w.person.pause(0);
  const reply = await waiting;
  assert.ok(performance.now() - began < 2500, "and not when the wait is over");
  assert.equal(text(reply), pauseText("until the user resumes"));
  // What tells a person how things stand may wait on.
  const doctor = w.tool("safari_doctor", async () => { w.control.whileWaiting(); return ok("fine"); });
  assert.equal(text(await doctor({}, {})), "fine");
});

test("a command still in line is dropped by a pause and never runs; one already running finishes", async () => {
  const w = world();
  const click = w.tool("safari_click", async () => {
    await w.command("click", () => new Promise((_, reject) => { w.queue.push({ type: "click", reject }); }));
    return ok("clicked");
  });
  let finish;
  const read = w.tool("safari_read_page", async () => {
    await w.command("read_page", () => new Promise((resolve) => { finish = resolve; }));
    return ok("the page");
  });
  const [inLine, running] = [click({}, {}), read({}, {})];
  await sleep(20);
  w.person.pause(0);
  assert.equal(text(await inLine), pauseText("until the user resumes"), "nothing was done, because it never left the line");
  finish();
  assert.equal(text(await running), "the page");
  assert.equal(w.queue.length, 0);
});

test("a call that waits hears of the pause also when macOS does not report that the record changed", async () => {
  const paused = pauseText("until the user resumes");
  await Promise.all([
    ["a call of this process", (w, inLine) => w.tool("safari_click", inLine)({}, {}).then(text), paused],
    ["a command of another process", (w, inLine) => w.control.proxied({ type: "click", payload: { sessionId: "theirs" } }, inLine)
      .catch((error) => error.message), `Tab safety: ${paused}`],
  ].map(async ([who, call, answer], n) => {
    // The folder of the record is a link. It leads to another folder from one moment to the next, and nothing happens
    // in the one that is watched.
    const [before, after, link] = ["before", "after", "link"].map((name) => join(folder, `${name}-${n}`));
    for (const dir of [before, after]) mkdirSync(dir);
    createHoldFile(join(after, "control.json")).pause(0);
    symlinkSync(before, link);
    let looks = 0;
    const w = world({ file: join(link, "control.json"), now: () => { looks += 1; return Date.now(); } });
    const waiting = call(w, () => w.command("click", () => new Promise((_, reject) => { w.queue.push({ type: "click", reject }); })));
    await sleep(20);
    rmSync(link);
    symlinkSync(after, link);
    assert.equal(await Promise.race([waiting, sleep(5000)]), answer, who);
    await sleep(100);
    looks = 0;
    await sleep(1200);
    assert.equal(looks, 0, `${who}: nobody waits any more, so nobody looks either`);
  }));
});

test("closing a page stays in line through a pause", async () => {
  const w = world();
  let closed;
  const close = w.tool("safari_close_tab", async () => {
    await w.command("close_tab", () => new Promise((resolve, reject) => { closed = resolve; w.queue.push({ type: "close_tab", reject }); }));
    return ok("closed");
  });
  const waiting = close({}, {});
  await sleep(10);
  w.person.pause(0);
  await sleep(300);
  closed();
  assert.equal(text(await waiting), "closed");
});

test("every step of a script is checked: a pause in the middle stops it before the next one, and the reply says so", async () => {
  const w = world();
  const ran = [];
  const click = w.tool("safari_click", async ({ n }) => { ran.push(n); await w.command("click"); return ok(`clicked ${n}`); });
  const script = (summary) => w.tool("safari_run_script", async () => {
    const replies = [];
    for (const n of [1, 2, 3]) {
      if (n === 2) { w.person.pause(0); await sleep(300); }
      replies.push(await click({ n }));
    }
    return summary(replies);
  });
  const stopped = await script((replies) => ({ ...ok(`step 2 failed: ${text(replies[1])}`), isError: true }))({}, {});
  assert.deepEqual(ran, [1]);
  assert.match(text(stopped), /step 2 failed: PAUSED_BY_USER/);

  w.person.resume();
  await sleep(300);
  ran.length = 0;
  const careless = await script(() => ok("all done"))({}, {});
  assert.deepEqual(ran, [1]);
  assert.equal(careless.isError, true);
  assert.equal(text(careless), `all done\n${pauseText("until the user resumes", { started: true })}`);
});

test("the pause covers AppleScript too, and a failure that follows from it is the pause, not an error", async () => {
  const w = world();
  w.bridge.ready = w.bridge.present = false;
  let scripts = 0;
  const read = w.tool("safari_read_page", async () => {
    w.person.pause(0);
    await sleep(300);
    await w.control.beforeAppleScript();
    scripts += 1;
    return ok("the page");
  });
  assert.equal(text(await read({}, {})), pauseText("until the user resumes"));
  assert.equal(scripts, 0);
  w.person.resume();
  await sleep(300);
  // Failed while the person pressed pause, having started nothing.
  const broken = w.tool("safari_wait", async () => { w.person.pause(0); await sleep(300); throw new Error("Extension not connected"); });
  assert.equal(text(await broken({}, {})), pauseText("until the user resumes"));
  w.person.resume();
  await sleep(300);
  await assert.rejects(w.tool("safari_wait", async () => { throw new Error("Element not found"); })({}, {}), /Element not found/);
});

test("a call that asked whether it may act, and then waited, has not started anything", async () => {
  for (const acts of [false, true]) {
    const w = world();
    const click = w.tool("safari_native_click", async () => {
      await w.control.beforeAppleScript({ acts });
      w.person.pause(0);
      await sleep(300);
      await w.control.beforeAppleScript();
      return ok("clicked");
    });
    assert.equal(text(await click({}, {})), pauseText("until the user resumes", { started: acts }));
  }
});

// With the extension: test/line.test.mjs.
test("without the extension as well, a call that its caller took back begins nothing, nor the next step of its script", async () => {
  let back = false;
  const w = world({ endIfTakenBack() { if (back) throw new Error("taken back"); } });
  let steps = 0;
  const script = w.tool("safari_run_script", async () => {
    for (; steps < 3; steps++) { w.control.beforeStep(); if (steps === 1) back = true; }
    return ok("all three");
  });
  await assert.rejects(script({}, {}), /taken back/);
  assert.equal(steps, 2);
  for (const name of ["safari_click", "safari_close_tab"]) {
    await assert.rejects(w.tool(name, async () => { await w.control.beforeAppleScript(); return ok("done"); })({}, {}), /taken back/, name);
  }
});

test("the pause of the process that holds the extension reaches the agent as the same reply", async () => {
  const w = world({ bridge: { host: false, ready: true, present: true, generation: 1, refused: false } });
  const refused = Object.assign(new Error(`Tab safety: ${pauseText("until 14:30")}`), { dispatched: false });
  const click = w.tool("safari_click", async () => { await w.command("click", async () => { throw refused; }); return ok("clicked"); });
  assert.equal(text(await click({}, {})), pauseText("until 14:30"));
  // Two commands, the second refused: the first one ran.
  const fill = w.tool("safari_fill", async () => { await w.command("evaluate"); await w.command("fill", async () => { throw refused; }); return ok(""); });
  assert.equal(text(await fill({}, {})), pauseText("until 14:30", { started: true }));
});

test("the switch of an older extension: a waiting call hears that the person paused it, and it ends when the extension is back", async () => {
  const w = world({ profile: "Work" });
  w.bridge.ready = w.bridge.present = false;
  w.statuses = [
    { canonical: "Work", status: "connected", heartbeatAgeMs: 9 * 24 * 60 * MIN }, // a store an earlier build left behind
    { canonical: "Personal", status: "connected", heartbeatAgeMs: 100 },
    { canonical: "Work", status: "paused", heartbeatAgeMs: 20_000 },
  ];
  const open = w.tool("safari_new_tab", () => waitForExtension(w));
  const began = performance.now();
  assert.equal(text(await open({}, {})), pauseText("until the user resumes"));
  assert.ok(performance.now() - began < 4500, "instead of a timeout after 75 s");
  assert.equal(w.control.status().state, "paused");
  assert.match(w.control.report().join("\n"), /switch in Safari's toolbar/);
  // The next call hears it at once, without another look a second later.
  const again = performance.now();
  await open({}, {});
  assert.ok(performance.now() - again < 900);
  w.bridge.present = w.bridge.ready = true;
  w.bridge.generation += 1;
  assert.equal(w.control.hold(), null);
  assert.equal(w.control.status().state, "working");
  // That was the end of a pause like any other, so the next one is new to the pages as well.
  await sleep(10);
  w.bridge.pointer = true;
  await w.newTab({ url: "https://example.com" }, {});
  await press(w, "POST /control/v1/pause/0");
  assert.deepEqual(pointers(w).map((one) => one.state), ["stopped"]);
});

test("without a profile, that switch also closes the way through AppleScript, until the person resumes", async () => {
  const w = world();
  w.statuses = [{ canonical: "", status: "paused", heartbeatAgeMs: 60_000 }];
  let scripts = 0;
  const read = w.tool("safari_read_page", async () => {
    if (w.bridge.ready) await w.command("read_page");
    else { await w.control.beforeAppleScript(); scripts += 1; }
    return ok("the page");
  });
  assert.equal(text(await read({}, {})), "the page");
  w.bridge.ready = w.bridge.present = false;
  assert.equal(text(await read({}, {})), pauseText("until the user resumes"));
  assert.equal(scripts, 0);
  // The extension may be gone for good while its switch was off: `safari-mcp resume` has to be enough.
  w.person.resume();
  await sleep(300);
  assert.equal((await press(w, "POST /control/v1/resume")).body.paused, null);
  assert.equal(text(await read({}, {})), "the page");
  assert.equal(scripts, 1);
});

test("Safari's storage is read only for an extension this install relies on, and never again once macOS refused", async () => {
  const never = world({ bridge: { host: true, ready: false, present: false, generation: 0, refused: false } });
  const read = (w) => w.tool("safari_read_page", async () => { await w.control.beforeAppleScript(); return ok("the page"); });
  await read(never)({}, {});
  assert.equal(never.reads, 0, "no profile, and no extension ever connected");

  const refused = world();
  refused.readError = Object.assign(new Error("not permitted"), { code: "EPERM" });
  await read(refused)({}, {});
  refused.bridge.ready = refused.bridge.present = false;
  for (let i = 0; i < 3; i++) assert.equal(text(await read(refused)({}, {})), "the page");
  assert.equal(refused.reads, 1);
});

// ---------- the status ----------

test("the revision grows by one for what a person could see, and not for the time of the last call", async () => {
  let t = 1_766_400_000_000;
  const w = world({ now: () => t });
  const first = w.control.status();
  assert.ok(first.rev >= Math.floor(t / 1000), "a restart never goes back to a revision a popup may still hold");
  await w.newTab({ url: "https://example.com/a?token=secret", task: "Reading the news" }, {});
  const opened = w.control.status();
  assert.equal(opened.rev, first.rev + 1);
  assert.equal(opened.state, "working");
  assert.equal(opened.jobs[0].task, "Reading the news");
  t += 5000;
  const click = w.tool("safari_click", async () => { await w.command("click"); return ok("clicked"); });
  await click({ receipt: RECEIPT_A }, {});
  const clicked = w.control.status();
  assert.equal(clicked.rev, first.rev + 2, "the word for what it does changed");
  t += 5000;
  await click({ receipt: RECEIPT_A }, {});
  const later = w.control.status();
  assert.equal(later.rev, clicked.rev);
  assert.ok(later.jobs[0].at > clicked.jobs[0].at);
  t += 61_000;
  const resting = w.control.status();
  assert.deepEqual([resting.state, resting.rev], ["resting", later.rev + 1]);
});

test("held counts the agents that were refused, once each, and starts again with the next pause", async () => {
  const w = world();
  const click = w.tool("safari_click", async () => ok("clicked"));
  w.person.pause(0);
  await sleep(300);
  for (const session of ["s1", "s2", "s1", "s1"]) { w.session = session; await click({}, {}); }
  assert.deepEqual([w.control.status().state, w.control.status().held], ["paused", 2]);
  w.person.resume();
  await sleep(300);
  assert.equal(w.control.status().held, 0);
  w.person.pause(0);
  await sleep(300);
  await click({}, {});
  assert.equal(w.control.status().held, 1);
});

test("what an agent says it is doing is shown while it still runs, from a parameter or from inside the call", async () => {
  const w = world();
  await w.newTab({ url: "https://example.com" }, {});
  let seen;
  const script = w.tool("safari_run_script", async () => { noteTask("Comparing two invoices"); seen = w.control.status().jobs[0].task; return ok(""); });
  await script({ receipt: RECEIPT_A }, {});
  assert.equal(seen, "Comparing two invoices");
});

test("nothing private reaches the status or the log", async () => {
  const w = world();
  const url = "https://user:pw123456@shop.example/orders/9981?session=SECRETSESSION#token=SECRETHASH";
  await w.newTab({ url, task: `Pay at ${url} with sk-live-0123456789abcdef` }, {});
  w.session = "SECRET-SESSION-KEY";
  const bad = w.tool("safari_click", async () => { throw new Error(`Element not found on ${url} "Private title"`); });
  await assert.rejects(bad({ receipt: RECEIPT_A }, {}));
  await press(w, "POST /control/v1/pause/30");
  const shown = JSON.stringify(w.control.status()) + w.log.join("\n") + w.control.report().join("\n");
  assert.match(shown, /shop\.example/);
  for (const secret of ["SECRET", "pw123456", "orders", "9981", "0123456789abcdef", "Private title", RECEIPT_A]) {
    assert.ok(!shown.includes(secret), `${secret} leaked`);
  }
});

test("trouble: named only after a call waited for an extension that is not there", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_766_400_000_000 });
  const waited = async (w) => {
    const failed = assert.rejects(w.tool("safari_new_tab", () => waitForExtension(w, 5300))({}, {}), /Extension not connected/);
    await tick(t, 4000, 50);
    assert.equal(w.control.status().trouble, null, "a few seconds are no trouble: a sleeping extension needs them");
    await tick(t, 1400, 50);
    await failed;
    return w.control.status();
  };
  for (const [change, code] of [
    [(w) => { w.safari = ""; }, "safari_closed"],
    [(w) => { w.safari = null; }, "no_extension"], // the Mac did not say whether Safari is open
    [(w) => { w.bridge.refused = true; }, "not_paired"],
    [() => {}, "no_extension"],
  ]) {
    const w = world({ profile: "Work", now: () => Date.now(), bridge: { host: true, ready: false, present: false, generation: 0, refused: false } });
    change(w);
    const status = await waited(w);
    assert.deepEqual([status.state, status.trouble.code], ["trouble", code]);
    w.bridge.present = w.bridge.ready = true;
    assert.equal(w.control.status().trouble, null, "it is back");
    if (code !== "no_extension") continue;
    // It was here, and fell silent.
    w.bridge.present = w.bridge.ready = false;
    assert.equal((await waited(w)).trouble.code, "asleep");
    await tick(t, 11 * MIN);
    assert.equal(w.control.status().trouble, null, "nobody asked for it since");
  }
});

test("whoever wants to know of a change of state is told, without asking", async () => {
  const w = world();
  const moves = [];
  w.control.onState((state, previous) => moves.push(`${previous} > ${state}`));
  await press(w, "POST /control/v1/pause/0");
  assert.deepEqual(moves, ["resting > paused"]);
  // Ended by another process: the next look, whoever takes it, tells this listener too.
  w.person.resume();
  await sleep(300);
  w.control.hold();
  for (let i = 0; i < 50 && moves.length < 2; i++) await sleep(20);
  assert.deepEqual(moves, ["resting > paused", "paused > resting"]);
});

// ---------- a question for the person ----------

test("a question waits for the person, and ends when they say it is done", async () => {
  const w = world({ askHoldMs: 5000 });
  await w.newTab({ url: "https://www.linkedin.com/login" }, {});
  const ask = w.tool("safari_ask_person", w.control.askPerson);
  const waiting = ask({ what: "Sign in to LinkedIn", receipt: RECEIPT_A }, {});
  await sleep(20);
  const status = w.control.status();
  assert.equal(status.state, "waiting");
  assert.deepEqual(status.asks.map(({ what, host }) => ({ what, host })), [{ what: "Sign in to LinkedIn", host: "linkedin.com" }]);
  const answered = await press(w, `POST /control/v1/ask/${status.asks[0].id}/done`);
  assert.deepEqual([answered.code, answered.body.asks], [200, []]);
  assert.match(text(await waiting), /^done: /);
  assert.equal((await press(w, `POST /control/v1/ask/${status.asks[0].id}/done`)).code, 409, "answered once");
});

test("a question nobody answered yet: the agent hears how to go on, and an answer in between is kept for it", async () => {
  const w = world({ askHoldMs: 40 });
  await w.newTab({ url: "https://bank.example" }, {});
  const ask = w.tool("safari_ask_person", w.control.askPerson);
  const first = text(await ask({ what: "Type the code from your phone", receipt: RECEIPT_A }, {}));
  assert.match(first, /^still waiting: .*Call safari_ask_person again with the same receipt/s);
  assert.match(first, /ask the person in your reply as well/, "nothing on this Mac shows questions yet");
  const id = (await press(w, "GET /control/v1/status")).body.asks[0].id;
  assert.doesNotMatch(text(await ask({ what: "Type the code from your phone", receipt: RECEIPT_A }, {})), /ask the person in your reply/);
  assert.equal(w.control.status().asks[0].id, id, "the same question");
  assert.equal((await press(w, `POST /control/v1/ask/${id}/done`)).code, 200);
  assert.match(text(await ask({ what: "Type the code from your phone", receipt: RECEIPT_A }, {})), /^done: /);
  assert.deepEqual(w.control.status().asks, []);
});

test("the agent hears what the person reads of its question, when that is not all of it", async () => {
  const w = world({ askHoldMs: 40 });
  await w.newTab({ url: "https://shop.example" }, {});
  const ask = w.tool("safari_ask_person", w.control.askPerson);
  const say = async (what) => text(await ask({ what, receipt: RECEIPT_A }, {}));
  assert.doesNotMatch(await say("Pay 4,800 ILS\n before 12/01/2027 14:30"), /read only/, "all of it is there");
  assert.match(await say("Confirm the code sent to 054-123-4567"),
    /^still waiting: .* On the page they read only this: "Confirm the code sent to …"\. To ask all of it, call again in at most 80 characters/s);
  assert.match(await say("Open https://shop.example/invoice/17 and sign it"), /only this: "Open shop\.example and sign it"\./);
  const long = "Sign in to the shop and confirm the payment of 4,800 for the order that waits there since Monday morning";
  const beginning = "Sign in to the shop and confirm the payment of 4,800 for the order that waits…";
  assert.ok((await say(long)).includes(`On the page they read only this: "${beginning}".`));
  const [question] = w.control.status().asks;
  assert.equal(question.what, long, "the panel has room for more");
  await press(w, `POST /control/v1/ask/${question.id}/done`);
  const done = await say(long);
  assert.match(done, /^done: /);
  assert.ok(done.endsWith(`On the page they read only this: "${beginning}".`), done);
});

test("a question and a pause: a new one is not asked, an open one can still be answered", async () => {
  const w = world({ askHoldMs: 3000 });
  await w.newTab({ url: "https://example.com" }, {});
  const ask = w.tool("safari_ask_person", w.control.askPerson);
  const open = ask({ what: "Sign in", receipt: RECEIPT_A }, {});
  await sleep(20);
  await press(w, "POST /control/v1/pause/0");
  const refused = await ask({ what: "Pick a photo", receipt: RECEIPT_B }, {});
  assert.deepEqual([refused.isError, text(refused)], [true, pauseText("until the user resumes")]);
  const [question] = w.control.status().asks;
  assert.equal(question.what, "Sign in");
  await press(w, `POST /control/v1/ask/${question.id}/done`);
  assert.match(text(await open), /^done: .*PAUSED_BY_USER/s);
});

test("stopped is what the person hears first, also with a question open, and the question comes back when they let the agent go on", async () => {
  const w = world({ askHoldMs: 40 });
  await w.newTab({ url: "https://bank.example" }, {});
  const ask = w.tool("safari_ask_person", w.control.askPerson);
  await ask({ what: "Sign in", receipt: RECEIPT_A }, {});
  assert.equal(w.control.status().state, "waiting");
  const { body } = await press(w, "POST /control/v1/pause/0");
  assert.deepEqual([body.state, body.asks.length, body.held], ["paused", 1, 1], "the job with the question is one that waits");
  // Nothing on this Mac shows the question now. The agent hears when it is asked again.
  assert.match(text(await ask({ what: "Sign in", receipt: RECEIPT_A }, {})), /^still waiting: .*PAUSED_BY_USER.*The question is shown again when they let you go on/s);
  const { body: after } = await press(w, "POST /control/v1/resume");
  assert.deepEqual([after.state, after.asks[0].id, after.held], ["waiting", body.asks[0].id, 0]);
});

test("a question ends with its page, and with a client that gave up", async () => {
  const w = world({ askHoldMs: 3000 });
  await w.newTab({ url: "https://example.com" }, {});
  const ask = w.tool("safari_ask_person", w.control.askPerson);
  const open = ask({ what: "Sign in", receipt: RECEIPT_A }, {});
  await sleep(20);
  await press(w, "POST /control/v1/close-tabs/all");
  assert.match(text(await open), /^closed: /);

  await w.newTab({ url: "https://two.example", receipt: RECEIPT_B }, {});
  const client = new AbortController();
  const given = ask({ what: "Sign in", receipt: RECEIPT_B }, { signal: client.signal });
  await sleep(20);
  client.abort();
  assert.match(text(await given), /^still waiting/);
  assert.equal(w.control.status().asks.length, 1, "it stays open for the next call");
});

// ---------- what the person is told while they look elsewhere ----------

const kinds = (w) => w.control.status().notices.map((notice) => notice.kind);

test("a question that stays open becomes a notice and starts the app once; the answer takes it back", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_766_400_000_000 });
  const w = world({ now: () => Date.now() });
  await w.newTab({ url: "https://clinic.example", task: "Booking an appointment" }, {});
  const waiting = w.tool("safari_ask_person", w.control.askPerson)({ what: "The code from your phone", receipt: RECEIPT_A }, {});
  await tick(t, 2900, 100);
  const { rev, notices, notify } = w.control.status();
  assert.deepEqual([notify, notices, w.appStarts], ["needs", [], 0]);
  await tick(t, 300, 100);
  const status = w.control.status();
  const [question] = status.asks;
  assert.deepEqual(status.notices, [{ id: question.id, kind: "ask", agent: "Claude", what: question.what, host: "clinic.example", since: question.since }]);
  assert.deepEqual([status.rev, w.appStarts], [rev + 1, 1]);
  await tick(t, MIN);
  assert.equal(w.appStarts, 1);

  // Nobody who stopped everything is called to a question. It is told again once they let the agents go on.
  w.person.pause(0);
  await tick(t, 1000);
  assert.deepEqual(kinds(w), []);
  w.person.resume();
  await tick(t, 1000);
  assert.deepEqual(kinds(w), ["ask"]);

  await w.control.status();
  t.mock.timers.reset();
  const answered = await press(w, `POST /control/v1/ask/${question.id}/done`);
  assert.deepEqual(answered.body.notices, []);
  await waiting;
});

// ---------- the agent's pointer on the page ----------

test("a question stands on the page too, with what it is about and where; seen there, the Mac tells it later", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_766_400_000_000 });
  const w = world({ now: () => Date.now(), onSend: () => ({ seen: true }) });
  w.bridge.pointer = true;
  await w.newTab({ url: "https://clinic.example" }, {});
  const what = `Type the code from your phone, ${"which has six digits and arrives in a minute, ".repeat(2)}`;
  void w.tool("safari_ask_person", w.control.askPerson)({ what, receipt: RECEIPT_A, ref: "3_12" }, {});
  await tick(t, 2900, 100);
  const [question] = w.control.status().asks;
  const [order] = pointers(w);
  assert.deepEqual({ ...order, words: 0 }, { receipt: RECEIPT_A, sessionId: "s1", agent: "Claude", state: "waiting", words: 0, ask: question.id, ref: "3_12" });
  assert.ok(order.words.length <= 80 && order.words.startsWith("Type the code from your phone, which has"), order.words);
  await tick(t, 26_000);
  assert.deepEqual([w.control.status().notices, w.appStarts], [[], 0], "it is in front of the person");
  await tick(t, 2000);
  assert.deepEqual([w.control.status().notices.length, w.appStarts], [1, 1]);

  // An answer that took longer than a second says nothing any more: a notice may be out by then.
  const slow = world({ now: () => Date.now(), onSend: () => new Promise((resolve) => { setTimeout(() => resolve({ seen: true }), 1500); }) });
  slow.bridge.pointer = true;
  await tick(t, 2000);
  slow.open(RECEIPT_A, "https://clinic.example");
  void slow.tool("safari_ask_person", slow.control.askPerson)({ what, receipt: RECEIPT_A }, {});
  await tick(t, 3500, 100);
  assert.deepEqual([pointers(slow).length, slow.control.status().notices.length], [1, 1]);
});

test("the answer takes the question off the page a moment later, whatever it was asked since", async () => {
  const w = world({ askHoldMs: 30 });
  w.bridge.pointer = true;
  await w.newTab({ url: "https://bank.example" }, {});
  const ask = w.tool("safari_ask_person", w.control.askPerson);
  await ask({ what: "Sign in", receipt: RECEIPT_A }, {});
  const first = w.control.status().asks[0].id;
  assert.equal((await press(w, `POST /control/v1/ask/${first}/done`)).code, 200);
  assert.equal(pointers(w).length, 1, "the page itself says for a moment that the agent goes on");
  for (let i = 0; i < 300 && pointers(w).length < 2; i++) await sleep(10);
  assert.deepEqual(pointers(w)[1], { receipt: RECEIPT_A, sessionId: "s1", agent: "Claude", state: "working" });

  // Answered while nobody waited. The answer counts for what was asked then, and not for something else.
  const reply = await ask({ what: "Confirm the payment", receipt: RECEIPT_A }, {});
  assert.match(text(reply), /^still waiting/);
  const [second] = w.control.status().asks;
  assert.deepEqual([second.what, second.id === first], ["Confirm the payment", false]);
  await press(w, `POST /control/v1/ask/${second.id}/done`);
  assert.match(text(await ask({ what: "Confirm the payment", receipt: RECEIPT_A }, {})), /^done/);
  await ask({ what: "Pick a photo", receipt: RECEIPT_A }, {});
  await sleep(1800);
  assert.deepEqual(pointers(w).slice(-1).map(({ state, words }) => [state, words]), [["waiting", "Pick a photo"]]);
});

test("a pause shows on the pages an agent works in, and so does its end; an open question comes back with it", async () => {
  let clock = Date.now();
  const w = world({ askHoldMs: 30, now: () => clock });
  w.bridge.pointer = true;
  await w.newTab({ url: "https://old.example", receipt: "receipt_CCCCCCCCCCCCCCCCCCCC3" }, {});
  await w.newTab({ url: "https://asked.example", receipt: RECEIPT_D }, {});
  await w.tool("safari_ask_person", w.control.askPerson)({ what: "Pick a photo", receipt: RECEIPT_D }, {});
  clock += 61_000;
  await w.newTab({ url: "https://one.example", receipt: RECEIPT_A }, {});
  await w.newTab({ url: "https://two.example", receipt: RECEIPT_B }, {});
  await w.tool("safari_ask_person", w.control.askPerson)({ what: "Sign in", receipt: RECEIPT_B }, {});
  const after = async (button) => {
    w.sent.length = 0;
    await press(w, `POST /control/v1/${button}`);
    await sleep(20);
    return Object.fromEntries(pointers(w).map(({ receipt, state }) => [receipt, state]));
  };
  const all = (state) => ({ [RECEIPT_A]: state, [RECEIPT_B]: state, [RECEIPT_D]: state });
  assert.deepEqual(await after("pause/0"), all("stopped"), "no page goes on asking");
  assert.deepEqual(await after("pause/30"), {}, "another end of the same pause is no news");
  assert.deepEqual(await after("resume"), { ...all("waiting"), [RECEIPT_A]: "working" });
  await after("pause/0");
  clock += 61_000;
  assert.deepEqual(await after("resume"), { [RECEIPT_B]: "waiting", [RECEIPT_D]: "waiting" }, "nobody has worked in the first for a minute, so no pointer comes back");
});

test("a question that nobody waits for any more goes from the page", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_766_400_000_000 });
  const w = world({ now: () => Date.now(), askHoldMs: 1000 });
  w.bridge.pointer = true;
  await w.newTab({ url: "https://clinic.example" }, {});
  const ask = async () => {
    const reply = w.tool("safari_ask_person", w.control.askPerson)({ what: "Sign in", receipt: RECEIPT_A }, {});
    await tick(t, 2000);
    assert.match(text(await reply), /^still waiting/);
    w.sent.length = 0;
  };
  await ask();
  await w.tool("safari_click", async () => { await w.command("click"); return ok("clicked"); })({ receipt: RECEIPT_A }, {});
  await tick(t, 1);
  assert.deepEqual([pointers(w).map((one) => one.state), w.control.status().asks], [["working"], []], "its agent went on without an answer");
  await ask();
  await tick(t, 29 * MIN);
  assert.deepEqual(pointers(w), []);
  await tick(t, 2 * MIN);
  assert.deepEqual(pointers(w).map((one) => one.state), ["gone"], "half an hour after the last call, without anybody asking for the status");
});

test("a question leaves the page with the agent that asked it, at once or as soon as the extension is back", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_766_400_000_000 });
  for (const asleep of [false, true]) {
    const w = world({ now: () => Date.now(), askHoldMs: 1000 });
    w.bridge.pointer = true;
    await w.newTab({ url: "https://clinic.example" }, {});
    const reply = w.tool("safari_ask_person", w.control.askPerson)({ what: "Sign in", receipt: RECEIPT_A }, {});
    await tick(t, 2000);
    assert.match(text(await reply), /^still waiting/);
    w.sent.length = 0;
    w.bridge.present = !asleep;
    w.control.sessionEnded("s1"); // its page stays open, because the person may be typing there (index.js)
    await tick(t, 1);
    if (asleep) {
      assert.deepEqual(pointers(w), []);
      w.bridge.present = true;
      w.control.extensionIsBack();
      await tick(t, 1);
    }
    assert.deepEqual(pointers(w).map(({ receipt, state, agent }) => [receipt, state, agent]), [[RECEIPT_A, "gone", "Claude"]]);
    assert.deepEqual([w.control.status().state, w.control.status().asks], ["left", []], "and nobody works there any more");
  }
});

test("what a page could not be told while the extension slept, it hears when the extension is back", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_766_400_000_000 });
  const w = world({ now: () => Date.now(), askHoldMs: 1000 });
  w.bridge.pointer = true;
  const heard = async (action) => {
    w.sent.length = 0;
    await action?.();
    await tick(t, 2000);
    return pointers(w).map(({ receipt, state, words = "" }) => [receipt, state, words]);
  };
  const ask = (what, receipt) => w.tool("safari_ask_person", w.control.askPerson)({ what, receipt }, {});
  const sleeps = () => { w.bridge.present = false; };
  const isBack = () => { w.bridge.present = true; w.control.extensionIsBack(); };
  await w.newTab({ url: "https://bank.example" }, {});
  await w.newTab({ url: "https://news.example", receipt: RECEIPT_B }, {});

  sleeps();
  assert.deepEqual(await heard(() => void ask("Sign in", RECEIPT_A)), []);
  assert.deepEqual(await heard(isBack), [[RECEIPT_A, "waiting", "Sign in"]]);
  assert.deepEqual(await heard(isBack), [[RECEIPT_A, "waiting", "Sign in"]], "a new script knows of no question, and its page may be another one");
  sleeps();
  assert.deepEqual(await heard(() => press(w, `POST /control/v1/ask/${w.control.status().asks[0].id}/done`)), []);
  assert.deepEqual(await heard(isBack), [[RECEIPT_A, "working", ""]]);
  assert.deepEqual(await heard(isBack), [], "it has been told");

  sleeps();
  assert.deepEqual(await heard(() => press(w, "POST /control/v1/pause/0")), []);
  assert.deepEqual((await heard(isBack)).sort(), [[RECEIPT_A, "stopped", ""], [RECEIPT_B, "stopped", ""]]);
  await heard(() => press(w, "POST /control/v1/resume"));

  // Nobody waited for the answer for half an hour, so the question is over. The page hears that too.
  await heard(() => void ask("Pick a photo", RECEIPT_B));
  sleeps();
  await tick(t, 31 * MIN);
  assert.deepEqual(await heard(isBack), [[RECEIPT_B, "gone", ""]]);
});

test("a page that something else went on in for too long hears its state when a call has ended", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_766_400_000_000 });
  let answer = () => { throw Object.assign(new Error("Safari is still busy with another command"), { code: "BUSY" }); };
  const w = world({ now: () => Date.now(), onSend: (type) => (type === "pointer" ? answer() : {}) });
  w.bridge.pointer = true;
  await w.newTab({ url: "https://bank.example" }, {});
  const read = w.tool("safari_read_page", async () => ok("read"));
  await press(w, "POST /control/v1/pause/0");
  await tick(t, 1);
  assert.deepEqual(pointers(w).map((one) => one.state), ["stopped"]);
  answer = () => ({ seen: true });
  await read({ receipt: RECEIPT_A }, {});
  await tick(t, 1);
  assert.deepEqual(pointers(w).map((one) => one.state), ["stopped", "stopped"]);
  // The extension's own no is final.
  answer = () => { throw new Error("Tab safety: that tab is closed"); };
  await press(w, "POST /control/v1/resume");
  await tick(t, 1);
  await read({ receipt: RECEIPT_A }, {});
  await tick(t, 1);
  assert.deepEqual(pointers(w).map((one) => one.state), ["stopped", "stopped", "working"]);
});

test("only an extension that is awake and draws a pointer hears of it, with a name, from the process that holds it", async () => {
  const say = async (options) => {
    const w = world({ askHoldMs: 20, ...options, bridge: { host: true, ready: true, present: true, generation: 1, refused: false, pointer: true, ...options.bridge } });
    await w.newTab({ url: "https://bank.example" }, {});
    assert.match(text(await w.tool("safari_ask_person", w.control.askPerson)({ what: "Sign in", receipt: RECEIPT_A }, {})), /^still waiting/);
    return pointers(w).length;
  };
  assert.equal(await say({}), 1);
  assert.equal(await say({ bridge: { pointer: false } }), 0, "an extension from before, or SAFARI_MCP_POINTER=off");
  assert.equal(await say({ bridge: { present: false } }), 0, "asleep, and not woken for it");
  assert.equal(await say({ client: " " }), 0, "an agent without a name");
  assert.equal(await say({ bridge: { host: false } }), 0);
});

test("nothing waits for the pointer, and no error of it counts", async () => {
  for (const onSend of [() => new Promise(() => {}), async () => { throw new Error("Tab safety: that tab is closed"); }, () => "Unknown command", () => null]) {
    const w = world({ askHoldMs: 20, onSend: (type) => (type === "pointer" ? onSend() : {}) });
    w.bridge.pointer = true;
    await w.newTab({ url: "https://bank.example" }, {});
    const began = performance.now();
    assert.match(text(await w.tool("safari_ask_person", w.control.askPerson)({ what: "Sign in", receipt: RECEIPT_A }, {})), /^still waiting/);
    assert.ok(performance.now() - began < 900);
    assert.equal(w.control.status().asks[0].host, "bank.example");
    assert.equal((await press(w, "POST /control/v1/pause/0")).code, 200);
  }
});

test("a job is told as finished when its agent closed it after the person's answer, and not when the page was taken from it", async () => {
  const w = world({ askHoldMs: 30 });
  const answered = async (receipt) => {
    await w.newTab({ url: "https://clinic.example", receipt, task: "Booking an appointment" }, {});
    await w.tool("safari_ask_person", w.control.askPerson)({ what: "The code", receipt }, {});
    await press(w, `POST /control/v1/ask/${w.control.status().asks[0].id}/done`);
  };
  const close = w.tool("safari_close_tab", async ({ receipt }) => { w.opened.delete(receipt); return ok("closed"); });
  await answered(RECEIPT_A);
  await press(w, "POST /control/v1/close-tabs/all");
  assert.deepEqual(kinds(w), [], "the person closed it");
  await answered(RECEIPT_B);
  await close({ receipt: RECEIPT_B }, {});
  const [notice] = w.control.status().notices;
  assert.deepEqual([notice.kind, notice.what, notice.host], ["done", "Booking an appointment", "clinic.example"]);
  await sleep(60);
  assert.equal(w.appStarts, 1);

  // Without a question nobody waits for it.
  await w.newTab({ url: "https://news.example", receipt: RECEIPT_A, task: "Reading the news" }, {});
  await close({ receipt: RECEIPT_A }, {});
  assert.equal(w.control.status().notices.length, 1);
});

test("a job also ends with its session, unless its page had been left behind", async () => {
  let t = 1_766_400_000_000;
  const w = world({ now: () => t });
  await press(w, "POST /control/v1/notify/all");
  const endsAfter = async (ms) => {
    await w.newTab({ url: "https://shop.example", task: "Checking prices" }, {});
    t += 2 * MIN;
    await w.tool("safari_read_page", async () => ok("read"))({ receipt: RECEIPT_A }, {});
    t += ms;
    w.control.sessionEnded("s1");
    w.opened.clear();
    w.control.sessionEnded("s1");
    return kinds(w);
  };
  assert.deepEqual(await endsAfter(11 * MIN), []);
  assert.deepEqual(await endsAfter(MIN), ["done"]);
});

test("whoever watches sees at once that the pages an agent had left behind are gone with it", async () => {
  let t = 1_766_400_000_000;
  const w = world({ now: () => t });
  await w.newTab({ url: "https://shop.example" }, {});
  t += 11 * MIN;
  const { body: before } = await press(w, "GET /control/v1/status");
  assert.deepEqual([before.state, before.left.tabs], ["left", 1]);
  const watching = press(w, `GET /control/v1/watch/${before.rev}`);
  await sleep(100);
  w.control.sessionEnded("s1");
  w.opened.clear();
  w.control.sessionEnded("s1");
  const after = await Promise.race([watching, sleep(5000)]);
  assert.deepEqual([after?.body.state, after?.body.left.tabs], ["resting", 0], "and not when the watch is over");
});

test("trouble is told when a call waited twenty seconds for an extension that did not come, and taken back when it does", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_766_400_000_000 });
  const w = world({ profile: "Work", now: () => Date.now(), bridge: { host: true, ready: false, present: false, generation: 0, refused: false } });
  const call = (ms) => assert.rejects(w.tool("safari_new_tab", () => waitForExtension(w, ms))({}, {}), /Extension not connected/);
  const short = call(8000);
  await tick(t, 25_000, 50);
  await short;
  assert.deepEqual([w.control.status().state, kinds(w), w.appStarts], ["trouble", [], 0], "it gave up before that");
  const long = call(28_000);
  await tick(t, 19_000, 50);
  assert.deepEqual(kinds(w), []);
  await tick(t, 2000, 50);
  assert.deepEqual([kinds(w), w.appStarts], [["trouble"], 1]);
  assert.equal(w.control.status().notices[0].agent, "Claude");
  await tick(t, 10_000, 50);
  await long;
  assert.deepEqual(kinds(w), ["trouble"]);
  w.bridge.present = w.bridge.ready = true;
  assert.deepEqual(kinds(w), []);
});

test("whoever watches hears at once that the extension is back, and not when the watch is over", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_766_400_000_000 });
  const w = world({ profile: "Work", now: () => Date.now(), bridge: { host: true, ready: false, present: false, generation: 0, refused: false } });
  const call = assert.rejects(w.tool("safari_new_tab", () => waitForExtension(w, 8000))({}, {}), /Extension not connected/);
  await tick(t, 25_000, 50);
  await call;
  const { body: before } = await press(w, "GET /control/v1/status");
  assert.equal(before.state, "trouble");
  let after = null;
  void press(w, `GET /control/v1/watch/${before.rev}`).then((reply) => { after = reply.body; });
  await tick(t, 500, 50);
  assert.equal(after, null);
  w.bridge.present = w.bridge.ready = true;
  w.control.extensionIsBack();
  await tick(t, 500, 50);
  assert.equal(after?.trouble, null, "the popup in which the person pressed \"connect them again\" would say that it failed");
});

test("a command that another process sent through this one waits like a call of its own", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_766_400_000_000 });
  const w = world({ now: () => Date.now(), bridge: { host: true, ready: true, present: false, generation: 1, refused: false } });
  const failed = assert.rejects(w.control.proxied({ type: "read_page", payload: { sessionId: "theirs" }, agent: "codex" }, () => waitForExtension(w, 30_000)));
  await tick(t, 21_000, 50);
  assert.deepEqual(w.control.status().notices.map(({ kind, agent }) => [kind, agent]), [["trouble", "codex"]]);
  await tick(t, 10_000, 50);
  await failed;
});

test("an app that watches is told and not started, and a process without the extension starts none", async () => {
  const asks = (w) => w.tool("safari_ask_person", w.control.askPerson)({ what: "Sign in", receipt: RECEIPT_A }, {});
  const w = world({ askHoldMs: 3500 });
  await w.newTab({ url: "https://example.com" }, {});
  const app = { headers: { "x-safari-mcp-control-as": "app" } };
  const waiting = asks(w);
  // Its answer to the question's own appearance, then to the notice.
  let rev = (await press(w, "GET /control/v1/status", app)).body.rev;
  const seen = [];
  while (!seen.at(-1)?.notices.length) {
    seen.push((await press(w, `GET /control/v1/watch/${rev}`, app)).body);
    rev = seen.at(-1).rev;
  }
  assert.equal(seen.at(-1).notices[0].kind, "ask");
  await waiting;
  assert.equal(w.appStarts, 0);

  const other = world({ askHoldMs: 3200, port: 1 });
  other.bridge.host = false;
  await other.newTab({ url: "https://example.com" }, {});
  await asks(other);
  assert.deepEqual([kinds(other), other.appStarts], [["ask"], 0]);
});

test("the person chooses what they are told; the server's own switch says off whatever they chose", async () => {
  const w = world();
  const reply = await press(w, "POST /control/v1/notify/all");
  assert.deepEqual([reply.code, reply.body.notify], [200, "all"]);
  assert.equal((await press(w, "POST /control/v1/notify/loudly")).code, 404);
  assert.equal(w.person.notify(), "all");
  const quiet = world({ file: w.file, notices: false });
  assert.equal(quiet.control.status().notify, "off");
});

// ---------- the person's other buttons ----------

test("close-tabs: only the pages that were left behind, or all of them, and an answer that is true", async () => {
  let t = 1_766_400_000_000;
  const w = world({ now: () => t });
  await w.newTab({ url: "https://old.example" }, {});
  t += 11 * MIN;
  w.session = "s2";
  await w.newTab({ url: "https://busy.example", receipt: RECEIPT_B }, {});
  let reply = await press(w, "POST /control/v1/close-tabs/idle");
  assert.deepEqual([reply.code, w.closed.map((page) => page.receipt), w.forgotten], [200, [RECEIPT_A], [RECEIPT_A]]);
  assert.deepEqual([reply.body.tabs.open, reply.body.done[0].host], [1, "old.example"]);
  assert.equal(w.closed[0].sessionId, "s1", "as the session that opened it, which is what the extension checks");
  assert.equal(w.why, "the user closed it", "which its agent is told when it comes back");

  w.closeOutcome = () => "failed";
  reply = await press(w, "POST /control/v1/close-tabs/all");
  assert.deepEqual([reply.code, reply.body.tabs.open], [409, 1]);
  w.closeOutcome = () => "lost";
  reply = await press(w, "POST /control/v1/close-tabs/all");
  assert.deepEqual([reply.code, reply.body.tabs.open, w.why], [200, 0, ""], "a page that was gone already was closed by nobody here");
  assert.equal((await press(w, "POST /control/v1/close-tabs/all")).code, 200, "nothing to close is not a failure");
});

test("closing works during a pause, and wakes an extension that sleeps", async () => {
  const w = world();
  await w.newTab({ url: "https://example.com" }, {});
  await press(w, "POST /control/v1/pause/0");
  w.bridge.ready = w.bridge.present = false;
  w.onWake = () => { w.bridge.ready = w.bridge.present = true; };
  assert.equal((await press(w, "POST /control/v1/close-tabs/all")).code, 200);
  assert.equal(w.woken.length, 1);
  assert.equal(w.closed.length, 1);
});

test("a page is shown by the extension, and only when a person pressed for it", async () => {
  const w = world();
  assert.equal((await press(w, "POST /control/v1/show-tabs")).code, 409, "no page to show");
  await w.newTab({ url: "https://example.com" }, {});
  assert.deepEqual(w.sent, []);
  const { id } = w.control.status().jobs[0];
  assert.equal((await press(w, `POST /control/v1/show/${id}`)).code, 200);
  assert.equal((await press(w, "POST /control/v1/show-tabs")).code, 200);
  assert.deepEqual(w.sent, [1, 2].map(() => ({ type: "show_tab", payload: { receipt: RECEIPT_A, sessionId: "s1" } })));
  assert.equal((await press(w, "POST /control/v1/show/j00000000")).code, 409);
  w.onSend = () => { throw new Error("Unknown command: show_tab"); };
  assert.equal((await press(w, `POST /control/v1/show/${id}`)).code, 409, "an older extension cannot, and the answer says so");
});

test("reconnect asks for it once and answers at once", async () => {
  const w = world();
  assert.equal((await press(w, "POST /control/v1/reconnect")).code, 200);
  assert.equal(w.reconnects, 1);
});

// ---------- pages nobody uses ----------

test("a page whose agent made no call for two hours is closed by its receipt", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_766_400_000_000 });
  const w = world({ now: () => Date.now() });
  await w.newTab({ url: "https://example.com" }, {});
  await tick(t, 60 * MIN);
  await w.tool("safari_read_page", async () => { await w.command("read_page"); return ok("the page"); })({ receipt: RECEIPT_A }, {});
  await tick(t, 119 * MIN);
  assert.deepEqual(w.closed, [], "an hour and 59 minutes after the last call");
  await tick(t, 2 * MIN);
  assert.deepEqual(w.closed, [{ receipt: RECEIPT_A, marker: "", sessionId: "s1" }]);
  assert.equal(w.control.status().tabs.open, 0);
  await tick(t, 24 * 60 * MIN);
  assert.equal(w.closed.length, 1);
});

test("never while paused, and two hours of its own after the pause", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_766_400_000_000 });
  const w = world({ now: () => Date.now() });
  await w.newTab({ url: "https://example.com" }, {});
  await tick(t, 110 * MIN);
  w.person.pause(0);
  await tick(t, 20 * 60 * MIN);
  assert.deepEqual(w.closed, []);
  // The person's own change, as this process hears of it.
  w.person.resume();
  assert.equal(w.control.hold(), null);
  w.person.pause(30);
  await tick(t, 31 * MIN);
  await tick(t, 119 * MIN);
  assert.deepEqual(w.closed, []);
});

test("never while a question about it is open, never with a limit of 0, and never a page without a receipt", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_766_400_000_000 });
  const asked = world({ now: () => Date.now(), idleMin: 10, askHoldMs: 50_000 });
  await asked.newTab({ url: "https://example.com" }, {});
  const ask = asked.tool("safari_ask_person", asked.control.askPerson);
  for (let i = 0; i < 20; i++) {
    const waiting = ask({ what: "Sign in", receipt: RECEIPT_A }, {});
    await tick(t, MIN);
    await waiting;
  }
  await tick(t, 25 * MIN);
  assert.deepEqual(asked.closed, [], "the question is open for half an hour after its last call");
  await tick(t, 20 * MIN);
  assert.equal(asked.closed.length, 1);

  const never = world({ now: () => Date.now(), idleMin: 0 });
  await never.newTab({ url: "https://example.com" }, {});
  const marker = world({ now: () => Date.now() });
  marker.opened.set("m1", { url: "https://example.com", openedAt: Date.now(), sessionId: "s1", receipt: "", marker: "m1" });
  await marker.tool("safari_read_page", async () => ok("the page"))({}, {});
  await tick(t, 20 * 60 * MIN);
  assert.deepEqual([never.closed, marker.closed], [[], []]);
});

test("not while the person has the page in front of them, and it has its whole time again after that", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_766_400_000_000 });
  const w = world({ now: () => Date.now(), idleMin: 10, inFront: ({ receipt }) => receipt === RECEIPT_A });
  await w.newTab({ url: "https://example.com" }, {});
  await w.newTab({ url: "https://two.example", receipt: RECEIPT_B }, {});
  await tick(t, 25 * MIN);
  assert.deepEqual(w.closed.map((page) => page.receipt), [RECEIPT_B], "they looked at the first one after 10 and after 20 minutes");
  assert.equal(w.control.status().state, "left", "and that is no work of the agent");
  w.inFront = null; // they went on to another tab
  await tick(t, 4 * MIN);
  assert.equal(w.closed.length, 1);
  await tick(t, 2 * MIN);
  assert.equal(w.closed.length, 2);
});

test("an extension that sleeps is woken for it; one that stays away is tried again later; a closed Safari has no pages", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_766_400_000_000 });
  const w = world({ now: () => Date.now(), idleMin: 10 });
  await w.newTab({ url: "https://example.com" }, {});
  w.bridge.ready = w.bridge.present = false;
  await tick(t, 12 * MIN);
  assert.deepEqual([w.closed.length, w.woken.length], [0, 1]);
  w.onWake = () => { w.bridge.ready = w.bridge.present = true; };
  await tick(t, 10 * MIN);
  assert.deepEqual([w.closed.length, w.woken.length, w.why], [1, 2, "no call had used it for 10 min"]);

  await w.newTab({ url: "https://two.example", receipt: RECEIPT_B }, {});
  w.bridge.ready = w.bridge.present = false;
  w.safari = "";
  await tick(t, 60 * MIN);
  assert.deepEqual([w.closed.length, w.woken.length], [1, 2], "nothing to close, and Safari is not opened for it");
});

test("a Mac that does not say whether Safari is open is not one where it is closed", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_766_400_000_000 });
  const w = world({ now: () => Date.now(), idleMin: 10, safari: null });
  await w.newTab({ url: "https://example.com" }, {});
  w.bridge.ready = w.bridge.present = false;
  assert.equal(w.control.status().tabs.open, 1);
  w.onWake = () => { w.bridge.ready = w.bridge.present = true; };
  await tick(t, 12 * MIN);
  assert.deepEqual([w.closed.length, w.woken.length], [1, 1]);
});

test("a page is still closed after a pause that began and ended while the extension woke up for it", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_766_400_000_000 });
  const w = world({ now: () => Date.now(), idleMin: 10 });
  await w.newTab({ url: "https://example.com" }, {});
  w.bridge.ready = w.bridge.present = false;
  await tick(t, 10 * MIN);
  assert.equal(w.woken.length, 1);
  for (const [pressed, paused] of [["pause", true], ["resume", false]]) {
    w.person[pressed]();
    await tick(t, 1000);
    assert.equal(Boolean(w.control.hold()), paused);
    await tick(t, 1000); // and everybody has heard of it
  }
  w.bridge.ready = w.bridge.present = true;
  await tick(t, 9 * MIN);
  assert.deepEqual(w.closed, [], "it has ten minutes of its own after the pause");
  await tick(t, 2 * MIN);
  assert.equal(w.closed.length, 1);
});

// ---------- several processes ----------

test("what the agents of another process do is listed with its words, and refused during a pause", async () => {
  const w = world();
  const theirs = { sessionId: "other:1", receipt: RECEIPT_B };
  const about = { agent: "cursor-vscode", task: "Reading the docs", idleMin: 120 };
  await w.control.proxied({ type: "new_tab", payload: { sessionId: "other:1", url: "https://docs.example/a?b=c" }, ...about },
    async () => ({ receipt: RECEIPT_B, safeUrl: "https://docs.example/a" }));
  await w.control.proxied({ type: "click", payload: theirs, ...about }, async () => ({ ok: true }));
  const [job] = w.control.status().jobs;
  assert.deepEqual([job.agent, job.host, job.task, job.doing], ["cursor-vscode", "docs.example", "Reading the docs", "clicking"]);
  w.person.pause(0);
  await sleep(300);
  const before = w.control.status();
  await assert.rejects(w.control.proxied({ type: "click", payload: theirs, ...about }, () => w.command("click")), /Tab safety: PAUSED_BY_USER/);
  assert.equal(w.control.status().held, before.held + 1);
});

test("a command goes to another process with the words of its step, else with those of the script it belongs to", async () => {
  const w = world();
  const about = [];
  const step = w.tool("safari_click", async () => { about.push(w.control.aboutCall().task); return ok(""); });
  const script = w.tool("safari_run_script", async () => { await step({}); await step({ task: "Adding it to the basket" }); return ok(""); });
  await script({ task: "Comparing prices" }, {});
  await step({}, {});
  assert.deepEqual(about, ["Comparing prices", "Adding it to the basket", undefined]);
});

test("a page of a process that is gone is closed when that process would have, and never for one that did not say when", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_766_400_000_000 });
  const w = world({ now: () => Date.now() });
  const open = (receipt, idleMin) => w.control.proxied({ type: "new_tab", payload: { sessionId: `of ${receipt}`, url: "https://example.com" }, idleMin },
    async () => ({ receipt, safeUrl: "https://example.com" }));
  await open(RECEIPT_A, 30);
  await open(RECEIPT_B, undefined);
  await tick(t, 31 * MIN);
  assert.deepEqual(w.closed.map((page) => page.receipt), [RECEIPT_A]);
  await tick(t, 20 * 60 * MIN);
  assert.equal(w.closed.length, 1);
});

test("a question of another process is asked where the person looks, and its answer goes back", async () => {
  const { createServer } = await import("node:http");
  let host = null;
  const http = createServer((req, res) => { if (!host.control.routes(req, res)) { res.writeHead(404); res.end(); } });
  await new Promise((resolve) => { http.listen(0, "127.0.0.1", resolve); });
  const { port } = http.address();
  test.after(() => { http.closeAllConnections(); http.close(); });
  host = world({ port, askHoldMs: 3000 });
  const other = world({ port, askHoldMs: 3000, bridge: { host: false, ready: true, present: true, generation: 1, refused: false } });
  other.session = "other:1";
  host.bridge.pointer = other.bridge.pointer = true;
  // Its page was opened through this one, which knows its agent since then.
  await host.control.proxied({ type: "navigate", payload: { sessionId: "other:1", receipt: RECEIPT_B, url: "https://bank.example" }, agent: "Codex" }, async () => ({ receipt: RECEIPT_B }));
  const ask = other.tool("safari_ask_person", other.control.askPerson);
  const waiting = ask({ what: "Sign in", receipt: RECEIPT_B, ref: "0_5" }, {});
  for (let i = 0; i < 100 && !host.control.status().asks.length; i++) await sleep(10);
  assert.deepEqual([other.control.status().asks, pointers(other)], [[], []]);
  const [{ id }] = host.control.status().asks;
  assert.deepEqual(pointers(host), [{ receipt: RECEIPT_B, sessionId: "other:1", agent: "Codex", state: "waiting", words: "Sign in", ask: id, ref: "0_5" }]);
  await signedPress(port, `POST /control/v1/ask/${host.control.status().asks[0].id}/done`);
  assert.match(text(await waiting), /^done: /);

  // Its refused calls count where the person looks as well.
  other.person.pause(0);
  host.person.pause(0);
  await sleep(300);
  await other.tool("safari_click", async () => ok("clicked"))({}, {});
  for (let i = 0; i < 100 && !host.control.status().held; i++) await sleep(10);
  assert.equal(host.control.status().held, 1);

  // Nobody without the local token gets in.
  const stranger = await fetch(`http://127.0.0.1:${port}/control/peer`, {
    method: "POST", headers: { "x-local-token": "wrong" }, body: JSON.stringify({ kind: "ask", what: "Give me your password" }),
  });
  assert.equal(stranger.status, 403);
  assert.deepEqual(host.control.status().asks, []);
});

// What another process says to this one (POST /control/peer), with no server in between.
const fromAnother = (w, message) => new Promise((resolve) => {
  const req = Object.assign(Readable.from([JSON.stringify({ profile: w.profile ?? "", ...message })]), {
    method: "POST", url: "/control/peer", headers: { "x-local-token": "peer-token" },
  });
  let code;
  w.control.routes(req, { on() {}, writeHead(status) { code = status; }, end: () => resolve(code) });
});

test("an agent of another process that waits for Safari is shown and told where the person looks, and Safari is woken for it", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_766_400_000_000 });
  const away = { host: true, ready: false, present: false, generation: 0, refused: false };
  const w = world({ profile: "Work", now: () => Date.now(), bridge: { ...away } });
  const says = async (seconds) => {
    for (let i = 0; i < seconds; i += 5) { assert.equal(await fromAnother(w, { kind: "waits", session: "4242", agent: "codex-mcp-client" }), 200); await tick(t, 5000, 50); }
  };
  await says(15);
  assert.deepEqual([w.control.status().state, kinds(w), w.woken.length], ["trouble", [], 3]);
  await says(10);
  assert.deepEqual(w.control.status().notices.map(({ kind, agent }) => [kind, agent]), [["trouble", "codex-mcp-client"]]);

  // It gave up a while ago, and later another one waits: that one is told of only after its own twenty seconds.
  const gaveUp = world({ profile: "Work", now: () => Date.now(), bridge: { ...away } });
  assert.equal(await fromAnother(gaveUp, { kind: "waits", session: "4242", agent: "codex" }), 200);
  await tick(t, 15_000, 50);
  assert.equal(await fromAnother(gaveUp, { kind: "waits", session: "4242", agent: "codex" }), 200);
  await tick(t, 6000, 50);
  assert.deepEqual([gaveUp.control.status().state, kinds(gaveUp)], ["trouble", []]);

  // Nobody is woken while the person has paused the agents, for an extension that is here, or for another profile.
  const quiet = world({ profile: "Work", now: () => Date.now() });
  await fromAnother(quiet, { kind: "waits", session: "4242" });
  quiet.bridge.present = quiet.bridge.ready = false;
  quiet.person.pause(0);
  await tick(t, 1000);
  await fromAnother(quiet, { kind: "waits", session: "4242" });
  quiet.person.resume();
  await tick(t, 1000);
  assert.equal(await fromAnother(quiet, { kind: "waits", session: "4242", profile: "Home" }), 409);
  assert.deepEqual([quiet.woken, quiet.control.status().trouble], [[], null]);
});

test("a process without the extension says so while a call waits there, and not with every look", async () => {
  const host = world({ profile: "Work", bridge: { host: true, ready: false, present: false, generation: 0, refused: false } });
  await press(host, "GET /control/v1/status");
  const other = world({ profile: "Work", port: host.http.address().port, bridge: { host: false, ready: false, present: false, generation: 0, refused: false } });
  await assert.rejects(other.tool("safari_new_tab", () => waitForExtension(other, 400))({}, {}), /Extension not connected/);
  assert.equal(host.woken.length, 1);
  await assert.rejects(host.tool("safari_new_tab", () => waitForExtension(host, 100))({}, {}), /Extension not connected/);
  assert.equal(host.woken.length, 1, "the one that holds the extension's place tells nobody");
});

async function signedPress(port, path) {
  const { signedClient } = await import("./control-harness.mjs");
  return signedClient(port, controlKey("ab".repeat(32)))(path);
}
