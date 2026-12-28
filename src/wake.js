// wake.js: wakes the extension when a command comes, so that nothing has to run while nobody works.
//
// Safari unloads an extension's background script about 30 seconds after the last event it was given
// and loads it again only for another event. A one-minute alarm used to supply that event, all day, in
// every profile, and a command that found the script unloaded still waited for the next alarm. This
// server knows when a command is waiting, so it causes the event itself, with the first of these that
// is available:
//   the bell  A hidden page of the extension (Safari 27.3 and later) holds one request open here. The
//             answer to it makes the page send its background script one message, which loads it. No
//             tab, no AppleScript, no window name, so it also works on a locked screen.
//   the tab   Without a bell, a small local page is opened for a moment in the profile's window, in the
//             background (wake-page.js). Its load wakes the extension, and it is closed again as soon
//             as the extension asks for a command.
//   nothing   The extension's own alarm brings it back, or a page of the profile that is open anyway.
// SAFARI_MCP_WAKE=legacy|tab|bell stops at an earlier one of these. The default is the bell.
//
// index.js owns the bridge (its queue, its lease, its routes) and hands in what this module needs to
// see and do, so every decision here can be tested with a clock and a scripted bridge.

import { timingSafeEqual } from "node:crypto";
import { hmacHex } from "./bridge-challenge.js";

export const BELL_PATH = "/bell";
// Safari gives up on a request after 60 seconds, so it is answered before that.
export const BELL_HOLD_MS = 50_000;
// How often a working extension is rung: Safari counts 30 seconds from the last event.
export const BELL_AGAIN_MS = 20_000;
// After an answer the page asks again at once, and after a network error within 15 seconds. For this
// long it counts as there.
const BELL_GAP_MS = 20_000;
// Two copies of the app in one profile share their storage, and so the context their pages name. Each
// page's request is held for its own time: one that took the place of the other would make the two
// chase each other without end.
const BELL_COPIES_MAX = 4;
// One context per profile. Far above what a Mac has, so that a page gone wrong cannot grow the list.
const BELLS_MAX = 64;

// A busy extension asks for its next command well within this, so a tab is opened only after it.
const TAB_AFTER_MS = 250;
// Longer when open pages of the profile were just asked to wake it: they are quicker when they can.
const TAB_AFTER_PING_MS = 1000;
// Each of those pages asks again as soon as it was answered, so a call that waits asks them this often.
const PING_AGAIN_MS = 1000;
const TAB_OPEN_MS = 20_000;
// Between two tries. Doubled after each one that woke nobody: where the extension is switched off, no
// tab should flicker at every call.
const TAB_AGAIN_MS = 15_000;
const TAB_AGAIN_MAX_MS = 120_000;
// The longest wake with the bell measured 83 ms. After this long without a sign, the tab is tried.
const BELL_ANSWER_MS = 2000;
// A ring is lost when Safari is unloading the background at that very moment, so it is repeated.
const RING_AGAIN_MS = 1000;
// A worker that has connected may still have to prove its profile (two AppleScript questions).
const HANDSHAKE_MS = 4000;
// A worker reports every 5 seconds while it runs a command. One that has missed a report is rung, which
// changes nothing for a worker that is there, and brings a new one when Safari has unloaded it.
const MISSED_MS = 7000;
// After this long it counts as gone, and the tab may be tried too.
const SILENT_MS = 15_000;
const KEEPER_MS = 5000;
// How long a wake may take before the extension counts as lost. Without a profile AppleScript can do
// the work instead, so it takes over soon. With one nothing else can.
const LOST_MS = 8000;
const LOST_WITH_PROFILE_MS = 25_000;
// The context that led answers a wake sooner than this, if it is still there.
const OVERDUE_MS = 4000;
// Safari is opened at most this often: a person who quits it again means it.
const SAFARI_AGAIN_MS = 120_000;
// A Safari that has just started loads its extensions and restores its windows first.
const SAFARI_STARTS_MS = 4000;
// How long callers wait for the extension itself, when no command is queued yet.
const WANTED_MS = 30_000;
// The log line of a wake waits this long for its first command.
const FIRST_COMMAND_MS = 10_000;
// Without a profile, an extension that did not answer this many wakes in a row counts as switched off
// until it comes by itself. AppleScript does the work, and no call waits for it.
const SWITCHED_OFF_AFTER = 3;

// How a wake went, for the log and for safari_doctor.
const BY_BELL = "with the bell";

// Why the local page found no place, as openTab answers it.
const NO_PAGE = {
  nowindow: "the profile has no open window",
  unreadable: "no window says which profile it belongs to while the screen is locked",
  only: "a page would have to be opened with AppleScript, which SAFARI_MCP_EXTENSION_ONLY=1 rules out",
};

/** @param {string | undefined} value the switch, SAFARI_MCP_WAKE */
export function wakeMode(value = process.env.SAFARI_MCP_WAKE) {
  const mode = String(value || "").trim().toLowerCase();
  return mode === "legacy" || mode === "tab" ? mode : "bell";
}

/** What a bell page shows instead of the bridge token, which never leaves the background script. */
export function bellCapability(token, ctx, port) {
  return hmacHex(token, `safari-mcp-bell-v1|${ctx}|${Number(port)}`);
}

function sameCapability(given, expected) {
  return typeof given === "string" && /^[0-9a-f]{64}$/.test(given) &&
    timingSafeEqual(Buffer.from(given), Buffer.from(expected));
}

const systemClock = {
  now: () => Date.now(),
  after: (fn, ms) => {
    const timer = setTimeout(fn, ms);
    timer.unref(); // waking the extension never keeps this process alive
    return timer;
  },
  cancel: (timer) => clearTimeout(timer),
};

/**
 * The bells: GET /bell?ctx=<32 hex>&cap=<capability>&on=<automation|idle>, held until there is news.
 *
 * A ring says only "ask": it names no command, no tab and no receipt. The page of the automation
 * profile is rung when a command waits. An idle page belongs to a profile nobody automates and is rung
 * only when what its toolbar icon shows has changed. A page is told to retire when this server does
 * not use bells.
 *
 * Safari sends no Origin with these requests (checked in the system WebKit), so a bell is known by its
 * context and its role alone.
 *
 * @param {{ token: string, port: number, mode?: string, clock?: typeof systemClock,
 *   onArrival?: (bell: any) => void }} options  onArrival: an automation page has just asked
 */
export function createBells({ token, port, mode = "bell", clock = systemClock, onArrival = () => {} }) {
  const bells = new Map(); // "<ctx> <role>" → its state
  // Starts above every number an earlier run of this server used, so a page can tell a new ring.
  let ringNumber = Math.floor(clock.now() / 1000);
  let news = 0; // how many times what the idle icons show has changed

  const present = (bell) => bell.held.size > 0 || clock.now() - bell.leftAt < BELL_GAP_MS;
  const presentAs = (on) => [...bells.values()].filter((bell) => bell.on === on && present(bell));

  function reply(res, status, body) {
    if (res.writableEnded || res.destroyed) return;
    res.writeHead(status, body ? { "Content-Type": "application/json" } : {});
    res.end(body ? JSON.stringify(body) : undefined);
  }
  function letGo(bell, held) {
    if (!bell.held.delete(held)) return false;
    clock.cancel(held.timer);
    bell.leftAt = clock.now();
    return true;
  }
  function answer(bell, held, body = null) {
    if (letGo(bell, held)) reply(held.res, body ? 200 : 204, body);
  }
  function ring(bell) {
    bell.due = !bell.held.size; // between two requests: the next one is answered at once
    if (bell.due) return;
    const body = { ring: ++ringNumber };
    for (const held of [...bell.held]) answer(bell, held, body);
  }

  return {
    /** Answers one GET /bell. */
    handle(req, res) {
      res.setHeader("Cache-Control", "no-store");
      const query = new URL(req.url, "http://127.0.0.1").searchParams;
      const ctx = query.get("ctx") || "";
      if (!/^[0-9a-f]{32}$/.test(ctx)) return reply(res, 400, { error: "bad context" });
      if (!sameCapability(query.get("cap"), bellCapability(token, ctx, port))) return reply(res, 401, { error: "unauthorized" });
      if (mode !== "bell") return reply(res, 200, { retire: true });

      const on = query.get("on") === "automation" ? "automation" : "idle";
      const key = `${ctx} ${on}`;
      let bell = bells.get(key);
      if (!bell) {
        for (const [other, old] of bells) if (!present(old)) bells.delete(other);
        bell = { on, held: new Set(), leftAt: 0, due: false, news: 0, introduced: false };
      }
      if (bell.held.size >= BELL_COPIES_MAX || (!bells.has(key) && bells.size >= BELLS_MAX)) {
        res.setHeader("Retry-After", "15");
        return reply(res, 503, { error: "too many" });
      }
      bells.set(key, bell);
      const held = { res, timer: null };
      held.timer = clock.after(() => answer(bell, held), BELL_HOLD_MS);
      bell.held.add(held);
      res.on("close", () => letGo(bell, held)); // the page is gone, or was loaded again

      if (on === "idle") {
        if (!bell.due && bell.news === news) return;
        bell.news = news;
        return ring(bell);
      }
      if (bell.due) ring(bell);
      onArrival(bell);
    },
    ring,
    /** Rings the automation profile. False when it holds no bell. */
    ringAutomation() {
      const wanted = presentAs("automation");
      wanted.forEach(ring);
      return wanted.length > 0;
    },
    /** What the idle icons show has changed. A page between two requests hears it on the next one. */
    ringIdle() {
      news += 1;
      for (const bell of bells.values()) {
        if (bell.on !== "idle" || !bell.held.size) continue;
        bell.news = news;
        ring(bell);
      }
    },
    counts: () => ({ automation: presentAs("automation").length, idle: presentAs("idle").length }),
  };
}

function shortly(err) {
  return String(err?.message || err).replace(/\s+/g, " ").slice(0, 120);
}

function ago(ms) {
  const seconds = Math.max(0, Math.round(ms / 1000));
  if (seconds < 90) return `${seconds} s ago`;
  const minutes = Math.round(seconds / 60);
  return minutes < 90 ? `${minutes} min ago` : `${Math.round(minutes / 60)} h ago`;
}

/**
 * Decides when and how to wake the extension.
 *
 * @param {{
 *   mode?: string, hasProfile?: boolean, canOpenTab?: boolean, clock?: typeof systemClock, log?: (line: string) => void,
 *   line: () => { listening: boolean, waiting: boolean, running: boolean, lifeAt: number,
 *     connected: boolean, met: boolean },
 *   bells: { ringAutomation: () => boolean, ring: (bell: any) => void,
 *     counts: () => { automation: number, idle: number } },
 *   safariRunning: () => boolean, openSafari: () => Promise<unknown>, safariGone?: () => void,
 *   openTab: () => Promise<string>, closeTab: () => Promise<number>, openWindow?: () => void,
 *   pingPages?: () => boolean, mayLead?: (origin: string) => boolean, lost?: (why: string) => void,
 * }} deps
 *   line: the bridge as it is now. listening: a request for the next command is open. waiting: a command
 *   nobody has taken. running: one the extension has taken and not answered. lifeAt: its last sign of
 *   life, taking a command included. connected: a worker leads. met: the extension has been here before.
 *   safariGone: Safari is closed, so what was under way there is settled before it is opened again.
 *   openTab: "opened", or why not (a key of NO_PAGE). closeTab: how many it closed. canOpenTab: false where it never can.
 *   lost: the extension did not come back, so it no longer counts as connected.
 */
export function createWaker({
  mode = "bell", hasProfile = false, canOpenTab = true, clock = systemClock, log = () => {},
  line, bells, safariRunning, openSafari, safariGone = () => {}, openTab, closeTab,
  openWindow = () => {}, pingPages = () => false, mayLead = () => true, lost = () => {},
}) {
  const told = new Map(); // worker id → how it will be woken, as its /connect was answered
  const connectedAt = new Map(); // worker id → when, for the parts of the log line
  let attempt = null; // the wake under way
  let wantedUntil = -Infinity; // somebody waits for the extension itself, with no command queued yet
  let keeper = null; // runs only while a command waits or runs
  let rungAt = -Infinity;
  let pingedAt = -Infinity;
  let contactAt = -Infinity;
  let safariOpenedAt = -Infinity;
  let tab = null; // the one local page this server has open
  let tabTriedAt = -Infinity;
  let tabFailures = 0;
  let unanswered = 0;
  let last = null;
  let lastFailure = null;

  function remember(map, key, value) {
    map.delete(key);
    map.set(key, value);
    if (map.size > 64) map.delete(map.keys().next().value);
  }

  // ---- the local page ----

  // Answers "opened", or why it is not there.
  async function openPage() {
    if (tab) return "busy"; // never more than one
    const mine = { open: false, closing: false, timer: null };
    tab = mine;
    let verdict;
    try {
      verdict = String(await openTab());
    } catch (err) {
      log(`the local page that wakes the extension could not be opened: ${shortly(err)}`);
      await removePage(mine); // a Safari that answers too late may have opened it after all
      return "failed";
    }
    if (verdict !== "opened") {
      tab = null;
      return verdict;
    }
    mine.open = true;
    if (mine.closing) await removePage(mine);
    else mine.timer = clock.after(() => void closePage(), TAB_OPEN_MS);
    return verdict;
  }
  async function closePage() {
    const mine = tab;
    if (!mine || mine.closing) return;
    mine.closing = true;
    clock.cancel(mine.timer);
    if (mine.open) await removePage(mine); // otherwise openPage removes it once it is there
  }
  async function removePage(mine) {
    // A tab that has only just been opened may not say its address yet, so a miss is looked at again.
    for (const pause of [0, 1000, 5000]) {
      if (pause) await new Promise((resolve) => clock.after(resolve, pause));
      try {
        if (await closeTab() > 0) break;
      } catch { /* Safari did not answer in time */ }
    }
    if (tab === mine) tab = null; // one that is still there is used again by the next openPage
  }

  function openClosedSafari() {
    const now = clock.now();
    if (now - safariOpenedAt < SAFARI_AGAIN_MS) return false;
    safariOpenedAt = now;
    log("Safari is closed; opening it in the background");
    openSafari().catch((err) => log(`Safari could not be opened: ${shortly(err)}`));
    return true;
  }

  function ring() {
    if (mode !== "bell" || !bells.ringAutomation()) return false;
    rungAt = clock.now();
    return true;
  }

  // ---- one wake, from the first call to the first request for a command ----

  // Whether somebody waits for an extension that sleeps.
  function needed(now, state) {
    if (state.listening) return false;
    // It is at work, unless Safari itself has gone.
    if (state.running && now - state.lifeAt < SILENT_MS) return !safariRunning();
    if (!state.waiting && !state.running && now >= wantedUntil) return false;
    // Without a profile AppleScript works too, and the extension may not be installed at all. A
    // Safari that is closed serves neither.
    return hasProfile || (state.met && unanswered < SWITCHED_OFF_AFTER) || !safariRunning();
  }

  function keep() {
    if (!keeper) keeper = clock.after(tick, KEEPER_MS);
  }
  function tick() {
    keeper = null;
    const now = clock.now();
    const state = line();
    if (!state.waiting && !state.running) return;
    keep();
    const missed = !state.listening && now - state.lifeAt >= MISSED_MS;
    if (state.running && (missed || now - rungAt >= BELL_AGAIN_MS)) ring(); // or Safari unloads it halfway
    begin();
  }

  function begin() {
    const now = clock.now();
    if (attempt || !needed(now, line())) return;
    attempt = {
      startedAt: now, safariSince: now, safariMissing: false, timer: null, pinged: pingPages(),
      rungAt: 0, ringAt: now, connectedAt: 0, did: [], trouble: "", lost: false, overdue: false,
    };
    step();
  }

  function step() {
    const wake = attempt;
    if (!wake) return;
    clock.cancel(wake.timer);
    const now = clock.now();
    const state = line();
    if (!needed(now, state)) {
      // The command's own time was up first. An extension that slept through all of it is not there.
      if (!state.listening && now - wake.startedAt >= LOST_MS) return void giveUp(wake, "it did not answer");
      return stop(wake);
    }
    const again = (ms) => { wake.timer = clock.after(step, Math.max(20, ms)); };
    const lostAfter = hasProfile ? LOST_WITH_PROFILE_MS : LOST_MS;

    if (!safariRunning()) {
      if (!wake.safariMissing) {
        wake.safariMissing = true;
        safariGone();
        if (!needed(now, line())) return stop(wake);
      }
      if (openClosedSafari()) wake.did.push({ what: "by opening Safari", at: now });
      if (now - wake.startedAt >= lostAfter && !giveUp(wake, "Safari is closed")) return;
      return again(1000);
    }
    if (wake.safariMissing) {
      wake.safariMissing = false;
      wake.safariSince = now;
    }

    // It has connected and is proving its profile.
    if (wake.connectedAt && now - wake.connectedAt < HANDSHAKE_MS) return again(wake.connectedAt + HANDSHAKE_MS - now);
    // It answered a moment ago and is about to ask for its next command.
    if (now - contactAt < 100 && !wake.did.length) return again(60);

    if (now >= wake.ringAt && ring()) {
      wake.ringAt = now + RING_AGAIN_MS;
      if (wake.did.at(-1)?.what !== BY_BELL) wake.did.push({ what: BY_BELL, at: now });
      if (!wake.rungAt) {
        wake.rungAt = now;
        return again(RING_AGAIN_MS);
      }
    }

    // An extension that is awake is between two requests: it asks again before this.
    const tryAt = wake.startedAt + (wake.pinged ? TAB_AFTER_PING_MS : TAB_AFTER_MS);
    if (now < tryAt) return again(tryAt - now);

    const lostAt = Math.max(wake.startedAt, wake.safariSince) + lostAfter;
    const tabAt = Math.max(
      wake.rungAt + BELL_ANSWER_MS,
      wake.safariSince > wake.startedAt ? wake.safariSince + SAFARI_STARTS_MS : 0,
      tabTriedAt + Math.min(TAB_AGAIN_MS * 2 ** tabFailures, TAB_AGAIN_MAX_MS),
    );
    // A wake that has nothing to try in its time does not keep anybody waiting for it.
    const hopeless = !tab && !wake.did.length && tabAt > lostAt;
    if ((now >= lostAt || hopeless) && !giveUp(wake, "it did not answer")) return;
    if (now >= tabAt && !tab) void tryPage(wake, now);
    again(Math.min(KEEPER_MS, tabAt > now ? tabAt - now : KEEPER_MS, lostAt > now ? lostAt - now : KEEPER_MS));
  }

  async function tryPage(wake, now) {
    tabTriedAt = now;
    tabFailures += 1; // until the extension asks for a command
    const entry = { what: "with a local page", at: now };
    wake.did.push(entry);
    const verdict = await openPage();
    if (verdict === "opened") return;
    wake.did.splice(wake.did.indexOf(entry), 1);
    wake.trouble = verdict;
    if (verdict === "nowindow") openWindow();
  }

  function stop(wake) {
    clock.cancel(wake.timer);
    attempt = null;
  }

  // The extension counts as connected while it sleeps, so when it does not come back, callers must
  // hear it. The wake goes on while a command waits. False when none does.
  function giveUp(wake, why) {
    if (!wake.lost) {
      wake.lost = true;
      unanswered += 1;
      const tried = wake.did.map((entry) => entry.what).join(", then ") || "nothing could be tried";
      const reason = NO_PAGE[wake.trouble] || why;
      lastFailure = { at: clock.now(), tried, why: reason };
      log(`the extension did not wake (${tried}): ${reason}. Its own alarm may still bring it back`);
      lost(why);
    }
    if (needed(clock.now(), line())) return true;
    stop(wake);
    return false;
  }

  function describe({ how, total, wake, handshake, command }) {
    const parts = [`wake ${wake}`, `handshake ${handshake}`, ...(command === null ? [] : [`first command ${command}`])];
    return `${how ? `${how} ` : ""}in ${total} ms (${parts.join(", ")})`;
  }
  function logLast() {
    if (!last || last.logged) return;
    last.logged = true;
    clock.cancel(last.timer);
    log(`the extension woke ${describe(last)}`);
  }

  return {
    /**
     * Starts waking the extension if it sleeps. Returns at once and is safe to call often: whoever
     * calls while a wake is under way shares it.
     */
    wake() {
      const now = clock.now();
      if (mode === "legacy") {
        if (now - pingedAt < PING_AGAIN_MS) return;
        pingedAt = now;
        pingPages();
        return;
      }
      const state = line();
      if (state.waiting || state.running) keep();
      else wantedUntil = now + WANTED_MS;
      if (state.running && now - rungAt >= BELL_AGAIN_MS) ring();
      begin();
    },
    /** Whether a wake is under way that may still succeed, so that waiting for it makes sense. */
    busy: () => !!attempt && !attempt.lost,
    /**
     * Whether the context that led should have answered by now, so that another one may lead. Once it
     * is, it stays so until this wake is over: the one that comes has two requests to make, not one.
     */
    overdue() {
      if (attempt && !attempt.connectedAt && !attempt.safariMissing && clock.now() - attempt.startedAt >= OVERDUE_MS) {
        attempt.overdue = true;
      }
      return !!attempt?.overdue;
    },
    /** The answer to /connect: how this server will wake the worker. `can` is what it offers, or null. */
    tell(workerId, can) {
      const bell = mode === "bell" && String(can || "").split(",").includes("bell");
      // One that nothing here could wake stays awake by itself, as it did before there was any of this.
      const answer = bell ? "bell" : mode === "legacy" || !canOpenTab ? "legacy" : "tab";
      // One that offers nothing is an extension from before this: it keeps its own alarm.
      remember(told, workerId, can === null ? "legacy" : answer);
      return answer;
    },
    /** Whether this worker sleeps between commands by design, so that its silence means nothing. */
    sleeps(workerId) {
      const how = told.get(workerId);
      if (!how) return false;
      remember(told, workerId, how); // others may come by all day while this one, which leads, sleeps
      return how !== "legacy";
    },
    /** An accepted /connect. */
    connected(workerId, origin = "") {
      const now = clock.now();
      remember(connectedAt, workerId, now);
      // Only the first of a wake: every profile's worker comes here, and each try would add its wait.
      if (!attempt || attempt.connectedAt || !mayLead(origin)) return;
      attempt.connectedAt = now;
      step();
    },
    /** The extension asked for its next command. */
    polled(workerId) {
      const now = clock.now();
      contactAt = now;
      wantedUntil = -Infinity;
      tabFailures = 0;
      unanswered = 0;
      if (tab) void closePage();
      const wake = attempt;
      if (!wake) return;
      stop(wake);
      const came = connectedAt.get(workerId) || 0;
      if (came < wake.startedAt) return; // it was awake all along
      const by = wake.did.filter((entry) => entry.at <= came).pop();
      last = {
        at: now, how: by ? by.what : "", logged: false, timer: null, command: null,
        total: now - wake.startedAt, wake: came - wake.startedAt, handshake: now - came,
      };
      last.timer = clock.after(logLast, FIRST_COMMAND_MS);
    },
    /** The extension answered a command. */
    answered() {
      contactAt = clock.now();
      if (!last || last.logged) return;
      last.command = contactAt - last.at;
      last.total += last.command;
      logLast();
    },
    /** The page of the automation profile has just asked. */
    bellArrived(bell) {
      if (attempt) return step();
      // Nobody leads, as after a restart of this server. Rung once, the extension connects, and
      // whoever asks this server hears that it is there before the first command needs it.
      if (bell.introduced || line().connected) return;
      bell.introduced = true;
      bells.ring(bell);
    },
    /** Lines for safari_doctor. */
    report() {
      const now = clock.now();
      const { automation, idle } = bells.counts();
      const others = idle ? ` (and by ${idle} other profile${idle > 1 ? "s" : ""})` : "";
      const lines = [
        mode === "legacy" ? "wake: legacy (SAFARI_MCP_WAKE), so only the extension's own alarm wakes it, once a minute"
          : automation ? `wake: bell, held${others}, so a command wakes the extension at once`
            : mode === "tab" ? "wake: tab (SAFARI_MCP_WAKE), so a command opens a local page for a moment to wake the extension"
              : `wake: no bell held (it needs Safari 27.3 and a current extension), so ${
                canOpenTab ? "a command opens a local page for a moment to wake the extension" : "the extension stays awake by itself"}`,
      ];
      if (last) lines.push(`last wake: ${ago(now - last.at)}, ${describe(last)}`);
      if (lastFailure) lines.push(`last failed wake: ${ago(now - lastFailure.at)} (${lastFailure.tried}): ${lastFailure.why}`);
      return lines;
    },
  };
}
