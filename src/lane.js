/**
 * The one line through which every command reaches Safari: who goes next, how long a call waits
 * for its turn, and what it is told when no answer comes.
 *
 * The line was first in, first out, so a session that sent twenty commands held up everyone who
 * came after it. One command stuck on one page held up every session, and each of them ended after
 * 30 to 75 seconds with "Extension timeout": not a word on whether anything had run, or that
 * another session was in the way. An agent then repeated a click that had landed, or gave up on
 * one that had never started.
 *
 * Decisions only: no timers, no I/O and no clock. index.js keeps the queue and asks.
 *
 * @typedef {{ id?: string, type: string, payload?: any }} Command
 * @typedef {{ command: Command, as: string, at: number, over: boolean, worker?: string, lane?: string }} Run
 *   A command a worker took and has not finished. `as` is the tool's name for it, `at` when it
 *   started, `over` that its caller was answered already: the worker may never finish it.
 * @typedef {{ code: "BUSY" | "ASLEEP" | "MAYBE_RAN" | "PAUSED_BY_USER" | "SITE_ACCESS" | "BLOCKED" | "TAKEN_BACK" | "PAGE_NOT_OPENED" | "NO_ANSWER_YET" | "NO_PAGE" | "ENDING", ran: "no" | "yes" | "maybe", message: string, final?: boolean }} Answer
 *   `final`: nobody may try the same thing another way, through AppleScript.
 */

import { endingText, pauseText, untilWords } from "./control.js";

/** A command that has held Safari for longer than this is not waited for in silence. */
export const HOLDER_OLD_MS = 20_000;
/** Behind such a command a call is answered after this long, so the agent can do something else. */
export const ANSWER_AFTER_MS = 10_000;
/** No call waits longer than this for its command to start. MCP clients often give up after 60 s. */
export const MAX_WAIT_MS = 50_000;
/** That much of it a call may wait for a sleeping extension. What is left is for its turn in the line. */
export const WAKE_WAIT_MS = 47_000;
/** How often the waiting calls are looked at, only while there are any: for a pause, a new holder. */
export const LINE_TICK_MS = 1_000;
/**
 * How long an empty /poll is held. It was 5 s, so an extension with nothing to do still asked twelve
 * times a minute. The extension gives its own fetch 90 s, in every version since March 2026, and the
 * server counts a worker as gone 30 s after it last asked.
 */
export const POLL_HOLD_MS = 25_000;
/**
 * The same for an extension that the server can ring. That one stops asking by itself, with the first
 * empty answer that comes more than 20 s after the last event Safari gave it, and 30 s after that event
 * Safari unloads it. A request that is still open then takes the command with it that comes just then.
 */
export const BELL_HOLD_MS = 5_000;

/** How many commands an extension that can run them side by side is given at once. */
export const MAX_LANES = 3;
/** From here on a command no longer keeps its tab from being closed: closing the tab ends it. */
export const STUCK_AFTER_MS = 30_000;
/** The extension gives up on any command after 330 s, so what is older than this no longer runs. */
export const RUN_FORGOTTEN_MS = 360_000;
/** The extension beats every 5 s while anything runs, so after this much silence nothing does. */
export const NO_BEAT_MS = 20_000;
/** A session served within this time is around, and the others leave one lane for it. */
export const COMPANY_MS = 60_000;
/** An extension that sleeps wakes within a minute. After this much silence it is not asleep. */
const LONG_SILENCE_MS = 180_000;

const sessionOf = (command) => command.payload?.sessionId ?? "";
const receiptOf = (command) => command.payload?.receipt ?? "";
/**
 * The close of a page whose agent is gone: its app has quit, or its session has ended. Nobody waits any more for what still
 * runs in that page, and the server that sends the close may have only seconds left, so it goes before everything else.
 */
const agentIsGone = (command) => command.type === "close_tab" && command.payload?.agentGone === true;

// ---------- who is next ----------

/**
 * The oldest command of the session that was served longest ago, as an index into the queue, or -1.
 * Inside one session the order never changes: a click still runs before the snapshot sent after it.
 * `held` names the commands that may not go yet, whatever is free. What stands behind one waits with it.
 */
export function nextInLine(queue, servedAt, held = (_command) => false) {
  const farewell = queue.findIndex(agentIsGone);
  if (farewell >= 0) return farewell;
  const seen = new Set();
  let best = -1;
  let bestAt = Infinity;
  for (let i = 0; i < queue.length; i++) {
    const session = sessionOf(queue[i]);
    if (seen.has(session)) continue;
    seen.add(session);
    if (held(queue[i])) continue;
    const at = servedAt.get(session) ?? 0;
    if (at < bestAt) {
      best = i;
      bestAt = at;
    }
  }
  return best;
}

/**
 * What a command needs for itself, as the name of a lane: its tab, the camera, everything ("*").
 * Two commands of one lane never run side by side. A picture shows whatever tab the window shows,
 * so two pictures at once would show each other's tab.
 */
export function laneOf(command) {
  if (command.type === "reload_extension") return "*";
  if (command.type === "screenshot" || command.type === "screenshot_element") return "camera";
  return receiptOf(command) || sessionOf(command);
}

/**
 * Whether two commands may not run side by side. Without a receipt a command goes to its session's
 * current tab, which any other command of that session may change, so it shares with none of them.
 */
function conflicts(a, b) {
  const lane = laneOf(a);
  const other = laneOf(b);
  if (lane === "*" || other === "*" || lane === other) return true;
  return receiptOf(a) && receiptOf(b) ? receiptOf(a) === receiptOf(b) : sessionOf(a) === sessionOf(b);
}

/** Whether two calls that wait are of one session and for one tab, so that they run in the order they stand in. */
export const inOneRow = (a, b) => sessionOf(a) === sessionOf(b) && conflicts(a, b);

const isStuck = (run, now) => run.over || now - run.at >= STUCK_AFTER_MS;

function blocks(run, command, now) {
  if (!conflicts(run.command, command)) return false;
  if (command.type === "close_tab" && laneOf(run.command) !== "*" && isStuck(run, now)) return false;
  // Nobody waits for this one any more and it may never end. It keeps its own tab and the camera,
  // where the worker would still put a new command behind it, and nothing else.
  if (run.over) {
    return laneOf(run.command) === "camera" && laneOf(command) === "camera" ||
      Boolean(receiptOf(command)) && receiptOf(command) === receiptOf(run.command);
  }
  return true;
}

const first = (runs, better) => runs.reduce((best, run) => (best && !better(run, best) ? best : run), null);
const oldest = (runs) => first(runs, (a, b) => a.at < b.at);
const youngest = (runs) => first(runs, (a, b) => a.at >= b.at);

/**
 * The running command that keeps this one from starting, or null when none does.
 *
 * @param {Command} command
 * @param {Run[]} runs
 * @param {{ lanes: number, atOnce?: number, now: number, servedAt?: Map<string, number> }} state
 *   `atOnce` is lower than `lanes` while the Mac is hot.
 * @returns {Run | null}
 */
export function inTheWay(command, runs, { lanes, atOnce = lanes, now, servedAt = new Map() }) {
  if (agentIsGone(command)) return oldest(runs.filter((run) => laneOf(run.command) === "*")); // a reload, and nothing else
  // One at a time: the command handed out last is the one the worker is on.
  if (lanes <= 1) return youngest(runs);
  const blocking = runs.filter((run) => blocks(run, command, now));
  if (blocking.length) return oldest(blocking);
  // The first lane that frees up will do, so what counts is the command that started last. One lane
  // more is there for closing a stuck tab, which frees a lane instead of filling one.
  const endsOne = command.type === "close_tab" && runs.some((run) => isStuck(run, now) && conflicts(run.command, command));
  if (runs.length >= lanes + (endsOne ? 1 : 0)) return youngest(runs);
  const awaited = runs.filter((run) => !run.over);
  if (awaited.length >= atOnce && !endsOne) return youngest(awaited);
  // A session that keeps every lane busy would be the old line again for everybody else.
  const session = sessionOf(command);
  const mine = awaited.filter((run) => sessionOf(run.command) === session);
  const company = [...servedAt].some(([other, at]) => other !== session && now - at < COMPANY_MS);
  return company && !endsOne && mine.length >= lanes - 1 ? youngest(mine) : null;
}

/**
 * nextInLine for a worker that runs several commands at once: the first command, in the same fair
 * order, that may start beside the ones that are running. -1 when none may.
 *
 * @param {Command[]} queue
 * @param {Map<string, number>} servedAt
 * @param {Run[]} runs
 * @param {{ lanes: number, atOnce?: number, now: number, held?: (command: Command) => boolean }} state
 */
export function nextAmongLanes(queue, servedAt, runs, state) {
  const farewell = queue.findIndex((command) => agentIsGone(command) && !inTheWay(command, runs, { ...state, servedAt }));
  if (farewell >= 0) return farewell;
  const inOrder = queue
    .map((command, i) => ({ command, i, at: servedAt.get(sessionOf(command)) ?? 0 }))
    .sort((a, b) => a.at - b.at || a.i - b.i);
  for (const { command, i } of inOrder) {
    const behindItsOwn = queue.slice(0, i).some((earlier) => inOneRow(earlier, command));
    if (behindItsOwn || state.held?.(command)) continue;
    if (!inTheWay(command, runs, { ...state, servedAt })) return i;
    // A command that runs alone would never find Safari empty if others kept passing it.
    if (laneOf(command) === "*") return -1;
  }
  return -1;
}

/**
 * What the workers have in their hands, and which session was served when. It has no clock and no
 * timer of its own: every question comes with the time.
 */
export function createLine() {
  /** @type {Map<string, number>} */
  const servedAt = new Map(); // session -> its last turn, the session served longest ago first
  /** @type {Map<string, { count: number, named: boolean, rings: boolean }>} */
  const offers = new Map(); // worker -> what it was promised, when that is more than every worker gets
  /** @type {Map<string, Run>} */
  const runs = new Map(); // command id -> its run
  let lastTurn = 0;
  let beatAt = 0;

  const lanesOf = (worker) => offers.get(worker)?.count || 1;

  // The runs of the other workers do not count: they lost the lease, and nothing is sent to them.
  function runsOf(worker, now) {
    for (const [id, run] of runs) {
      const silent = run.over && now - Math.max(run.at, beatAt) >= NO_BEAT_MS;
      if (silent || now - run.at >= RUN_FORGOTTEN_MS) runs.delete(id);
    }
    return [...runs.values()].filter((run) => run.worker === worker);
  }

  return {
    lanesOf,
    runsOf,
    /** Whether its commands carry the name of the agent, for the pointer on the page. */
    isNamed: (worker) => Boolean(offers.get(worker)?.named),
    /** How long it is left waiting when there is nothing to do. */
    holdOf: (worker) => (offers.get(worker)?.rings ? BELL_HOLD_MS : POLL_HOLD_MS),

    /**
     * What this worker was promised on /connect: how many commands at once, and the agent's name
     * beside each of them. `rings`: the server can ring it. `leader` holds the lease.
     */
    offer(worker, count, { leader = "", named = false, rings = false } = {}) {
      offers.delete(worker);
      if (count > 1 || named || rings) offers.set(worker, { count, named, rings });
      // Safari starts a new worker for every profile whenever it wakes the extension.
      for (const other of offers.keys()) {
        if (offers.size <= 64) break;
        if (other !== leader && other !== worker) offers.delete(other);
      }
    },

    /**
     * Takes the next command for this worker out of the queue, or returns null when none may start.
     * Only a worker that runs several at once is told the command's lane.
     */
    take(queue, worker, { now, atOnce, held, nameOf = (command) => command.type }) {
      const many = lanesOf(worker);
      const running = runsOf(worker, now);
      const next = many > 1
        ? nextAmongLanes(queue, servedAt, running, { lanes: many, atOnce, now, held })
        : nextInLine(queue, servedAt, held);
      if (next < 0) return null;
      const [command] = queue.splice(next, 1);
      const session = sessionOf(command);
      // Drawing the pointer is no call of the agent, so it does not cost the session its turn.
      if (command.type !== "pointer") {
        lastTurn = Math.max(now, lastTurn + 1); // two turns in one millisecond still have an order
        servedAt.delete(session);
        servedAt.set(session, lastTurn);
        if (servedAt.size > 500) servedAt.delete(servedAt.keys().next().value);
      }
      let lane = laneOf(command);
      // It passes a run that may never end. Under the same name the worker would put it behind that one.
      if (running.some((run) => run.lane === lane)) lane = `${lane}~${String(command.id).slice(0, 8)}`;
      runs.set(command.id, { command, as: nameOf(command), at: now, over: false, worker, lane });
      return many > 1 ? { ...command, lane } : command;
    },

    /** The worker answered it. */
    end: (id) => { runs.delete(id); },

    /**
     * Its caller was answered without it. One command at a time, the worker is taken to be free or
     * gone, as before. Side by side the run stays until the worker says that it has ended.
     */
    abandon(id) {
      const run = runs.get(id);
      if (!run) return;
      if (lanesOf(run.worker) > 1) run.over = true;
      else runs.delete(id);
    },

    /** The worker is at work on these commands, or on whatever it has when it does not name them. */
    beat(worker, ids, now) {
      beatAt = now;
      if (!ids) return;
      for (const [id, run] of runs) if (run.worker === worker && run.over && !ids.includes(id)) runs.delete(id);
    },

    /** No worker leads any more, so nothing that was handed out counts. */
    clear: () => runs.clear(),

    /** The run that keeps this command waiting, or null. */
    inTheWay: (command, worker, { now, atOnce }) =>
      inTheWay(command, runsOf(worker, now), { lanes: lanesOf(worker), atOnce, now, servedAt }),

    /** Whether a worker with a command that never ends can still take another one. */
    hasRoom: (worker, now) => lanesOf(worker) > runsOf(worker, now).filter((run) => run.over).length && lanesOf(worker) > 1,
  };
}

// ---------- how long a call waits ----------

/**
 * How much longer a waiting call may wait, in ms. At 0 or below it is answered now. `holder` is the
 * running command in its way; once that one is old, the wait is short.
 *
 * @param {{ since: number, budget: number, holder: { at: number } | null, now: number }} call
 */
export function patience({ since, budget, holder, now }) {
  const end = since + budget;
  return (holder ? Math.min(end, Math.max(since + ANSWER_AFTER_MS, holder.at + HOLDER_OLD_MS)) : end) - now;
}

// ---------- what a call without an answer is told ----------

const secs = (ms) => `${Math.max(1, Math.round(ms / 1000))} s`;
const mins = (ms) => `${Math.round(ms / 60_000)} min`;
// Parts of a tool that are no tool themselves. The agent never asked for them by these names.
const PARTS = new Map([
  ["get_tab_receipt", "question about a tab"], ["get_tab_locus", "question about a tab"],
  ["mark_tab", "mark on a tab"], ["click_open_popup", "click"],
]);
const plain = (type) => PARTS.get(type) ?? String(type).replace(/_/g, " ");
const tool = (type) => (PARTS.has(type) ? `the ${plain(type)}` : `safari_${type}`);
const ABOUT_TABS = new Set([
  "new_tab", "close_tab", "switch_tab", "list_tabs", "get_tab_receipt", "get_tab_locus", "mark_tab", "show_tab", "reload_extension",
]);

/**
 * What to tell a caller whose command got no answer: what happened, whether anything ran, and what
 * to do next.
 *
 * @param {{
 *   type: string, session?: string, reads?: boolean, dispatched: boolean, gone?: boolean, waited: number,
 *   running?: { type: string, session: string, at: number, sameTab?: boolean } | null,
 *   waiting?: number, lanes?: number, pollAgo?: number | null, now?: number,
 * }} call
 *   `gone`: the worker that had the command, or the server it went through, is no longer there.
 *   `waited`: how long the page had it, or how long the call stood in line. `pollAgo`: null when no
 *   extension ever asked for work here, undefined when this process cannot know.
 * @returns {Answer}
 */
export function noAnswer({ type, session = "", reads = false, dispatched, gone = false, waited, running = null, waiting = 0, lanes = 1, pollAgo, now = 0 }) {
  return dispatched
    ? taken({ type, reads, gone, waited })
    : neverStarted({ session, waited, running, waiting, lanes, pollAgo, now });
}

/** @returns {Answer} */
function taken({ type, reads, gone, waited }) {
  const aboutTabs = ABOUT_TABS.has(type);
  const what = type === "evaluate" ? "script" : plain(type);
  if (reads) {
    const happened = gone
      ? `The connection to the Safari extension was lost during ${tool(type)}.`
      : `${aboutTabs ? "The Safari extension" : "The page"} did not answer ${tool(type)} within ${secs(waited)}.`;
    const next = gone || aboutTabs
      ? "If it repeats, run safari_doctor."
      : "If it repeats, the page is stuck: reload it or open it in a new tab.";
    return { code: "MAYBE_RAN", ran: "no", message: `${happened} Nothing changed; reading again is safe. ${next}` };
  }
  const happened = gone
    ? `The connection to the Safari extension was lost during the ${what}.`
    : `${aboutTabs ? "The Safari extension" : "The page"} took the ${what} and did not answer within ${secs(waited)}.`;
  // The late answer names the tab, and the server closes it (index.js). A lost connection brings no answer.
  if (type === "new_tab" && !gone) return { code: "MAYBE_RAN", ran: "maybe", message: `${happened} If the tab still opens, it is closed again. Repeat this call.` };
  const next = type === "reload_extension"
    ? "wait a few seconds, then run safari_doctor."
    : `look at ${aboutTabs ? "safari_list_tabs" : "the page"} before repeating it.`;
  return { code: "MAYBE_RAN", ran: "maybe", message: `${happened} It may have happened: ${next}` };
}

/** @returns {Answer} */
function neverStarted({ session, waited, running, waiting, lanes, pollAgo, now }) {
  const others = waiting > 1 ? ` (${waiting} are waiting)` : "";
  if (running) {
    const held = now - running.at;
    const whose = `${running.session === session ? "your own" : "another session's"} ${plain(running.type)}`;
    if (running.sameTab) {
      return {
        code: "BUSY", ran: "no",
        message: `Nothing ran. ${whose[0].toUpperCase()}${whose.slice(1)} has been running in that tab for ${secs(held)}${others}. ` +
          "Repeat this call; if the tab is still busy, close it with safari_close_tab and open the address again.",
      };
    }
    const rule = lanes > 1 ? `Safari runs at most ${lanes} commands at a time` : "Safari runs one command at a time";
    const why = held > HOLDER_OLD_MS
      ? `${whose} has held ${lanes > 1 ? "its place" : "it"} for ${secs(held)}${others}`
      : `this call did not get its turn within ${secs(waited)}${others}`;
    return { code: "BUSY", ran: "no", message: `Nothing ran. ${rule}, and ${why}. Repeat this call; if it is still busy, do something else for a minute.` };
  }
  if (pollAgo === null) {
    return {
      code: "ASLEEP", ran: "no",
      message: "Nothing ran. The Safari extension has not connected since this server started. If Safari is closed, open it. " +
        "Repeat this call once; if it fails again, run safari_setup: it says the next step.",
    };
  }
  if (pollAgo > LONG_SILENCE_MS) {
    return {
      code: "ASLEEP", ran: "no",
      message: `Nothing ran. The Safari extension has not asked for work for ${mins(pollAgo)}. If Safari is closed, open it. ` +
        "Repeat this call once; if it fails again, run safari_setup: it says the next step.",
    };
  }
  const silent = pollAgo === undefined ? "is not connected right now" : `has not asked for work for ${secs(pollAgo)}`;
  return {
    code: "ASLEEP", ran: "no",
    message: `Nothing ran. The Safari extension ${silent}: Safari puts it to sleep, and it wakes within a minute. ` +
      "Repeat this call once; if it fails again, run safari_doctor.",
  };
}

/**
 * The page answered with nothing where an answer is due. That is a page which was replaced or
 * closed while the command ran in it, so what an action did there cannot be known from here.
 */
export function emptyAnswer({ type, reads = false }) {
  return reads
    ? { code: "MAYBE_RAN", ran: "no", message: `The page gave ${tool(type)} no answer: it is loading, or it moved on in that moment. Nothing changed; call again in a moment.` }
    : { code: "MAYBE_RAN", ran: "maybe", message: `The page took the ${plain(type)} and gave no answer: it may have moved on in that moment. It may have happened: look at the page before repeating it.` };
}

/**
 * The answer was larger than one call can bring back, `most` MB, and is lost. What was asked for has happened, so nobody
 * does it again to get the same answer, and AppleScript, which brings back no more than that either, does not try.
 */
export function tooLargeAnswer({ type, reads = false, most }) {
  const done = type === "evaluate" ? "The script ran" : reads ? `${ABOUT_TABS.has(type) ? "The Safari extension" : "The page"} answered ${tool(type)}` : `The ${plain(type)} was done`;
  const next = type === "evaluate"
    ? "Let the script return less: only the values you need, or one part of a long text, with .slice(0, 1000000)."
    : "Ask for less: one part of the page with a selector, a smaller limit, or only the values you need with safari_evaluate.";
  return { code: "MAYBE_RAN", ran: "yes", message: `${done}, but its answer is larger than ${most} MB, the most that one call brings back, so it is lost. ${next}` };
}

/** What every call is told while the person at the Mac has paused the agents. */
export function pausedAnswer(hold) {
  return { code: "PAUSED_BY_USER", ran: "no", message: pauseText(untilWords(hold)) };
}

/** What ends a call that its caller took back while it waited: the client cancelled it, or the shell it came from is gone. */
export function takenBackAnswer() {
  return { code: "TAKEN_BACK", ran: "no", message: "Nothing ran. This call was taken back before its turn came: send it again if it is still wanted." };
}

/** What a call is told whose command was still in the line when the server ended. */
export function endingAnswer() {
  return { code: "ENDING", ran: "no", message: endingText() };
}

/** The answer as the error a command ends with. `dispatched` is whether a worker took the command. */
export function lineError({ code, ran, message, final }, dispatched = false) {
  return Object.assign(new Error(message), { code, ran, dispatched }, final && { final });
}

/**
 * An error that says only what broke, with the answer in it. Three senders have no codes: a server
 * from before them that holds the bridge port, the steps of a reload, and an extension that did not
 * start a command, because another one holds its tab, because Safari does not let it work on websites
 * or because the person keeps agents out of the site it was for, or that found no page in the tab.
 * Any other error comes back as it is.
 */
export function withAnswer(error, { type, reads = false }) {
  if (error?.ran) return error;
  // A pause takes a command out of the line in its own words. No worker ever had it.
  if (error?.code === "PAUSED_BY_USER") return Object.assign(error, { ran: "no" });
  const text = String(error?.message || error);
  const took = error?.dispatched !== false;
  const timedOut = /^Extension timeout after (\d+)ms/.exec(text);
  if (timedOut) {
    const waited = Number(timedOut[1]);
    // The other server knew what was in the way and did not say. The call stood in line, that much is sure.
    const running = took ? null : { type, session: "", at: 0 };
    return lineError(noAnswer({ type, reads, dispatched: took, waited, running, now: 0 }), took);
  }
  if (/^Extension disconnected/.test(text)) return lineError(noAnswer({ type, reads, dispatched: took, gone: true, waited: 0 }), took);
  if (/^Extension not connected|requires an active HTTP worker/.test(text)) return lineError(noAnswer({ type, dispatched: false, waited: 0 }));
  if (/^Not run: /.test(text)) return lineError({ code: "BUSY", ran: "no", message: text });
  if (/^SITE_ACCESS_NEEDED: /.test(text)) return lineError({ code: "SITE_ACCESS", ran: "no", message: `${text} safari_setup tells when it is done.` });
  if (/^BLOCKED: nothing ran/.test(text)) return lineError({ code: "BLOCKED", ran: "no", message: text });
  const [, noPage, nothing] = /^(PAGE_NOT_OPENED|NO_ANSWER_YET|NO_PAGE): (nothing ran)?/.exec(text) || [];
  if (noPage) return lineError({ code: noPage, ran: nothing ? "no" : "yes", message: text }, took);
  if (/reload is already in progress|reload handoff is unavailable/.test(text)) {
    return lineError({ code: "BUSY", ran: "no", message: "Nothing ran. The Safari extension is already restarting. Wait a few seconds, then run safari_doctor." });
  }
  if (/did not produce a verified reconnect/.test(text)) {
    return lineError({ code: "ASLEEP", ran: "yes", message: "The Safari extension restarted and has not come back yet. Wait a minute, then run safari_doctor." }, true);
  }
  return error;
}

/** Whether an answer says that the tab has no page: Safari could not open it, it has not come yet, or the address gave none. */
export const hasNoPage = (error) => /^(?:PAGE_NOT_OPENED|NO_ANSWER_YET|NO_PAGE)$/.test(error?.code || "");
/**
 * Whether an answer is the last word, so that nobody tries the same thing through AppleScript: the person
 * stopped it, the server ends, what it was to come after is not there yet, or the tab has no page, for AppleScript either.
 */
export const isFinal = (error) => Boolean(error?.final) || hasNoPage(error) || /^(?:PAUSED_BY_USER|SITE_ACCESS|BLOCKED|TAKEN_BACK|ENDING)$/.test(error?.code || "");

// ---------- what the log and safari_doctor say ----------

const tenths = (ms) => `${(Math.max(0, ms) / 1000).toFixed(1)} s`;

/**
 * One line for a command that failed. It is built from four values, never from the message: an
 * extension's own words can hold an address, a page's title or a receipt.
 */
export function failureLine({ type, code, waitedMs, ranMs }) {
  const name = /^[a-z_]{1,40}$/.test(type) ? type : "command";
  return `${name} failed (${code || "ERROR"}): waited ${tenths(waitedMs)}, ${ranMs === null ? "never started" : `ran ${tenths(ranMs)}`}`;
}

/**
 * The state of the line, for safari_doctor.
 *
 * @param {{ waiting: number, runs: Run[], lanes: number, pollAgo: number | null, now: number }} state
 */
export function lineReport({ waiting, runs, lanes, pollAgo, now }) {
  const longest = oldest(runs);
  const line = waiting ? `line: ${waiting} waiting, ` : "line: ";
  if (longest) {
    const held = `${plain(longest.as)} for ${secs(now - longest.at)}`;
    if (lanes > 1) return [`${line}${runs.length} of ${lanes} at once running, the longest is ${held}`];
    return [waiting ? `${line}held by ${held}` : `line: nobody waiting, running ${held}`];
  }
  if (!waiting) return ["line: free"];
  return [`${line}${pollAgo === null ? "no extension has asked for work yet" : `the extension last asked for work ${secs(pollAgo)} ago`}`];
}
