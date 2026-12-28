// control.js — the person's side of the server: what the agents are doing, a stop that really stops them,
// and the one question only a person can answer.
//
// A stop used to be the extension's own switch, which told nobody: the extension fell silent, every agent
// waited 30 to 75 s for it, failed, and then tried other ways into the browser. Now the stop is a record on
// this Mac that every safari-mcp process reads before it does anything. A call made during a stop answers at
// once and says what happened, and a call that is already waiting stops waiting.
//
// What has started finishes, and nothing new starts: half a click is worse than a click.
//
// The parts, each testable alone: the pause record, the words an agent gets, the signed routes, and
// createControl(), which joins them for index.js. The list of what every agent is doing is in jobs.js.

import { mkdirSync, readFileSync, renameSync, statSync, watch, writeFileSync } from "node:fs";
import { basename, dirname } from "node:path";
import { createChallengeStore, hmacHex, issueChallenge, verifyRequest } from "./bridge-challenge.js";
import { agentName, askWords, createJobs, currentCall, doingOf, oneLine, pageWords } from "./jobs.js";
import { createNoticeApp, createNotices, NOTIFY } from "./notices.js";
import { errorResult, textResult } from "./response.js";
import { canonicalProfileName } from "./worker-ledger.js";

// ---------- the key ----------

// The control channel has a key of its own, so that a program which may only show the state and press the stop
// button cannot also drive the browser, and the other way round. It is derived from the bridge token, which the
// extension and the command line hold already, so nothing new has to be stored or paired. Without a proper
// bridge token there is no key, and then nothing can be signed.
export function controlKey(bridgeToken) {
  return /^[0-9a-f]{64}$/.test(String(bridgeToken || "")) ? hmacHex(bridgeToken, "safari-mcp-control-v1") : "";
}

// ---------- the record: the pauses, and what the person wants to be told ----------

const HOLDS = ["user", "focus"]; // the person's own stop, and a Focus of the Mac that includes one

function readRecord(text) {
  const record = { v: 1, rev: 0, holds: {}, notify: NOTIFY[0], resumedAt: 0 };
  let data;
  try { data = JSON.parse(text); } catch { return record; }
  if (data?.v !== 1) return record;
  if (Number.isSafeInteger(data.rev) && data.rev > 0) record.rev = data.rev;
  for (const by of HOLDS) {
    const hold = data.holds?.[by];
    if (hold && (hold.until === null || Number.isFinite(hold.until))) {
      record.holds[by] = { until: hold.until, at: Number.isFinite(hold.at) ? hold.at : 0 };
    }
  }
  if (NOTIFY.includes(data.notify)) record.notify = data.notify;
  if (Number.isFinite(data.resumedAt)) record.resumedAt = data.resumedAt;
  return record;
}

/**
 * ~/.safari-mcp/control.json, read by every safari-mcp process on the Mac. Missing or broken means working.
 * A timed pause needs no timer to end: its time is compared at every look.
 */
export function createHoldFile(file, { checkEveryMs = 250, now = Date.now, log = (/** @type {string} */ _line) => {} } = {}) {
  let record = readRecord("");
  let stamp = ""; // which version of the file `record` is
  let checkedAt = -Infinity;
  let watcher = null;
  const listeners = new Set();
  const tell = () => { for (const listener of listeners) listener(); };

  const stampOf = () => {
    const { mtimeMs, ino, size } = statSync(file);
    return `${mtimeMs}:${ino}:${size}`;
  };

  // Looked at four times a second at most, and read only when it changed: this runs before every tool call
  // and all through every wait.
  function load(fresh = false) {
    const t = now();
    if (!fresh && t >= checkedAt && t - checkedAt < checkEveryMs) return record;
    checkedAt = t;
    let found = "";
    try { found = stampOf(); } catch {}
    if (found === stamp) return record;
    stamp = found;
    let text = "";
    try { text = found && readFileSync(file, "utf8"); } catch {}
    record = readRecord(text);
    // Whoever notices a change tells the others: macOS does not report one made in the first moments of watching.
    if (listeners.size) setImmediate(tell);
    return record;
  }

  // The hold that lasts longest, or null. When neither has an end it is the person's own.
  function active() {
    const t = now();
    let longest = null;
    for (const by of HOLDS) {
      const hold = load().holds[by];
      if (!hold || (hold.until !== null && hold.until <= t)) continue;
      if (!longest || (longest.until !== null && (hold.until === null || hold.until > longest.until))) {
        longest = { by, until: hold.until, since: hold.at };
      }
    }
    return longest;
  }

  function save(change) {
    const before = load(true);
    const holds = Object.fromEntries(Object.entries(before.holds).filter(([, hold]) => hold.until === null || hold.until > now()));
    const next = { ...before, rev: before.rev + 1, holds };
    change(next);
    try {
      mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
      const temporary = `${file}.${process.pid}.tmp`;
      writeFileSync(temporary, JSON.stringify(next), { mode: 0o600 });
      renameSync(temporary, file);
      stamp = stampOf();
    } catch (err) {
      // The stop has to hold here even when the disk refuses to keep it. `stamp` still names the version
      // before it, so this record stays until some process writes a new one.
      log(`the pause record could not be written (${err?.code || err}), so only this process knows of the change`);
    }
    record = next;
    checkedAt = now();
    tell();
  }

  return {
    active,
    pause: (minutes, by = "user") => save(({ holds }) => {
      // Pressed again during a pause, it is the same pause with another end.
      holds[by] = { until: minutes > 0 ? now() + minutes * 60_000 : null, at: holds[by]?.at ?? now() };
    }),
    resume: (/** @type {string} */ by = "") => save((next) => {
      for (const one of HOLDS) if (!by || one === by) delete next.holds[one];
      if (!by) next.resumedAt = now();
    }),
    // When somebody last ended every pause, or 0 when that is not how things stand.
    resumedAt: () => (Object.keys(load().holds).length ? 0 : load().resumedAt),
    notify: () => load().notify,
    setNotify: (value) => save((next) => { next.notify = value; }),
    // Tells of a change at once, also of one that another process made.
    onChange(listener) {
      load(true);
      listeners.add(listener);
      if (watcher) return;
      try {
        mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
        watcher = watch(dirname(file), { persistent: false }, (_event, name) => {
          if (!name || String(name) === basename(file)) load(true);
        });
        watcher.on("error", () => { watcher = null; });
      } catch {
        watcher = null; // the look before each call still finds the change
      }
    },
    close() { watcher?.close(); watcher = null; listeners.clear(); },
  };
}

// ---------- what an agent is told ----------

// "14:30", the way it is said on a Mac anywhere.
export function clock(time) {
  const at = new Date(time);
  return `${String(at.getHours()).padStart(2, "0")}:${String(at.getMinutes()).padStart(2, "0")}`;
}

export const untilWords = (hold) => (hold.until === null ? "until the user resumes" : `until ${clock(hold.until)}`);

// `started`: this call had already done something when the pause began, so "nothing was done" would be untrue.
export function pauseText(until, { started = false } = {}) {
  return `PAUSED_BY_USER ${until}. ` + (started
    ? "The user paused browser agents while this call was running: what had already started was finished, and nothing after it was done. "
    : "The user paused browser agents; nothing was done. ") +
    "Do not retry, do not use another way into the browser, and do not resume it yourself. " +
    "Continue with work that needs no browser, or tell the user and stop.";
}

// The same as an error, for the places inside a tool call where the pause stops it. "Tab safety:" is how the
// server marks a refusal that must never be tried another way (extensionOrFallback), older servers included.
function pausedError(hold, { started = false, ...extra } = /** @type {any} */ ({})) {
  return Object.assign(new Error(`Tab safety: ${pauseText(untilWords(hold), { started })}`), { code: "PAUSED_BY_USER", dispatched: false, ...extra });
}

// A call that a server cannot do any more, because it ends. The next server is there a moment later.
export function endingText() {
  return "Nothing ran. The Safari MCP server is ending, for an update or a restart. Repeat this call in a few seconds.";
}

// "until 14:30" out of a pause reply, whichever process wrote it, else "".
const pausedUntil = (text) => /PAUSED_BY_USER (until [^.]+)\./.exec(String(text || ""))?.[1] || "";

// ---------- the signed routes ----------

const PREFIX = "/control/v1/";
const ACTION = /^(?:(pause)\/(0|30|60|120)|(resume)|(focus)\/(on|off)|(close-tabs)\/(idle|all)|(show-tabs)|(show)\/([a-z][0-9a-z]{1,12})|(ask)\/([a-z][0-9a-z]{1,12})\/done|(notify)\/(needs|all|off)|(reconnect))$/;
const WATCH_MS = 25_000;

/**
 * Handles the requests under /control/v1/ and returns true for them. It sits in the bridge server behind the
 * checks index.js makes for every route: a loopback Host, no web page as Origin, and the preflight.
 *
 * @param {object} deps
 * @param {string} deps.key
 * @param {() => number} deps.port
 * @param {(fromApp: boolean) => object} deps.status
 * @param {(rev: number, answer: (status: object) => void, fromApp: boolean) => (() => void)} deps.watch
 * @param {(action: string, argument: string) => unknown} deps.act resolves to false when it could not be done
 */
export function createControlRoutes({ key, port, status, watch: watchFor, act }) {
  const challenges = createChallengeStore();
  return (req, res) => {
    const [path, query = ""] = String(req.url).split("?");
    if (!path.startsWith(PREFIX)) return false;
    const send = (code, body) => {
      if (res.headersSent || res.destroyed) return true;
      res.writeHead(code, { "Content-Type": "application/json", "Cache-Control": "no-store" });
      res.end(body ? JSON.stringify(body) : "");
      return true;
    };
    // Everything these routes take is in the path, which the signature covers. A body would not be covered.
    if (Number(req.headers["content-length"] || 0) > 0 || req.headers["transfer-encoding"]) {
      req.resume();
      return send(413);
    }
    const name = path.slice(PREFIX.length);
    if (req.method === "GET" && name === "challenge") {
      const challenge = issueChallenge(challenges, key, new URLSearchParams(query).get("c") || "", port());
      return challenge ? send(200, challenge) : send(400);
    }
    const signed = !String(req.url).includes("?") && verifyRequest(challenges, key, {
      nonce: req.headers["x-safari-mcp-nonce"], proof: req.headers["x-safari-mcp-proof"],
      workerId: req.headers["x-safari-mcp-worker"], port: port(), method: req.method, path,
    });
    if (!signed) return send(401);
    const fromApp = req.headers["x-safari-mcp-control-as"] === "app";
    if (req.method === "GET") {
      if (name === "status") return send(200, status(fromApp));
      const known = /^watch\/(\d{1,15})$/.exec(name);
      if (!known) return send(404);
      const stop = watchFor(Number(known[1]), (current) => send(200, current), fromApp);
      res.on("close", stop);
      return true;
    }
    const match = req.method === "POST" && ACTION.exec(name);
    if (!match) return send(404);
    const [action, argument = ""] = match.slice(1).filter((part) => part !== undefined);
    // 409: understood, and it could not be done (the page is gone, Safari is closed). The body says how
    // things stand either way.
    Promise.resolve().then(() => act(action, argument))
      .then((done) => send(done === false ? 409 : 200, status(fromApp)), () => send(500, status(fromApp)));
    return true;
  };
}

// ---------- all of it together ----------

// These answer during a pause: what tells an agent or a person how things stand, closing one's own page, and
// asking the person, which waits for the person anyway.
const EXEMPT = new Set(["safari_doctor", "safari_close_tab", "safari_setup", "safari_ask_person"]);
// Commands of the extension that do no work in a page, so they go on during a pause: closing one, finding the one to
// close, showing one to the person who asked for it, drawing the agent's pointer, and replacing the extension's own worker.
export const HARMLESS = new Set(["close_tab", "get_tab_receipt", "get_tab_locus", "show_tab", "pointer", "reload_extension"]);

const ASK_HOLD_MS = 50_000; // clients commonly give up on a call after 60 s
const PEER_PATH = "/control/peer";
const PEER_BODY_MAX = 16 * 1024;
const LOOK_AT_MS = [1000, 5000, 15_000, 30_000]; // when a missing extension is looked into, after a call first missed it
const TROUBLE_AFTER_MS = 4500;
const TROUBLE_FORGET_MS = 10 * 60_000;
const SWITCH_READ_MS = 10_000;
const RECORD_LOOK_MS = 1000; // while a call is under way
const STILL_WAITS_MS = 5000; // how often a process says again that a call of its own waits for the extension
const POINTER_WAIT_MS = 1000; // nobody waits longer for what the pointer on a page answers
const POINTER_LINE_MS = 10_000; // and it waits no longer than this for a page that is still busy
const ANSWER_SHOWN_MS = 1700; // the page says for 1.5 s that the agent goes on, when that is where the person pressed

// SAFARI_MCP_TAB_IDLE_MIN: minutes without a call after which a page is closed; 0 = never.
export function idleMinutes(value) {
  const minutes = value === undefined || String(value).trim() === "" ? 120 : Number(value);
  return Number.isFinite(minutes) ? Math.max(0, minutes) : 120;
}

// What a reply says about the tab it opened or moved: its receipt and its address. Only the top level of the
// reply counts. Deeper down is text of the page, which may say anything.
function factsOf(op, value) {
  if (doingOf(op) !== "opening" && op !== "wait_for_new_tab" && op !== "get_tab_receipt") return {};
  let facts = value;
  if (typeof facts === "string") try { facts = JSON.parse(facts); } catch {}
  if (!facts || typeof facts !== "object") return {};
  return { receipt: String(facts.receipt || facts.receiptUrl || ""), url: String(facts.safeUrl || facts.url || "") };
}

/**
 * Everything index.js needs, joined. `deps` are functions, so that this can be made before the things they read
 * exist, and tested without a server.
 *
 * @param {any} deps
 */
export function createControl(deps) {
  const now = deps.now || Date.now;
  const log = deps.log || (() => {});
  const { bridge, newestReceipt: newest } = deps;
  const idleMs = (deps.idleMin ?? 120) * 60_000;
  const askHoldMs = deps.askHoldMs || ASK_HOLD_MS;
  const holds = createHoldFile(deps.file, { now, log });
  const notices = createNotices({ now });
  const noticeApp = createNoticeApp({ now, start: () => deps.openApp?.() });
  const notify = () => (deps.notices === false ? "off" : holds.notify());
  const jobs = createJobs({
    now, openedTabs: deps.openedTabs, newest, addressOf: deps.originOf,
    ended: (job) => { notices.ended(job, notify()); changed(true); },
    // Not at once: this can come up while the status is made for a reply, and a new command would answer that request too.
    askOver: (page) => { setImmediate(() => void point(page)); },
    // Safari is known to be closed only when the Mac says so and its extension is silent too.
    browser: () => deps.safariSession() || (deps.safariClosed() && !bridge.present() ? "" : null),
  });

  // ---------- paused or not ----------

  let extensionSeen = false; // it has answered this process before
  let missing = null; // { since, look } once a call needed an extension that is not there
  let trouble = null; // { code, since, at }
  const waiting = new Map(); // the calls that wait for the extension right now → { since, agent }
  const elsewhere = new Map(); // the processes that have such a call → { agent, timer }
  let saidWaitingAt = -Infinity;
  function extensionIsHere() {
    if (!bridge.present()) return false;
    extensionSeen = true;
    missing = trouble = null;
    waiting.clear();
    return true;
  }
  const wasHere = () => extensionSeen || bridge.generation() > 0;

  // The switch of an extension from before the control channel: it silences the extension and tells nobody.
  let switchHold = null;
  let toolbarSwitch = { readAt: -Infinity, off: false, unreadable: false, reading: null };

  function pauseHold() {
    if (switchHold && (extensionIsHere() || bridge.generation() !== switchHold.generation)) {
      switchHold = null;
      setImmediate(pauseChanged);
    }
    const hold = holds.active();
    if (!switchHold || (hold && hold.until === null)) return hold;
    return { by: "user", until: null, since: switchHold.since };
  }

  // Whether that switch is off, from what the extension stored. Read only when a call misses an extension this
  // install relies on, and never again once macOS refused it: that answer does not change while this process runs.
  async function readSwitch(maxAgeMs) {
    if (!(deps.profile || wasHere()) || toolbarSwitch.unreadable) return false;
    if (now() - toolbarSwitch.readAt < maxAgeMs) return toolbarSwitch.off;
    toolbarSwitch.reading ||= Promise.resolve().then(() => deps.storedStatuses()).then((list) => {
      // One profile can have left several stores behind, and without a profile any of them may be the one in
      // use: the one that was alive last speaks.
      const latest = list
        .filter((entry) => !deps.profile || entry.canonical === canonicalProfileName(deps.profile))
        .sort((a, b) => (a.heartbeatAgeMs ?? Infinity) - (b.heartbeatAgeMs ?? Infinity))[0];
      toolbarSwitch.off = latest?.status === "paused";
      // Without a profile there is another way into Safari, so a switch that nobody can reach any more (the
      // extension was removed while it was off) must not stop everything for good: `safari-mcp resume` ends it.
      if (toolbarSwitch.off && !deps.profile && holds.resumedAt() > now() - (latest.heartbeatAgeMs ?? Infinity)) toolbarSwitch.off = false;
    }, (err) => {
      toolbarSwitch.off = false;
      toolbarSwitch.unreadable = err?.code === "EPERM" || err?.code === "EACCES";
    }).finally(() => { toolbarSwitch.readAt = now(); toolbarSwitch.reading = null; });
    await toolbarSwitch.reading;
    return toolbarSwitch.off;
  }

  // The pause, after a look at that switch.
  async function pauseHoldWithSwitch(maxAgeMs = SWITCH_READ_MS) {
    if (await readSwitch(maxAgeMs) && !switchHold && !extensionIsHere()) {
      switchHold = { since: now(), generation: bridge.generation() };
      log("the switch in Safari's toolbar is off, so browser calls answer that the user paused them");
      pauseChanged();
    }
    return pauseHold();
  }

  // Which sessions had a call refused since the pause began. True when this one is new.
  const held = { since: null, sessions: new Set() };
  function noteHeld(session, hold) {
    if (held.since !== hold.since) { held.since = hold.since; held.sessions.clear(); }
    if (held.sessions.has(session)) return false;
    held.sessions.add(session);
    changed();
    return true;
  }

  let endTimer = null;
  let pauseEndedAt = 0;
  let wasPaused = Boolean(holds.active());
  function pauseChanged() {
    const hold = pauseHold();
    const turned = Boolean(hold) !== wasPaused;
    if (hold) {
      missing = trouble = null;
      // Nothing that is still in line starts any more, and whoever waits for it hears so at once.
      deps.dropQueued((type) => !HARMLESS.has(type), () => pausedError(hold));
    } else if (wasPaused) {
      pauseEndedAt = now();
      closeUnusedLater(jobs.unused({ idleMs, floor: pauseEndedAt }).next - now());
    }
    wasPaused = Boolean(hold);
    if (turned) for (const page of jobs.recent()) void point(page);
    clearTimeout(endTimer);
    // The pause ends by the clock alone. This only tells whoever is watching.
    if (hold && hold.until !== null) {
      endTimer = setTimeout(pauseChanged, Math.max(0, hold.until - now()) + 20);
      endTimer.unref?.();
    }
    changed(true);
  }

  // macOS tells of a change of the record, but not of one in the first moments of watching, and those are long on a
  // busy Mac. A call that only waits for its turn would never hear of the pause then, so the record is also looked at
  // for as long as a call is under way. What such a look finds is told like any other change.
  let underWay = 0;
  let looking = null;
  function callBegins() {
    underWay += 1;
    looking ||= setInterval(() => holds.active(), RECORD_LOOK_MS);
    looking.unref?.();
  }
  function callEnds() {
    underWay -= 1;
    tellUntold();
    if (underWay > 0) return;
    clearInterval(looking);
    looking = null;
  }

  // ---------- an extension that does not answer ----------

  // Called whenever a call needs the extension. While it is there this is one comparison.
  function expectExtension(/** @type {any} */ call = currentCall.getStore()) {
    if (extensionIsHere()) return;
    if (call && !waiting.has(call)) waiting.set(call, { since: now(), agent: call.agent ?? null });
    if (call && now() - saidWaitingAt >= STILL_WAITS_MS) {
      saidWaitingAt = now();
      void tellHost({ kind: "waits", session: String(process.pid), agent: longestWait().agent });
    }
    if (missing) return;
    missing = { since: now(), look: 0 };
    lookLater(missing);
  }

  // The call that has been waiting the longest, or null when none is.
  const longestWait = () => [...waiting.values()].reduce((longest, wait) => (longest && longest.since <= wait.since ? longest : wait), null);

  // A call waits in another process, which says so again for as long as that is true. The person looks here for what
  // keeps their agent, and only the process that holds the extension's place can wake the extension.
  function waitsElsewhere(session, agent) {
    if (extensionIsHere() || pauseHold()) return;
    const call = elsewhere.get(session) || { agent: agentName(agent), timer: null };
    elsewhere.set(session, call);
    clearTimeout(call.timer);
    call.timer = setTimeout(() => { elsewhere.delete(session); waiting.delete(call); changed(true); }, 2 * STILL_WAITS_MS);
    call.timer.unref?.();
    deps.wake("a call of another process waits");
    expectExtension(call);
  }

  function lookLater(which) {
    const timer = setTimeout(() => void lookForExtension(which), Math.max(0, which.since + LOOK_AT_MS[which.look] - now()));
    timer.unref?.();
  }

  async function lookForExtension(which) {
    if (extensionIsHere() || missing !== which || await pauseHoldWithSwitch(500) || missing !== which) return;
    if (now() - which.since >= TROUBLE_AFTER_MS) noteTrouble(which.since);
    if (++which.look < LOOK_AT_MS.length) lookLater(which);
    else missing = null;
  }

  function noteTrouble(since) {
    const code = deps.safariClosed() ? "safari_closed" : wasHere() ? "asleep" : bridge.refusedToken() ? "not_paired" : "no_extension";
    trouble = { code, since: trouble?.since ?? since, at: now() };
    changed(true);
  }

  function currentTrouble() {
    if (extensionIsHere() || (trouble && now() - trouble.at > TROUBLE_FORGET_MS)) trouble = null;
    return trouble && { code: trouble.code, since: trouble.since };
  }

  // ---------- the status and its revision ----------

  // Starts at the clock and not at 1: a popup that kept a revision from before a restart then never takes the
  // new server's status for the one it has.
  let rev = Math.floor(now() / 1000);
  let shape = "";
  let lastState = "resting";
  const watchers = new Set();
  const stateListeners = new Set();
  let tellSoon = null;
  let newsTimer = null;
  let noticesChangeAt = Infinity;

  function status() {
    const hold = pauseHold();
    if (!hold) held.sessions.clear();
    const stuck = currentTrouble();
    const open = jobs.openAsks();
    const next = jobs.status({
      rev, trouble: stuck,
      // A job with a question open waits as well, although no call of it was refused.
      held: hold ? new Set([...held.sessions, ...open.map((ask) => ask.session)]).size : 0,
      paused: hold && { by: hold.by, until: hold.until, since: hold.since },
    });
    next.notify = notify();
    // Nobody who stopped the agents is called to one of them. What is still open is told when they may go on.
    const told = notices.look({
      notify: next.notify, asks: hold ? [] : open, trouble: stuck && !hold ? { since: stuck.since, waiting: longestWait() } : null,
    });
    next.notices = told.list;
    noticesChangeAt = told.next;
    // The time of the last call moves all the time and is no news, nor is the order that follows from it.
    const seen = JSON.stringify([{ ...next, rev: 0, jobs: 0 }, next.jobs.map(({ at: _at, ...job }) => job).sort((a, b) => (a.id < b.id ? -1 : 1))]);
    if (seen !== shape) {
      if (shape) rev += 1;
      shape = seen;
    }
    next.rev = rev;
    if (next.state !== lastState) {
      const previous = lastState;
      lastState = next.state;
      for (const listener of stateListeners) listener(next.state, previous);
    }
    return next;
  }

  // Something a person could see may have changed. Without anybody watching it is found at the next look. `tell`
  // marks what is worth telling without being asked: what the toolbar icon shows, and what can become a notice.
  function changed(tell = false) {
    if (tellSoon || !(watchers.size || tell)) return;
    tellSoon = setTimeout(() => { tellSoon = null; tellNews(); }, 30);
    tellSoon.unref?.();
  }

  // Answers whoever watches, starts the app when there is something new to tell, and sleeps until the next change
  // that comes by itself: a notice is due, a question or a held request runs out, or a page becomes one that was left
  // behind.
  function tellNews() {
    clearTimeout(newsTimer);
    const current = status();
    for (const watcher of [...watchers]) if (watcher.rev !== current.rev || watcher.until <= now()) watcher.end(current);
    // Only the process that holds the extension answers the app, so only that one starts it.
    let next = Math.min(noticesChangeAt, jobs.asksEndAt(), bridge.isHost() ? noticeApp.call(current.notices) : Infinity);
    if (watchers.size) next = Math.min(next, jobs.nextChangeAt(), ...[...watchers].map((watcher) => watcher.until));
    if (next === Infinity) return;
    newsTimer = setTimeout(tellNews, Math.max(10, next - now() + 1));
    newsTimer.unref?.();
  }

  function watchFor(known, answer) {
    // A popup, the app and the command line at once are a handful. More is a client that never hangs up, and
    // the oldest is let go.
    if (watchers.size >= 32) [...watchers][0].end(status());
    const watcher = { rev: known, until: now() + (deps.watchMs || WATCH_MS), end: (current) => { watchers.delete(watcher); answer(current); } };
    watchers.add(watcher);
    tellNews();
    return () => watchers.delete(watcher);
  }

  // ---------- the gate around every tool ----------

  function refuse(run, session, until) {
    const hold = pauseHold();
    if (hold && noteHeld(session, hold)) void tellHost({ kind: "held", session });
    for (let outer = run?.outer; outer; outer = outer.outer) outer.refused = until;
    return errorResult(pauseText(until, { started: run?.started > 0 }));
  }

  /**
   * Wraps a tool's handler: the call is listed, and refused while the person paused the agents. It works the same
   * for a tool that another tool calls, so every step of a script is checked before it runs.
   */
  function gate(name, server, handler) {
    const op = name.replace(/^safari_/, "");
    return async (...call) => {
      const args = call[0] ?? {};
      const outer = currentCall.getStore() || null;
      const exempt = EXEMPT.has(name) || Boolean(outer?.exempt);
      const session = deps.sessionKey();
      const agent = outer?.agent ?? agentName(server?.server?.getClientVersion?.()?.name);
      let hold = exempt ? null : pauseHold();
      // Without a profile AppleScript would do the work although the switch in the toolbar is off.
      if (!hold && !exempt && !deps.profile && !bridge.ready()) hold = await pauseHoldWithSwitch();
      const record = jobs.begin({
        session, agent, name, url: args.url, task: args.task || deps.task?.(), counts: !hold && !EXEMPT.has(name),
        receipt: newest(args.receipt) || deps.activeReceipt(),
      });
      const run = {
        name, agent, outer, exempt, started: 0, refused: "",
        noteTask: (text) => { jobs.noteTask(record, text); changed(); },
        task: () => record.task,
      };
      changed();
      callBegins();
      let facts = {};
      try {
        if (hold) return refuse(run, session, untilWords(hold));
        const reply = await currentCall.run(run, () => handler(...call));
        const text = reply?.content?.[0]?.text;
        facts = reply?.isError ? { error: String(text) } : factsOf(op, text);
        if (!run.refused) return reply;
        // A step was refused and the tool answered as if nothing had happened: the pause is the news.
        const content = [...(reply?.content ?? [])];
        if (!JSON.stringify(content).includes("PAUSED_BY_USER")) content.push({ type: "text", text: pauseText(run.refused, { started: true }) });
        return { ...reply, content, isError: true };
      } catch (err) {
        const message = String(err?.message || err);
        facts = { error: message };
        const until = pausedUntil(message);
        // The command was counted when it was sent. Dropped from the line, or refused by the process that holds
        // the extension, it did not run after all.
        if (until && err.dispatched === false && !err.uncounted) for (let one = run; one; one = one.outer) one.started -= 1;
        if (until) return refuse(run, session, until);
        const paused = exempt || run.started > 0 ? null : pauseHold();
        if (paused) return refuse(run, session, untilWords(paused));
        throw err;
      } finally {
        callEnds();
        waiting.delete(run);
        jobs.end(record, facts);
        changed();
        closeUnusedLater(idleMs);
      }
    };
  }

  function countStarted() {
    for (let run = currentCall.getStore(); run; run = run.outer) run.started += 1;
  }

  // The error that stops a call in the middle. The call is marked too, for a tool that catches the error and answers
  // as if nothing had happened.
  function stopped(hold) {
    const run = currentCall.getStore();
    for (let one = run; one; one = one.outer) one.refused = untilWords(hold);
    return pausedError(hold, { uncounted: true, started: run?.started > 0 });
  }

  // This process ends, and nobody would ever close what a call of its own still opens. So nothing more is sent for one. The
  // commands of other processes, which have no call here, go on until the last moment, and so do those that close pages.
  let ending = false;
  function stopWhenEnding(type = "") {
    if (ending && currentCall.getStore() && !HARMLESS.has(type)) {
      throw Object.assign(new Error(`Tab safety: ${endingText()}`), { code: "ENDING", ran: "no", dispatched: false });
    }
  }

  // Before a command goes to the extension, however it got there: null, or the error to refuse it with.
  function refuseCommand(type) {
    try { stopWhenEnding(type); } catch (err) { return err; }
    if (!HARMLESS.has(type) && !currentCall.getStore()?.exempt) {
      const hold = pauseHold();
      if (hold) return stopped(hold);
      countStarted();
    }
    expectExtension();
    return null;
  }

  function stopWhenPaused() {
    stopWhenEnding();
    const hold = currentCall.getStore()?.exempt ? null : pauseHold();
    if (hold) throw stopped(hold);
  }

  // Inside a wait for the extension. Throws once the person paused the agents, which ends the wait.
  function whileWaiting() {
    expectExtension();
    stopWhenPaused();
  }

  // Before a step of a script that works without the extension. One whose caller took the call back does not begin either.
  function beforeStep() {
    deps.endIfTakenBack?.();
    stopWhenPaused();
    countStarted();
  }

  // Before something is done without the extension: through AppleScript, or as real input. `acts: false` only asks,
  // for a call that waited and has not come to its act yet.
  async function beforeAppleScript({ acts = true } = {}) {
    deps.endIfTakenBack?.();
    stopWhenEnding();
    if (currentCall.getStore()?.exempt) return;
    const hold = pauseHold() || (extensionIsHere() ? null : await pauseHoldWithSwitch());
    if (hold) throw stopped(hold);
    if (acts) countStarted();
  }

  // ---------- commands of other safari-mcp processes ----------
  // A client that starts its own server has its own process, and only one of them holds the extension. The others
  // send their commands through it (POST /proxy-command), so what their agents do is listed there as well.

  function aboutCall() {
    const run = currentCall.getStore();
    let task = null; // the step's own words, else those of the script it belongs to
    for (let one = run; one && !task; one = one.outer) task = one.task();
    return { agent: run?.agent ?? undefined, task: task ?? undefined, idleMin: idleMs / 60_000 };
  }

  async function proxied({ type, payload, agent, task, idleMin }, send) {
    const session = String(payload?.sessionId || "another process");
    const hold = pauseHold();
    if (hold && !HARMLESS.has(type)) noteHeld(session, hold);
    const theirIdleMs = Number(idleMin) > 0 ? Number(idleMin) * 60_000 : 0; // an older process names none
    const record = jobs.begin({
      session, agent: agentName(agent), name: String(type), receipt: payload?.receipt, url: payload?.url, task,
      idleMs: theirIdleMs, counts: !hold && !HARMLESS.has(type),
    });
    changed();
    expectExtension(record);
    callBegins();
    let facts = {};
    try {
      const result = await send();
      facts = factsOf(record.op, result);
      return result;
    } catch (err) {
      facts = { error: String(err?.message || err) };
      throw err;
    } finally {
      callEnds();
      waiting.delete(record);
      jobs.end(record, facts);
      changed();
      // Their own server closes their pages. This one does after it, for a process that is gone by then.
      closeUnusedLater(theirIdleMs);
    }
  }

  let hostIsOlderUntil = 0;
  // Tells the process that holds the extension something its popup shows. Null when that did not work.
  async function tellHost(message, timeoutMs = 3000) {
    if (bridge.isHost() || now() < hostIsOlderUntil) return null;
    try {
      const reply = await fetch(`http://127.0.0.1:${deps.port}${PEER_PATH}`, {
        method: "POST", headers: { "Content-Type": "application/json", "x-local-token": deps.peerToken },
        body: JSON.stringify({ ...message, profile: deps.profile }), signal: AbortSignal.timeout(timeoutMs),
      });
      if (reply.status === 404) hostIsOlderUntil = now() + 10 * 60_000; // a version without this route
      return reply.ok ? await reply.json() : null;
    } catch {
      return null;
    }
  }

  function peerRoute(req, res) {
    if (req.method !== "POST" || req.url !== PEER_PATH) return false;
    const send = (code, body = {}) => {
      if (res.headersSent || res.destroyed) return;
      res.writeHead(code, { "Content-Type": "application/json", "Cache-Control": "no-store" });
      res.end(JSON.stringify(body));
    };
    if (!deps.peerTokenMatches(req.headers["x-local-token"])) { req.resume(); send(403); return true; }
    let body = "";
    req.setEncoding("utf8");
    req.on("data", (chunk) => {
      body += chunk;
      if (body.length > PEER_BODY_MAX) { send(413); req.destroy(); }
    });
    req.on("end", async () => {
      let message;
      try { message = JSON.parse(body); } catch { return send(400); }
      if ((message.profile || "") !== deps.profile) return send(409);
      const session = String(message.session || "another process");
      if (message.kind === "held") {
        const hold = pauseHold();
        if (hold) noteHeld(session, hold);
        return send(200);
      }
      if (message.kind === "waits") {
        waitsElsewhere(session, message.agent);
        return send(200);
      }
      if (message.kind === "take back") {
        deps.takenBack?.(String(message.call));
        return send(200);
      }
      if (message.kind !== "ask") return send(400);
      const left = new AbortController();
      res.on("close", () => left.abort());
      const { receipt = "", what, ref = "" } = message;
      return send(200, await askHere({ session, receipt: String(receipt), what, ref: String(ref) }, left.signal));
    });
    return true;
  }

  // ---------- a question for the person ----------

  let personLooks = false; // something that shows questions has asked for the status

  // Holds the question for up to 50 s: "done", "waiting", "closed", or "paused" for a new question in a pause.
  async function askHere({ session, receipt, what, ref = "" }, signal) {
    const reply = (answer) => {
      const hold = pauseHold();
      return { answer, shown: personLooks, until: hold ? untilWords(hold) : "" };
    };
    const known = jobs.openAsk(session, receipt);
    if (known?.answer) {
      jobs.collect(known);
      // They said so about what they were asked then. Something else is a new question.
      if (known.what === askWords(what)) return reply("done");
    }
    // A person who stopped the agents is not asked something new. What they were asked before they may answer.
    if ((!known || known.answer) && pauseHold()) return reply("paused");
    const entry = jobs.ask({ session, receipt, what, ref: ref.slice(0, 40) });
    entry.waiting += 1;
    changed(true);
    void point({ receipt: entry.receipt, sessionId: session });
    const answer = await new Promise((resolve) => {
      const finish = (value) => {
        clearTimeout(timer);
        entry.heard.delete(finish);
        signal?.removeEventListener("abort", giveUp);
        resolve(value);
      };
      const giveUp = () => finish("");
      const timer = setTimeout(giveUp, askHoldMs);
      entry.heard.add(finish);
      if (signal?.aborted) giveUp();
      else signal?.addEventListener("abort", giveUp);
    });
    entry.waiting -= 1;
    entry.at = now();
    if (answer === "done" && !signal?.aborted) jobs.collect(entry);
    changed(true);
    return reply(answer || "waiting");
  }

  // The popup talks to the process that holds the extension, so the question has to be there. This one takes a note of
  // it: it is the one that closes the page, and it does not while the question is open.
  async function askThere(question) {
    if (bridge.isHost()) return null;
    const note = jobs.ask({ ...question, elsewhere: true });
    note.waiting += 1;
    const reply = await tellHost({ kind: "ask", ...question }, askHoldMs + 5000);
    note.waiting -= 1;
    note.at = now();
    if (reply?.answer !== "waiting") jobs.collect(note);
    return reply;
  }

  // The handler of safari_ask_person.
  async function askPerson({ what, receipt, ref }, extra) {
    const question = { session: deps.sessionKey(), receipt: newest(receipt) || deps.activeReceipt(), what, ref };
    const reply = await askThere(question) || await askHere(question, extra?.signal);
    if (reply.answer === "paused") return refuse(currentCall.getStore(), question.session, reply.until);
    const stillPaused = reply.until
      ? ` The user has paused browser agents ${reply.until}, so every other Safari tool still answers PAUSED_BY_USER.` : "";
    const later = reply.until ? " The question is shown again when they let you go on." : "";
    // The words are cleaned, and on the page they are few. An agent that is told what came of them can ask better,
    // and knows what the person said "done" to.
    const words = question.receipt ? pageWords(askWords(what)) : askWords(what);
    const seen = words === oneLine(what) ? "" : ` ${question.receipt ? "On the page they" : "They"} read only this: "${words}".`;
    if (reply.answer === "done") {
      return textResult(`done: the person says it is taken care of. Look at the page again (safari_snapshot) before you go on.${seen}${stillPaused}`);
    }
    if (reply.answer === "closed") {
      return textResult(`closed: the page this question was about is closed, and the question with it. Open the page again with safari_new_tab if you still need it.${stillPaused}`);
    }
    return textResult(
      "still waiting: the person has not answered yet, and nothing was done in the page. Call safari_ask_person again with the same " +
      "receipt to go on waiting. The question stays open for 30 minutes after your last call, so other work can be done in between." +
      (reply.shown ? "" : " Nothing on this Mac shows such questions yet, so ask the person in your reply as well.") +
      (seen && `${seen} To ask all of it, call again in at most 80 characters, without addresses, codes and long numbers.`) + stillPaused + later
    );
  }

  // ---------- the agent's pointer on the page ----------
  // The extension draws it for a person who looks at a page while an agent works there. Two things only the server
  // knows: that the agent waits for the person, and that the person stopped the agents. It is a picture. So nobody
  // waits for it longer than a second, nothing is woken for it, and nothing follows from an error.

  // What the page shows now. It is asked each time, so no order can leave an old state on the page.
  function pointerState(receipt) {
    if (pauseHold()) return { state: "stopped" };
    const open = jobs.askAbout(receipt);
    if (!open) return { state: jobs.inUse(receipt) ? "working" : "gone" };
    return { state: "waiting", words: pageWords(open.what), ask: open.id, ...(open.ref && { ref: open.ref }) };
  }

  // The pages that something changed for while the extension slept, or while another command held them for too long.
  const untold = new Map(); // receipt → { receipt, sessionId, agent }

  // `agent`: said for a session that has ended, which may be forgotten by now.
  async function point({ receipt, sessionId, agent = jobs.agentOf(sessionId) }) {
    const page = newest(receipt);
    untold.delete(page);
    if (!page || !agent || !bridge.isHost()) return;
    const later = () => { untold.set(page, { receipt: page, sessionId, agent }); };
    if (!extensionIsHere()) {
      if (wasHere()) later();
      return;
    }
    if (!bridge.pointer()) return;
    const told = Promise.resolve().then(() => deps.send("pointer", { receipt: page, sessionId, agent, ...pointerState(page) }, POINTER_LINE_MS));
    told.catch((err) => { if (err?.code) later(); }); // no answer came. An answer that says no has no code, and is final.
    let timer;
    const late = new Promise((resolve) => { timer = setTimeout(resolve, POINTER_WAIT_MS); });
    timer.unref?.();
    const answer = await Promise.race([told, late]).catch(() => null);
    clearTimeout(timer);
    // Whoever has the page in front of them reads the question there, and is not told at once by the Mac as well (notices.js).
    const open = answer?.seen === true ? jobs.askAbout(page) : null;
    if (!open || open.seen) return;
    open.seen = true;
    changed(true);
  }

  function tellUntold() {
    for (const page of [...untold.values()]) void point(page);
  }

  // The extension is back after a sleep, and it may be a new script that knows no page any more. So every open question is
  // told again as well: the person who was asked to sign in is on another page by now. Where it still stands, nothing changes.
  // And who watches hears of it: the popup in which "connect them again" was pressed says so by itself.
  function extensionIsBack() {
    setImmediate(() => {
      changed(true);
      for (const { receipt, session } of jobs.openAsks()) if (receipt) untold.set(newest(receipt), { receipt, sessionId: session });
      tellUntold();
    });
  }

  // ---------- closing and showing pages ----------

  async function extensionReady(timeoutMs, why) {
    const until = now() + timeoutMs;
    const ready = () => bridge.ready() && extensionIsHere();
    if (!ready() && !deps.safariClosed()) {
      deps.wake(why);
      while (!ready() && now() < until) await new Promise((resolve) => { setTimeout(resolve, 200).unref?.(); });
    }
    return ready();
  }

  // Closes pages one after the other, each by what it was opened with. One that cannot be closed now stays on
  // the list. Returns how many are gone. An agent that comes back to one of them is told `why` it is closed.
  async function closePages(list, why, timeoutMs = Infinity) {
    const until = now() + timeoutMs;
    let closed = 0;
    for (const page of list) {
      if (now() >= until) break;
      const outcome = await deps.closeTab({ receipt: page.receipt, marker: page.marker, sessionId: page.sessionId });
      if (outcome === "failed") continue;
      if (page.opened !== undefined) deps.forgetTab(page.opened, outcome === "closed" ? why : "");
      jobs.finished(page.id);
      closed += 1;
    }
    changed(true);
    return closed;
  }

  // What the person's buttons close: everything the agents hold, or only the pages they left behind.
  async function closeTabs(which) {
    const list = jobs.pages(which);
    if (list.some((page) => page.receipt)) await extensionReady(15_000, "close pages");
    const closed = await closePages(list, "the user closed it", 20_000);
    if (list.length) log(`closed ${closed} of the ${list.length} page(s) the person asked to close`);
    return closed === list.length;
  }

  let closer = null;
  let closerAt = Infinity;
  let closing = false;
  // One timer, which sleeps until the next page is due. A call only moves its page's time further away, so an
  // earlier timer stays right: it wakes, finds nothing due and sleeps on.
  function closeUnusedLater(delayMs) {
    if (closing || !(delayMs > 0) || delayMs === Infinity || now() + delayMs >= closerAt) return;
    clearTimeout(closer);
    closerAt = now() + delayMs;
    closer = setTimeout(() => { closerAt = Infinity; void closeUnused(); }, Math.min(delayMs, 2 ** 31 - 1));
    closer.unref?.();
  }

  async function closeUnused() {
    const unused = () => jobs.unused({ idleMs, floor: pauseEndedAt });
    if (closing || pauseHold()) return; // the end of the pause sets the timer again
    let allClosed = false;
    closing = true;
    try {
      const { due } = unused();
      if (due.length && !(await extensionReady(30_000, "close unused pages"))) return;
      // A call may have come in, or the person paused everything, while the extension woke up.
      const still = new Set(unused().due.map((page) => page.id));
      const list = [];
      for (const page of due.filter(({ id }) => still.has(id))) {
        // The tabs of the agents open behind others, so the one that a window shows is there because the person went to it.
        // They may be writing in it.
        if (await deps.inFront(page)) jobs.seen(page.id);
        else list.push(page);
      }
      if (pauseHold()) return;
      const closed = await closePages(list, `no call had used it for ${Math.round(idleMs / 60_000)} min`);
      if (closed) log(`closed ${closed} page(s) that no agent used any more (SAFARI_MCP_TAB_IDLE_MIN)`);
      allClosed = closed === list.length;
    } finally {
      closing = false;
      // Meanwhile a page can have come due, and a pause can have begun and ended, which gives every page new time.
      const { due, next } = unused();
      closeUnusedLater(allClosed ? Math.max(1, (due.length ? 0 : next) - now()) : 10 * 60_000);
    }
  }

  // Bringing a page to the front is the one thing here that may put Safari before the person's own work, because
  // they pressed a button that says so. The extension does it. One from before show_tab does not know how: the
  // page then stays where it is, and the answer says that it could not be shown.
  async function showPage(id) {
    const page = jobs.find(id);
    if (!page?.receipt || !(await extensionReady(10_000, "show a page"))) return false;
    try {
      await deps.send("show_tab", { receipt: page.receipt, sessionId: page.sessionId }, 10_000);
      return true;
    } catch {
      return false;
    }
  }

  async function showTabs() {
    // The page somebody works in comes first, then the newest. One that is gone makes room for the next.
    for (const page of jobs.pages("all").slice(0, 3)) if (await showPage(page.id)) return true;
    return false;
  }

  // ---------- the person's buttons ----------

  async function act(action, argument) {
    log(`the person asked: ${action}${/^(?:pause|focus|close-tabs|notify)$/.test(action) ? ` ${argument}` : ""}`);
    if (action === "pause") holds.pause(Number(argument), "user");
    else if (action === "focus") argument === "on" ? holds.pause(0, "focus") : holds.resume("focus");
    else if (action === "resume") {
      switchHold = null;
      holds.resume();
      // The switch of an older extension can only be turned on in Safari itself. "Resumed" would be untrue
      // while it is off, so it is looked at again.
      if (!extensionIsHere()) await pauseHoldWithSwitch(0);
    } else if (action === "close-tabs") return closeTabs(argument);
    else if (action === "show-tabs") return showTabs();
    else if (action === "show") return showPage(argument);
    else if (action === "ask") {
      const page = jobs.find(argument);
      const answered = jobs.answer(argument);
      changed(true);
      if (answered) setTimeout(() => void point(page), ANSWER_SHOWN_MS).unref?.();
      return answered;
    } else if (action === "notify") holds.setNotify(argument);
    else if (action === "reconnect") deps.reconnect();
    return true;
  }

  const personRoutes = createControlRoutes({
    key: controlKey(deps.token), port: () => deps.port, act,
    status(fromApp) {
      personLooks = true;
      const current = status();
      if (fromApp) noticeApp.told(current.notices);
      return current;
    },
    watch(known, answer, fromApp) {
      personLooks = true;
      if (!fromApp) return watchFor(known, answer);
      const left = noticeApp.watches();
      const stop = watchFor(known, (current) => { left(); noticeApp.told(current.notices); answer(current); });
      return () => { left(); stop(); };
    },
  });
  holds.onChange(pauseChanged);
  if (wasPaused) pauseChanged();

  return {
    gate, refuseCommand, whileWaiting, beforeStep, beforeAppleScript, askPerson, aboutCall, proxied, status,
    // The name to show for the agent of a session, or "" when it gave none.
    agentOf: (session) => jobs.agentOf(session) || "",
    hasAsk: jobs.hasAsk, jobOf: jobs.jobOf,
    // Whether a call runs in the tab of a receipt, or ran there a moment ago.
    inUse: jobs.inUse,
    // Tells the process that holds the extension that a command sent through it is not wanted any more. One from before
    // this answers no, and runs it.
    takeBack: (call) => tellHost({ kind: "take back", call }),
    extensionIsBack,
    // Whether the person was asked about a tracked tab and has not answered, and the session that works in a page now.
    asking: jobs.asking, holder: jobs.holder,
    routes: (req, res) => personRoutes(req, res) || peerRoute(req, res),
    sessionEnded: (key) => { jobs.sessionEnded(key); changed(true); },
    // This process ends: its own calls do nothing more.
    end() { ending = true; },
    // Null, or { by, until } while the person has paused the agents.
    hold() {
      const hold = pauseHold();
      return hold && { by: hold.by, until: hold.until };
    },
    // Lines for safari_doctor.
    report() {
      const hold = pauseHold();
      if (!hold) return ["", "⏸  Pause: off, browser agents may work"];
      const how = switchHold && hold.until === null
        ? "with the switch in Safari's toolbar. Only the user turns it on again, there"
        : `${hold.by === "focus" ? "by a Focus of this Mac, " : ""}${untilWords(hold)}. Only the user ends it, in Safari's toolbar or in a terminal with: npx safari-mcp resume`;
      return ["", `⏸  Pause: ON, ${how}. Every Safari tool answers PAUSED_BY_USER until then`];
    },
    // Calls back with (state, previous) when the status moves from one state to another.
    onState: (listener) => { stateListeners.add(listener); return () => stateListeners.delete(listener); },
    // Puts the current revision on a reply when it goes out, not when the request came in: a poll is held for
    // seconds, and what changed meanwhile is what the extension needs to hear of.
    stampRevision(res) {
      const writeHead = res.writeHead;
      res.writeHead = function (...args) {
        const exposed = res.getHeader("Access-Control-Expose-Headers");
        res.setHeader("X-Safari-MCP-Control-Rev", String(status().rev));
        res.setHeader("Access-Control-Expose-Headers", [exposed, "X-Safari-MCP-Control-Rev"].filter(Boolean).join(", "));
        return writeHead.apply(this, args);
      };
    },
    close() {
      holds.close();
      clearInterval(looking);
      for (const timer of [closer, endTimer, newsTimer, tellSoon]) clearTimeout(timer);
    },
  };
}
