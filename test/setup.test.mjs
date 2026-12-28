#!/usr/bin/env node
/**
 * safari_setup: one step at a time, in words for a person who never opened a terminal.
 *
 * What a new person met before this existed: safari_doctor listed four failed checks about
 * permissions, none of which they needed, and said nothing about the app they had not installed. The
 * agent in between had to guess. So the tests below play the person and the Mac: an app appears, a
 * code is typed, Safari is closed, somebody walks away. pluginkit, pgrep, plutil and open are
 * stand-ins, the clock is one too, and the home folder is a new one each time.
 *
 * Run:  node --test test/setup.test.mjs
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { once } from "node:events";
import { PassThrough } from "node:stream";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  DOWNLOAD_URL, EXTENSION_ID, MAX_WAIT_MS, QUIET_WAIT_MS,
  askHost, connectionSigns, createSetup, hostVersionNote, installedExtension, nextStep, setupCommand,
} from "../src/setup.js";
import { PAIRING_TTL_MS, consumePairingCode } from "../src/pairing.js";
import { createLedger, noteConnect, noteVerdict, noteVerified } from "../src/worker-ledger.js";

const T0 = new Date(2026, 11, 22, 14, 0).getTime();
const KEY = "ab".repeat(32);
const SECOND = 1000;

function temporaryFolder(t) {
  const folder = mkdtempSync(join(tmpdir(), "safari-mcp-setup-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  return folder;
}

/** A Mac with a person in front of it. Time passes only while a call waits. */
function aMac(t, options = {}) {
  const home = options.home || temporaryFolder(t);
  const mac = {
    home, time: T0, session: "_default", installed: "", safari: "27.3", running: true, locked: false,
    link: { connected: false }, opened: [], commands: [], woken: [], openFails: "",
    ...options,
  };
  const later = [];
  /** Something the person does, or Safari, that many seconds from now. */
  mac.after = (seconds, act) => {
    later.push([mac.time + seconds * SECOND, act]);
    later.sort((a, b) => a[0] - b[0]);
  };
  mac.installApp = ({ permissions = ["tabs"], key = false, folder = join(home, "Applications") } = {}) => {
    const extension = join(folder, "Safari MCP.app", "Contents", "PlugIns", "Safari MCP Extension.appex");
    mkdirSync(join(extension, "Contents", "Resources"), { recursive: true });
    writeFileSync(join(extension, "Contents", "Resources", "manifest.json"), JSON.stringify({ permissions }));
    if (key) writeFileSync(join(extension, "Contents", "Resources", "bridge-auth-token"), "x");
    mac.installed = extension;
  };
  mac.pairingFile = join(home, ".safari-mcp-pairing");
  mac.type = (code) => consumePairingCode(code, { file: mac.pairingFile, now: mac.time });
  mac.connect = () => { mac.link = { ...mac.link, connected: true }; };

  const setup = createSetup({
    connection: () => (typeof mac.link === "function" ? mac.link() : mac.link),
    version: () => "2.26.0", key: () => KEY, profile: mac.profile || "", platform: mac.platform || "darwin",
    wake: (reason) => mac.woken.push(reason), locked: () => mac.locked, session: () => mac.session,
    home, now: () => mac.time, startedAt: mac.startedAt ?? T0 - 60 * 60 * SECOND,
    sleep: async (ms) => {
      mac.time += ms;
      while (later.length && later[0][0] <= mac.time) later.shift()[1]();
    },
    run: async (file, args) => {
      mac.commands.push(file);
      if (file === "pluginkit") {
        return mac.installed
          ? `     ${EXTENSION_ID}(2.10.38)\tC0FFEE00-0000-4000-8000-000000000000\t2026-12-22 06:26:29 +0000\t${mac.installed}\n (1 plug-in)\n`
          : "  (no matches)\n";
      }
      if (file === "pgrep") {
        if (mac.running === null) throw Object.assign(new Error("Command failed: pgrep -x Safari"), { code: null, killed: true });
        if (!mac.running) throw Object.assign(new Error("Command failed: pgrep -x Safari"), { code: 1 });
        return "501\n";
      }
      if (file === "plutil") return `${mac.safari}\n`;
      assert.equal(file, "open", `an unexpected program was started: ${file}`);
      if (mac.openFails) throw new Error(mac.openFails);
      mac.opened.push(args);
      return "";
    },
    ...mac.deps,
  });
  /** What safari_setup answers, and how long the call took. */
  mac.ask = async (args) => {
    const from = mac.time;
    const { step, say, detail } = await setup.step(args);
    return { step, say, detail, seconds: Math.round((mac.time - from) / SECOND) };
  };
  mac.setup = setup;
  return mac;
}

const codeIn = (text) => text.match(/\b\d{4}-\d{4}\b/)?.[0];

// ── The whole way ───────────────────────────────────────────────────────────

test("from nothing to connected, with the extension that needs a code", async (t) => {
  const mac = aMac(t);

  const first = await mac.ask();
  assert.equal(first.step, "get_app");
  assert.equal(first.say, "To work in your Safari I need a small Mac app, installed once. Shall I open the download?");
  assert.equal(first.seconds, 0, "the question has to reach the person before anything is waited for");
  assert.match(first.detail, /wait for the answer/);
  assert.deepEqual(mac.opened, [], "nothing opens before the person said yes");

  const yes = await mac.ask({ open: true });
  assert.equal(yes.step, "get_app");
  assert.deepEqual(mac.opened, [["-a", "Safari", DOWNLOAD_URL]]);
  assert.match(yes.say, /^The download is starting in Safari\. When it is there, drag Safari MCP from Downloads into Applications and open it\.$/);

  mac.after(17, () => mac.installApp());
  const installed = await mac.ask();
  assert.equal(installed.step, "turn_on");
  assert.equal(installed.seconds, 17, "the answer comes when the app is there, not at the end of the wait");
  assert.equal(installed.say,
    "Open the Safari MCP app and click its button. In Safari tick Safari MCP, click Turn On, then Always Allow on Every Website.");

  // Nothing can be seen of an extension without a key, so the code follows at once.
  const code = await mac.ask();
  assert.equal(code.step, "type_code");
  assert.equal(code.seconds, 0);
  assert.match(code.say, /^Click the Safari MCP icon in Safari's toolbar, type \d{4}-\d{4} and press Return\.$/);

  mac.after(30, () => assert.equal(mac.type(codeIn(code.say)), "ok"));
  mac.after(34, () => mac.connect());
  const done = await mac.ask();
  assert.deepEqual([done.step, done.say, done.seconds], ["ready", "Connected. What should I do in Safari?", 34]);
  assert.match(done.detail, /safari_new_tab/);
  assert.equal(mac.opened.length, 1, "only the download was ever opened");
});

test("an extension that gets the key from its own app needs no code", async (t) => {
  const mac = aMac(t);
  mac.installApp({ permissions: ["tabs", "nativeMessaging"] });

  const first = await mac.ask();
  assert.equal(first.step, "turn_on");
  assert.match(first.detail, /Called with open: true, it also opens the app for them\./);

  mac.after(21, () => mac.connect());
  const done = await mac.ask();
  assert.deepEqual([done.step, done.seconds], ["ready", 21]);
});

test("the code of an app that cannot read the key file is in the hint", async (t) => {
  // The extension asks its app for the key first, and shows the field for a code only when that fails.
  const mac = aMac(t);
  mac.installApp({ permissions: ["nativeMessaging"] });
  const first = await mac.ask();
  assert.equal(codeIn(first.say + first.detail), undefined, "a code nobody asked for would only confuse");

  const stuck = await mac.ask();
  assert.deepEqual([stuck.step, stuck.seconds], ["turn_on", 50]);
  assert.equal(mac.type(codeIn(stuck.detail)), "ok");
});

test("open: true opens the app, once", async (t) => {
  const mac = aMac(t);
  mac.installApp({ permissions: ["nativeMessaging"] });
  await mac.ask();
  const opened = await mac.ask({ open: true });
  assert.deepEqual(mac.opened, [[join(mac.home, "Applications", "Safari MCP.app")]]);
  assert.match(opened.say, /^The Safari MCP app is open: click its button\. In Safari tick Safari MCP/);

  // Agents repeat their arguments. The person must not get the same window or download each time.
  const again = await mac.ask({ open: true });
  assert.equal(again.seconds, MAX_WAIT_MS / SECOND);
  assert.equal(again.say, opened.say);
  assert.equal(mac.opened.length, 1);
});

test("two calls at the same moment open the download once", async (t) => {
  const mac = aMac(t);
  await Promise.all([mac.ask({ open: true }), mac.ask({ open: true })]);
  assert.equal(mac.opened.length, 1);
});

test("what could not be opened is said, and tried again when asked again", async (t) => {
  const mac = aMac(t, { openFails: "Command failed: open\nUnable to find application" });
  const failed = await mac.ask({ open: true });
  assert.equal(failed.step, "get_app");
  assert.match(failed.say, /Shall I open the download\?/);
  assert.match(failed.detail, /It could not be opened from here \(Command failed: open\), so the person has to open it\./);
  mac.openFails = "";
  await mac.ask({ open: true });
  assert.equal(mac.opened.length, 1);
});

// ── Waiting ─────────────────────────────────────────────────────────────────

test("a call that waited in vain says so within the minute many clients allow", async (t) => {
  const mac = aMac(t);
  await mac.ask();
  const waited = await mac.ask();
  assert.deepEqual([waited.step, waited.seconds], ["get_app", 50]);
  assert.match(waited.detail, /nothing changed while this call waited/);
  assert.match(waited.detail, /If they are away, stop here/);
  assert.match(waited.detail, /If they are stuck: If Downloads holds only a zip file, a double-click opens it\./);
});

test("a cancelled call stops waiting", async (t) => {
  const mac = aMac(t);
  await mac.ask();
  const cancel = new AbortController();
  mac.after(5, () => cancel.abort());
  const from = mac.time;
  await mac.setup.step({}, { signal: cancel.signal });
  assert.equal(mac.time - from, 5 * SECOND);
});

test("half an hour later the person is asked anew", async (t) => {
  const mac = aMac(t);
  await mac.ask();
  mac.time += 31 * 60 * SECOND;
  assert.equal((await mac.ask()).seconds, 0);
});

test("each session is told for itself, and both get the same code", async (t) => {
  const mac = aMac(t);
  mac.installApp();
  const codes = [];
  for (const session of ["first", "second"]) {
    mac.session = session;
    const turnOn = await mac.ask();
    assert.deepEqual([turnOn.step, turnOn.seconds], ["turn_on", 0], `${session}: nobody told this conversation yet`);
    codes.push(codeIn((await mac.ask()).say));
  }
  assert.ok(codes[0]);
  assert.equal(codes[0], codes[1], "a second code would make the one in the other window useless");
});

test("on a locked Mac the agent hears that nobody is there", async (t) => {
  const mac = aMac(t, { locked: true });
  assert.match((await mac.ask()).detail, /The Mac is locked right now, so nobody can do this before it is unlocked\./);
  mac.locked = false;
  assert.doesNotMatch((await mac.ask()).detail, /locked/);
});

// ── The code ────────────────────────────────────────────────────────────────

/** Up to the moment a code is on the person's screen. */
async function untilCode(t, options) {
  const mac = aMac(t, options);
  mac.installApp();
  await mac.ask();
  const { say } = await mac.ask();
  return { mac, code: codeIn(say) };
}

test("after the right code nobody is given another one while Safari connects", async (t) => {
  // With a profile the extension first proves where it runs, which takes seconds. In that time the
  // code file is gone, and asking for "the current code" made a new one: the person who had just
  // typed the right code would have been told to type another.
  const { mac, code } = await untilCode(t, { profile: "Work" });
  mac.after(10, () => assert.equal(mac.type(code), "ok"));
  mac.after(22, () => mac.connect());
  const done = await mac.ask();
  assert.deepEqual([done.step, done.seconds], ["ready", 22]);
});

test("a right code that leads nowhere is not waited for without end", async (t) => {
  const { mac, code } = await untilCode(t);
  mac.after(5, () => mac.type(code));
  const next = await mac.ask();
  assert.equal(next.step, "type_code");
  assert.ok(next.seconds >= 30 && next.seconds < 50, `it took ${next.seconds} s`);
  assert.notEqual(codeIn(next.say), code);

  // The right code just before the call runs out of time.
  mac.after(45, () => assert.equal(mac.type(codeIn(next.say)), "ok"));
  const late = await mac.ask();
  assert.equal(late.seconds, 50);
  assert.equal(late.say, "That was the right code. One moment, Safari is connecting.");
});

test("wrong tries bring a new code, and too many of them a pause", async (t) => {
  let { mac, code } = await untilCode(t);
  for (let round = 0; round < 4; round++) {
    const told = code;
    mac.after(3, () => {
      const wrong = told === "0000-0000" ? "1111-1111" : "0000-0000";
      for (let i = 0; i < 5; i++) assert.equal(mac.type(wrong), "invalid");
    });
    const next = await mac.ask();
    assert.equal(next.step, "type_code");
    assert.equal(next.seconds, 3, "a burned code is replaced at once");
    code = codeIn(next.say);
    if (round < 3) assert.ok(code && code !== told);
    else assert.match(next.say, /^Too many wrong codes were typed\. Wait until 15:\d\d, and then I will give you a new one\.$/);
  }
});

test("a code does not change under the person's fingers, and a new one comes when it ran out", async (t) => {
  const { mac, code } = await untilCode(t);
  const toldAt = mac.time;
  while (mac.time < toldAt + PAIRING_TTL_MS - 3 * 60 * SECOND) assert.equal(codeIn((await mac.ask()).say), code);
  // Less than two minutes are left somewhere in this call. It keeps the code all the same.
  let next;
  do next = await mac.ask(); while (codeIn(next.say) === code);
  assert.equal(next.step, "type_code");
  assert.match(codeIn(next.say), /^\d{4}-\d{4}$/);
  assert.ok(mac.time - toldAt > PAIRING_TTL_MS - 2 * 60 * SECOND, "it was replaced too early");
});

// ── It worked here before ───────────────────────────────────────────────────

test("a connection that comes back by itself is not worth a word", async (t) => {
  const home = temporaryFolder(t);
  aMac(t, { home }).setup.noteConnected("2.10.38");

  const mac = aMac(t, { home, time: T0 + 24 * 60 * 60 * SECOND });
  mac.installApp();
  mac.after(9, () => mac.connect());
  const back = await mac.ask();
  assert.deepEqual([back.step, back.seconds], ["ready", 9]);
  assert.deepEqual(mac.woken, ["setup"], "the extension is woken once");
});

test("a connection that does not come back needs one click", async (t) => {
  const home = temporaryFolder(t);
  aMac(t, { home, profile: "Work" }).setup.noteConnected("2.10.38");

  const mac = aMac(t, { home, profile: "Work", time: T0 + 60 * SECOND });
  mac.installApp();
  const click = await mac.ask();
  assert.equal(click.seconds, QUIET_WAIT_MS / SECOND);
  assert.equal(click.step, "type_code");
  assert.match(click.say,
    /^Click the Safari MCP icon in the toolbar of a "Work" window of Safari\. If it asks for a code, type \d{4}-\d{4} and press Return\.$/);

  // It stays this step. It used to fall back to "turn it on", as for a new person.
  mac.after(12, () => mac.connect());
  const done = await mac.ask();
  assert.deepEqual([done.step, done.seconds], ["ready", 12]);
  assert.deepEqual(mac.woken, ["setup"]);
});

test("a report wakes an extension that sleeps, waits a moment for it, and tells the person nothing", async (t) => {
  const mac = aMac(t);
  mac.installApp();
  mac.setup.noteConnected("2.10.38");
  const glance = async () => {
    const from = mac.time;
    const seen = await mac.setup.glance();
    return { ...seen, seconds: Math.round((mac.time - from) / SECOND) };
  };
  mac.after(2, mac.connect);
  const awake = await glance();
  assert.deepEqual([awake.connected, awake.seconds, awake.where], [true, 2, "Safari MCP works in the Safari profile it was turned on in."]);
  assert.deepEqual(mac.woken, ["doctor"]);

  mac.link = { connected: false };
  const asleep = await glance();
  assert.deepEqual([asleep.connected, asleep.quiet, asleep.seconds], [false, true, 5]);
  // The next safari_setup still has its own wait, and says the step as if for the first time.
  const { say, seconds } = await mac.ask();
  assert.match(say, /^Click the Safari MCP icon in Safari's toolbar\. If it asks for a code/);
  assert.equal(seconds, QUIET_WAIT_MS / SECOND);
});

test("a report knows how far this conversation is, and says a second version on the Mac", async (t) => {
  const mac = aMac(t);
  mac.installApp();
  assert.match((await mac.setup.glance()).say, /^Open the Safari MCP app and click its button\./);
  await mac.ask();
  assert.match((await mac.setup.glance()).say, /type \d{4}-\d{4} and press Return\.$/);
  mac.link = { connected: true, hostVersion: "2.24.0" };
  assert.match((await mac.setup.glance()).note, /^An older copy of Safari MCP \(2\.24\.0\)/);
});

test("a server that has just started gives the extension a moment before it says to turn it on", async (t) => {
  // The extension looks for a server at growing distances. One that is on would be told "turn it on".
  const mac = aMac(t, { startedAt: T0 - 4 * SECOND });
  mac.installApp();
  mac.after(11, () => mac.connect());
  assert.deepEqual([(await mac.ask()).step, mac.time - T0], ["ready", 11 * SECOND]);

  const off = aMac(t, { startedAt: T0 - 4 * SECOND });
  off.installApp();
  const told = await off.ask();
  assert.deepEqual([told.step, told.seconds], ["turn_on", 16]);
});

test("an extension that is there with another key gets its code at once, also right after the start", async (t) => {
  const mac = aMac(t, { startedAt: T0 - SECOND, link: { connected: false, signs: { needsCode: true } } });
  mac.installApp();
  mac.setup.noteConnected("2.10.38");
  const next = await mac.ask();
  assert.deepEqual([next.step, next.seconds], ["type_code", 0], "nothing can come back by itself here, so nothing is waited for");
  assert.deepEqual(mac.woken, []);
});

test("an app installed again in this conversation starts from the beginning", async (t) => {
  const home = temporaryFolder(t);
  aMac(t, { home }).setup.noteConnected();
  const mac = aMac(t, { home });
  assert.equal((await mac.ask()).step, "get_app");
  mac.after(8, () => mac.installApp());
  const next = await mac.ask();
  assert.deepEqual([next.step, next.seconds], ["turn_on", 8], "a new copy is turned off and has no key: there is nothing to wait for");
});

test("the last connection is written down privately, for its profile, once an hour", async (t) => {
  const mac = aMac(t, { profile: "Work" });
  const file = join(mac.home, ".safari-mcp", "setup.json");
  const read = () => JSON.parse(readFileSync(file, "utf8")).connected;
  mac.setup.noteConnected("2.10.38");
  assert.equal(statSync(file).mode & 0o777, 0o600);
  assert.equal(statSync(join(mac.home, ".safari-mcp")).mode & 0o777, 0o700);
  assert.deepEqual(read(), { Work: { at: T0, build: "2.10.38" } });

  mac.time += 59 * 60 * SECOND;
  mac.setup.noteConnected("2.10.38");
  assert.equal(read().Work.at, T0, "a worker that reconnects all the time must not write each time");
  mac.time += 2 * 60 * SECOND;
  mac.setup.noteConnected("2.10.38");
  assert.equal(read().Work.at, mac.time);

  const other = aMac(t, { home: mac.home });
  other.setup.noteConnected("2.10.38");
  assert.deepEqual(Object.keys(read()), ["Work", ""], "the other profile's entry stays");

  // Whatever is in that file, the worst case is one step more than needed.
  for (const content of ["", "{", '{"v":2}', '{"v":1,"connected":7}', '{"v":1,"connected":{"":null}}', '{"v":1,"connected":{"":{"at":"x"}}}']) {
    writeFileSync(file, content);
    const later = aMac(t, { home: mac.home });
    later.installApp();
    assert.equal((await later.ask()).step, "turn_on", content);
  }
});

// ── What else can be wrong ──────────────────────────────────────────────────

test("Safari is closed", async (t) => {
  const mac = aMac(t, { running: false });
  mac.installApp();
  const closed = await mac.ask();
  assert.deepEqual([closed.step, closed.say], ["turn_on", "Safari is closed. Open it, and I continue by myself."]);
  assert.deepEqual(mac.opened, []);
  await mac.ask({ open: true });
  assert.deepEqual(mac.opened, [["-g", "-a", "Safari"]], "it opens behind the person's work");
  mac.after(2, () => { mac.running = true; });
  assert.match((await mac.ask()).say, /^Open the Safari MCP app/);
});

test("a Mac too busy to say whether Safari runs does not send anybody to open it", async (t) => {
  const mac = aMac(t, { running: null });
  mac.installApp();
  assert.match((await mac.ask()).say, /^Open the Safari MCP app/);
});

test("a Safari that is too old is updated before anything is installed", async (t) => {
  const mac = aMac(t, { safari: "17.6" });
  const old = await mac.ask();
  assert.equal(old.step, "get_app");
  assert.match(old.say, /^This Mac has Safari 17\.6, and Safari MCP needs 18\.4 or newer\./);
  await mac.ask({ open: true });
  assert.doesNotMatch(mac.opened.flat().join(" "), /github/, "a download would lead nowhere");
  mac.after(20, () => { mac.safari = "18.4"; });
  assert.match((await mac.ask()).say, /Shall I open the download\?/);
});

test("an app opened from Downloads is moved first", async (t) => {
  const mac = aMac(t);
  mac.installed = "/private/var/folders/x/T/AppTranslocation/0/d/Safari MCP.app/Contents/PlugIns/Safari MCP Extension.appex";
  const move = await mac.ask();
  assert.equal(move.step, "get_app");
  assert.match(move.say, /^Safari MCP has to be in your Applications folder\./);
});

test("not a Mac: nothing is looked for", async (t) => {
  const mac = aMac(t, { platform: "linux" });
  assert.match((await mac.ask()).say, /works only on a Mac/);
  assert.deepEqual(mac.commands, []);
});

test("when macOS does not tell whether the app is there, the person is not sent to download it", async () => {
  const facts = { platform: "darwin", extension: undefined, safariRunning: true, code: () => ({ code: "1234-5678" }) };
  const step = nextStep(facts);
  assert.equal(step.step, "turn_on");
  assert.match(step.detail, /could not be checked here/);
});

test("a second server asks the one that holds the connection", async (t) => {
  const mac = aMac(t, { profile: "Work" });
  mac.installApp();
  mac.link = { connected: false, profileMatch: false, hostProfile: "Private", hostVersion: "2.26.0" };
  const other = await mac.ask();
  assert.match(other.say, /^Another app on this Mac already uses Safari MCP, in a different Safari profile\./);
  assert.match(other.detail, /set to the Safari profile "Work".* works in "Private"/);

  // It quits while the person is being asked. This server takes the connection over a moment later.
  mac.after(4, () => { mac.link = () => { throw new Error("fetch failed"); }; });
  mac.after(9, () => { mac.link = { connected: true }; });
  let next = await mac.ask();
  while (next.step !== "ready") next = await mac.ask();
  assert.ok(mac.time - T0 < 60 * SECOND);
});

test("someone else's server on the same Mac is not taken for ours", async (t) => {
  const mac = aMac(t);
  mac.installApp();
  mac.link = () => { throw Object.assign(new Error("Port 9224 answered 403"), { status: 403 }); };
  const blocked = await mac.ask();
  assert.equal(blocked.step, "turn_on");
  assert.match(blocked.say, /If someone else is logged in on this Mac too, log them out/);
  assert.match(blocked.detail, /it answered 403/);
});

test("the extension is on, but not in the profile this server is set to", () => {
  const facts = { platform: "darwin", profile: "Work", extension: { app: "/Applications/Safari MCP.app" }, safariRunning: true, code: () => ({ code: "1234-5678" }) };
  const elsewhere = nextStep({ ...facts, signs: { otherProfile: true } });
  assert.match(elsewhere.say, /on in another Safari profile, and I work in "Work"\. Open Safari > Settings > Profiles > Work > Extensions and tick/);
  const silent = nextStep({ ...facts, signs: { unproven: true, otherProfile: true } });
  assert.match(silent.say, /Open any web page in a "Work" window, click the Safari MCP icon in its toolbar, and then "allow all sites" if it offers that\./,
    "a page may be all it needs, or that Safari lets it look at one");
  const turnOn = nextStep(facts);
  assert.match(turnOn.say, /^In Safari open Settings > Profiles > Work > Extensions, tick/);
  assert.equal(turnOn.open, undefined, "the app's button opens the list of another profile");
});

test("connected, but not allowed on websites: one click, and the wait ends with it", async (t) => {
  const mac = aMac(t);
  mac.link = { connected: true, sites: false };
  const first = await mac.ask();
  assert.deepEqual([first.step, first.seconds], ["turn_on", 0]);
  assert.equal(first.say, 'Click the Safari MCP icon in Safari\'s toolbar, then "allow all sites", and agree when Safari asks.');
  assert.match(first.detail, /no tool can do anything\. Safari forgets this permission when the app is replaced\./);
  assert.match((await mac.ask({ open: true })).say, /^Safari is in front: click the Safari MCP icon/);
  assert.deepEqual(mac.opened, [["-a", "Safari"]]);

  mac.after(7, () => { mac.link = { connected: true, sites: true }; });
  const done = await mac.ask();
  assert.deepEqual([done.step, done.seconds], ["ready", 7]);
  // Whoever could not find out does not send the person anywhere.
  mac.link = { connected: true, sites: undefined };
  assert.equal((await mac.ask()).step, "ready");

  const step = nextStep({ connected: true, sites: false, profile: "Work" });
  assert.match(step.say, /^Click the Safari MCP icon in the toolbar of a "Work" window of Safari, then "allow all sites"/);
  assert.match(step.hint, /Safari > Settings > Profiles > Work > Extensions, choose Safari MCP, then Always Allow on Every Website/);
});

test("a report says that Safari keeps the extension from websites, and does not call it missing", async (t) => {
  const mac = aMac(t, { link: { connected: true, sites: false } });
  const { connected, noSites, say } = await mac.setup.glance();
  assert.deepEqual([connected, noSites], [true, true]);
  assert.match(say, /then "allow all sites"/);
  mac.link = { connected: true, sites: true };
  assert.equal((await mac.setup.glance()).noSites, false);
});

test("more than one Safari profile has the extension on", () => {
  const ready = nextStep({ connected: true, signs: { alsoOn: 1 } });
  assert.equal(ready.step, "ready");
  assert.match(ready.detail, /on in more than one Safari profile/);
});

// ── Words ───────────────────────────────────────────────────────────────────

test("a person hears one or two sentences without a word from our workshop", () => {
  const app = { app: "/Applications/Safari MCP.app" };
  const base = { platform: "darwin", safariRunning: true, extension: app, code: () => ({ code: "1234-5678", expiresAt: 1 }) };
  const states = {
    ready: { connected: true }, sites: { connected: true, sites: false }, "not-a-mac": { platform: "linux" }, "in-the-way": { refused: 403, port: 9224 },
    "other-app": { profileMatch: false }, "old-safari": { extension: null, safariVersion: "17.6" },
    "get-app": { extension: null, safariVersion: "27.3" }, "move-app": { extension: { ...app, misplaced: true } },
    "safari-closed": { safariRunning: false }, "old-copy": { signs: { oldCopy: true } }, paired: { paired: true },
    "coming-back": { mayComeBack: true }, "code 1234-5678": { signs: { needsCode: true } }, wake: { workedBefore: true },
    unproven: { profile: "Work", signs: { unproven: true } }, "other-profile": { profile: "Work", signs: { otherProfile: true } },
    "turn-on": {}, locked: { signs: { needsCode: true }, code: () => ({ lockedUntil: T0 }) },
  };
  for (const [id, state] of Object.entries(states)) {
    const step = nextStep({ ...base, ...state });
    assert.equal(step.id, id);
    assert.ok(["get_app", "turn_on", "type_code", "ready"].includes(step.step), `${id}: ${step.step}`);
    for (const say of [step.say, step.open?.say].filter(Boolean)) {
      assert.doesNotMatch(say.replaceAll("Safari MCP", ""), /\bMCP\b|safari_|server|bridge|daemon|\bport\b|token|session|worker|\bpair|AppleScript|terminal/i, `${id}: ${say}`);
      const sentences = say.split(/[.?!](?:\s|$)/).filter(Boolean);
      assert.ok(sentences.length <= 2, `${id} says ${sentences.length} sentences: ${say}`);
    }
  }
});

// ── What it looks at ────────────────────────────────────────────────────────

test("the app is found by macOS's own list, and Downloads is never looked into", async () => {
  const at = (path, options = {}) => installedExtension({
    run: async () => `     ${EXTENSION_ID}(2.10.36)\tUUID\t2026-12-22 06:26:29 +0000\t${path}\n (1 plug-in)\n`,
    exists: () => true, read: () => '{"permissions":["tabs"]}', ...options,
  });
  const inApplications = "/Applications/Safari MCP.app/Contents/PlugIns/Safari MCP Extension.appex";
  assert.deepEqual(await at(inApplications, { exists: (path) => !path.endsWith("bridge-auth-token") }),
    { version: "2.10.36", app: "/Applications/Safari MCP.app", connectsItself: false });
  assert.equal((await at(inApplications)).connectsItself, true, "built on this Mac, with its key inside");
  assert.equal((await at(inApplications, {
    exists: (path) => !path.endsWith("bridge-auth-token"), read: () => '{"permissions":["nativeMessaging"]}',
  })).connectsItself, true);
  assert.equal(await at(inApplications, { exists: () => false }), null, "the app was thrown away and is still on the list");
  assert.equal(await installedExtension({ run: async () => "  (no matches)\n" }), null);
  assert.equal(await installedExtension({ run: async () => { throw new Error("no pluginkit"); } }), undefined);

  const untouched = () => { throw new Error("macOS would ask the person for access to this folder"); };
  for (const place of ["/Users/someone/Downloads", "/Volumes/Safari MCP", "/private/var/folders/a/AppTranslocation/B/d"]) {
    const found = await at(`${place}/Safari MCP.app/Contents/PlugIns/Safari MCP Extension.appex`, { exists: untouched, read: untouched });
    assert.equal(found.misplaced, true, place);
  }
});

test("only looks: no setting, no permission, none of Safari's files", async (t) => {
  const home = temporaryFolder(t);
  const mac = aMac(t, { home, profile: "Work" });
  await mac.ask();
  mac.installApp();
  for (let i = 0; i < 4; i++) await mac.ask();
  assert.deepEqual([...new Set(mac.commands)].sort(), ["pgrep", "pluginkit", "plutil"]);
  const source = readFileSync(new URL("../src/setup.js", import.meta.url), "utf8");
  assert.doesNotMatch(source, /osascript|sqlite3|tccutil|defaults write|lsregister|pluginkit", \["-[are]"/);
});

// ── Signs ───────────────────────────────────────────────────────────────────

test("the signs of an extension that needs a code", () => {
  const ledger = createLedger();
  const signs = (keyless, now = T0 + 5000) => connectionSigns({ ledger, keyless: new Map(keyless), now, activeWorkerId: "active" });
  assert.equal(signs([["stranger", T0]]).needsCode, true, "it asked for the proof and left");
  assert.equal(signs([["stranger", T0 + 4000]]).needsCode, false, "it may still be signing in");
  assert.equal(signs([["stranger", T0]], T0 + 4 * 60 * SECOND).needsCode, false, "that was long ago");
  assert.equal(signs([["active", T0]]).needsCode, false, "the one that is connected renews its proof the same way");
  noteConnect(ledger, "friend", { now: T0 + 50 });
  assert.equal(signs([["friend", T0]]).needsCode, false, "it signed in right after");
});

test("the signs of an old copy, another profile and more than one", () => {
  const signsOf = (fill, now, profile = "Work") => {
    const ledger = createLedger();
    fill(ledger);
    return connectionSigns({ ledger, keyless: new Map(), profile, activeWorkerId: "active", now });
  };
  const old = (ledger) => noteConnect(ledger, "old", { rejected: { verifier: "", protocol: "" }, now: T0 });
  assert.equal(signsOf(old, T0 + 5000).oldCopy, true);
  assert.equal(signsOf((ledger) => { old(ledger); noteConnect(ledger, "new", { now: T0 + 4000 }); }, T0 + 5000).oldCopy, false,
    "Safari was opened anew, and only this server still remembers the old one");
  assert.equal(signsOf((ledger) => { noteConnect(ledger, "new", { now: T0 - 4000 }); old(ledger); }, T0 + 5000).oldCopy, true);

  const wrong = (ledger) => { noteConnect(ledger, "a", { now: T0 }); noteVerdict(ledger, "a", "wrong:Private", T0); };
  assert.deepEqual([signsOf(wrong, T0 + 1000).otherProfile, signsOf(wrong, T0 + 1000).unproven], [true, false]);
  // It says nothing after it connected: it may know that it belongs elsewhere, or have no page to
  // prove itself on. "It is on in another profile" would be a guess.
  const silent = (ledger) => { noteConnect(ledger, "b", { now: T0 }); noteConnect(ledger, "b", { now: T0 + 300 }); };
  assert.deepEqual([signsOf(silent, T0 + 1000).otherProfile, signsOf(silent, T0 + 1000).unproven], [false, true]);
  assert.deepEqual([signsOf(wrong, T0 + 1000, "").otherProfile, signsOf(silent, T0 + 1000, "").unproven], [false, false],
    "without a profile every one of them is welcome");
  const proven = (ledger) => { silent(ledger); noteVerified(ledger, "b", T0 + 400); };
  assert.equal(signsOf(proven, T0 + 1000).unproven, false);

  const three = (ledger) => { for (const id of ["active", "x", "y"]) noteConnect(ledger, id, { now: T0 }); };
  assert.equal(signsOf(three, T0 + 1000, "").alsoOn, 2);
  assert.equal(signsOf(three, T0 + 20_000, "").alsoOn, 0);
});

test("a stream of made-up ids does not pile up", (t) => {
  const { setup } = aMac(t);
  for (let i = 0; i < 100; i++) setup.noteKeyless(`id-${i}`);
  setup.noteKeyless("");
  assert.deepEqual([...setup.keyless.keys()], Array.from({ length: 8 }, (_, i) => `id-${92 + i}`));
});

test("two versions on one Mac: which is which, and what to do", async (t) => {
  assert.equal(hostVersionNote("2.26.0", "2.26.0"), "");
  assert.match(hostVersionNote("2.9.0", "2.26.0"), /^An older copy of Safari MCP \(2\.9\.0\) holds the connection to Safari, and this one is 2\.26\.0\..* quit and reopen the app that runs the older copy\.$/);
  assert.match(hostVersionNote("2.100.0", "2.26.0"), /^A newer copy of Safari MCP \(2\.100\.0\).* quit and reopen this app\.$/);
  assert.match(hostVersionNote("", "2.26.0"), /^An older copy of Safari MCP holds/, "it is from before versions were exchanged");
  const mac = aMac(t, { link: { connected: true, hostVersion: "2.25.0" } });
  assert.match((await mac.ask()).detail, /An older copy of Safari MCP \(2\.25\.0\)/);
});

// ── npx safari-mcp setup ────────────────────────────────────────────────────

/** Another Safari MCP on this Mac, which holds the connection. Its state may change while it is asked. */
async function aHost(t, { home, state, token = "cd".repeat(32), asked = [] }) {
  writeFileSync(join(home, ".safari-mcp-proxy-token"), token);
  writeFileSync(join(home, ".safari-mcp-bridge-token"), KEY);
  const server = createServer((req, res) => {
    const mine = req.headers["x-local-token"] === token;
    asked.push(req.url);
    const wanted = new URL(req.url, "http://localhost").searchParams.get("profile");
    res.writeHead(mine ? 200 : 403, { "Content-Type": "application/json" });
    res.end(JSON.stringify(mine ? { ...state, profileMatch: wanted === (state.ownProfile ?? state.profile ?? "") } : { error: "Forbidden" }));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());
  return String(/** @type {import("node:net").AddressInfo} */ (server.address()).port);
}

function commandLine(mac, { port = "1", profile = "" } = {}) {
  const printed = [];
  const run = (argv = [], extra = {}) => setupCommand(argv, {
    print: (line) => printed.push(line), interactive: false, home: mac.home,
    env: { SAFARI_MCP_BRIDGE_PORT: port, ...(profile && { SAFARI_PROFILE: profile }) },
    run: mac.deps.run, now: () => mac.time, platform: "darwin", ...extra,
  });
  return { printed, run };
}

/** The same Mac as above, for a command that makes its own `createSetup`. */
function aMacWithATerminal(t, options = {}) {
  const mac = aMac(t, options);
  mac.deps = {
    run: async (file, args) => {
      if (file === "pluginkit") return mac.installed ? `     ${EXTENSION_ID}(2.10.38)\tU\tD\t${mac.installed}\n` : "  (no matches)\n";
      if (file === "pgrep") return "501\n";
      if (file === "plutil") return "27.3\n";
      mac.opened.push(args);
      return "";
    },
  };
  return mac;
}

test("askHost reads the host's answer, and tells a stranger from silence", async (t) => {
  const home = temporaryFolder(t);
  const asked = [];
  const port = await aHost(t, { home, asked, state: { extensionConnected: true, profile: "Work", version: "2.26.0", sites: false, signs: { alsoOn: 0 } } });
  assert.deepEqual(await askHost({ port, token: "cd".repeat(32), profile: "Work" }),
    { connected: true, profileMatch: true, hostProfile: "Work", hostVersion: "2.26.0", sites: false, signs: { alsoOn: 0 } });
  assert.deepEqual(asked, ["/proxy-check?profile=Work&sites"], "a host looks into that only when it is asked to");
  await assert.rejects(askHost({ port, token: "wrong" }), { status: 403, port });
  await assert.rejects(askHost({ port: 1, token: "" }), (error) => /** @type {any} */ (error).status === undefined);

  // A host from before this change sends two fields.
  const older = await aHost(t, { home: temporaryFolder(t), state: { extensionConnected: false } });
  assert.deepEqual(await askHost({ port: older, token: "cd".repeat(32) }),
    { connected: false, profileMatch: true, hostProfile: undefined, hostVersion: "", sites: undefined, signs: undefined });
});

test("the command says the same step, once, to a program that reads it", async (t) => {
  const mac = aMacWithATerminal(t);
  const port = await aHost(t, { home: mac.home, state: { extensionConnected: false, profile: "" } });
  const { printed, run } = commandLine(mac, { port });

  await run();
  assert.equal(printed[0], "To work in your Safari I need a small Mac app, installed once. Shall I open the download?");
  assert.equal(printed[1], "To open the download: npx safari-mcp setup --open");
  assert.deepEqual(mac.opened, []);

  printed.length = 0;
  await run(["--open"]);
  assert.match(printed[0], /^The download is starting/);
  assert.deepEqual(mac.opened, [["-a", "Safari", DOWNLOAD_URL]]);

  // The next command knows nothing of this one, so the code is there from the start.
  printed.length = 0;
  mac.installApp();
  await run();
  assert.match(printed[0], /^Open the Safari MCP app and click its button\./);
  assert.equal(mac.type(codeIn(printed.at(-1))), "ok");
});

test("the command asks about the profile of the Safari MCP that runs", async (t) => {
  const mac = aMacWithATerminal(t);
  mac.installApp();
  const port = await aHost(t, { home: mac.home, state: { extensionConnected: false, profile: "Work" } });
  const { printed, run } = commandLine(mac, { port });
  await run();
  assert.match(printed[0], /^In Safari open Settings > Profiles > Work > Extensions/);

  const older = aMacWithATerminal(t);
  const olderPort = await aHost(t, { home: older.home, state: { extensionConnected: true, ownProfile: "Work" } });
  const asking = commandLine(older, { port: olderPort });
  await asking.run();
  assert.match(asking.printed[0], /SAFARI_PROFILE="Work" npx safari-mcp setup/, "an older one does not say its name");
  asking.printed.length = 0;
  await commandLine(older, { port: olderPort, profile: "Work" }).run([], { print: (line) => asking.printed.push(line) });
  assert.deepEqual(asking.printed, ["Connected. Now ask your agent to do something in Safari."]);
});

test("something else holds the port: the step names it, and the ports where the extension looks as well", async (t) => {
  const background = readFileSync(new URL("../extension/background.js", import.meta.url), "utf8");
  const ports = JSON.parse(background.match(/const BRIDGE_PORTS = (\[.*\]);/)[1]);
  const taken = ports[1];
  const step = nextStep({ platform: "darwin", refused: 403, port: taken });
  assert.match(step.detail, new RegExp(`^Port ${taken} is taken by something`));
  const named = step.detail.match(/SAFARI_MCP_BRIDGE_PORT to (.*?) in the settings/)[1];
  assert.deepEqual(named.match(/\d+/g).map(Number), ports.filter((port) => port !== taken));

  // In a terminal: another account's Safari MCP answers, and it does not know this one's key.
  const mac = aMacWithATerminal(t);
  const port = await aHost(t, { home: temporaryFolder(t), state: { extensionConnected: true } });
  const { printed, run } = commandLine(mac, { port });
  await run();
  assert.match(printed[0], /^Another program on this Mac is in the way/);
  assert.match(printed[1], /^Safari MCP can also work beside it: set SAFARI_MCP_BRIDGE_PORT to 9224, 9228, 9232 or 9236/);
  assert.equal(printed.length, 2);
});

test("without a running Safari MCP the command still says how to get the app, then what to open", async (t) => {
  const mac = aMacWithATerminal(t);
  const { printed, run } = commandLine(mac);
  await run();
  assert.match(printed[0], /Shall I open the download\?/);
  printed.length = 0;
  mac.installApp();
  await run();
  assert.match(printed[0], /^No app is using Safari MCP right now\. Open the one that should, for example Claude/);
  assert.match(printed[0], /docs\/setup\.md/);
});

test("a person at the keyboard is led through all of it, and Return opens things", async (t) => {
  const mac = aMacWithATerminal(t);
  const state = { extensionConnected: false, profile: "" };
  const port = await aHost(t, { home: mac.home, state });
  const { printed, run } = commandLine(mac, { port });
  const stdin = new PassThrough();

  // The person: each thing on the screen is answered by what a person would do then.
  let answered = 0;
  const person = setInterval(() => {
    for (; answered < printed.length; answered++) {
      const line = printed[answered];
      if (/^Press Return to open the download/.test(line)) stdin.write("\n");
      if (/^The download is starting/.test(line)) mac.installApp();
      const code = /type \d{4}-\d{4} and press Return/.test(line) && codeIn(line);
      if (code) {
        assert.equal(mac.type(code), "ok");
        state.extensionConnected = true;
      }
    }
  }, 5);
  t.after(() => clearInterval(person));

  await run([], { interactive: true, stdin, sleep: (ms) => new Promise((resolve) => { mac.time += ms; setTimeout(resolve, 20); }) });
  assert.deepEqual(mac.opened, [["-a", "Safari", DOWNLOAD_URL]]);
  const said = printed.filter((line) => !/^(Press Return|If )/.test(line)).map((line) => line.slice(0, 24));
  assert.deepEqual(said, [
    "Looking for Safari MCP o", "To work in your Safari I", "The download is starting", "Open the Safari MCP app ",
    "Click the Safari MCP ico", "Connected. Now ask your ",
  ]);
  assert.equal(stdin.listenerCount("data"), 0, "the command lets go of the keyboard");
});
