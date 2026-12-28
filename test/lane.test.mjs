/**
 * The decisions about the one line to Safari (lane.js): who goes next, how long a call waits, and
 * what it is told when no answer comes. test/line.test.mjs drives the server that acts on them.
 *
 * Run:  node --test test/lane.test.mjs
 */
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  createLine, nextInLine, nextAmongLanes, inTheWay, laneOf, patience, noAnswer, emptyAnswer, tooLargeAnswer, pausedAnswer, lineError, withAnswer, failureLine, lineReport, hasNoPage, isFinal,
  BELL_HOLD_MS, COMPANY_MS, MAX_WAIT_MS, NO_BEAT_MS, POLL_HOLD_MS, RUN_FORGOTTEN_MS, STUCK_AFTER_MS,
} from "../src/lane.js";

// With the last test Node ends this process (--test-force-exit) and drops what its runner has not read
// by then. These tests take milliseconds, and on a busy Mac 36 of the 51 were counted.
/** @type {any} */ (process.stdout)._handle?.setBlocking?.(true);

const cmd = (session, id, { type = "click", receipt } = {}) =>
  ({ id, type, payload: { sessionId: session, ...(receipt ? { receipt } : {}) } });
const run = (command, { at = 0, over = false, as = command.type } = {}) => ({ command, as, at, over });

/** Serves a whole queue, one command at a time, and returns the ids in the order they were served. */
function drain(queue) {
  const servedAt = new Map();
  const out = [];
  let turn = 0;
  while (queue.length) {
    const [command] = queue.splice(nextInLine(queue, servedAt), 1);
    servedAt.set(command.payload.sessionId, ++turn);
    out.push(command.id);
  }
  return out;
}

describe("one command at a time", () => {
  test("a session with many calls does not make the others wait for all of them", () => {
    const queue = [cmd("A", "a1"), cmd("A", "a2"), cmd("A", "a3"), cmd("A", "a4"), cmd("B", "b1"), cmd("C", "c1")];
    assert.deepEqual(drain(queue), ["a1", "b1", "c1", "a2", "a3", "a4"]);
  });

  test("inside a session the order stays", () => {
    assert.deepEqual(drain([cmd("A", "a1"), cmd("B", "b1"), cmd("A", "a2"), cmd("B", "b2")]), ["a1", "b1", "a2", "b2"]);
  });

  test("with one session it is the old queue", () => {
    assert.deepEqual(drain([1, 2, 3].map((id) => cmd("A", id))), [1, 2, 3]);
  });

  test("a session that was served a moment ago lets one that waits longer go first", () => {
    const queue = [cmd("A", "a9"), cmd("B", "b1")];
    assert.equal(nextInLine(queue, new Map([["A", 500], ["B", 100]])), 1);
    assert.equal(nextInLine(queue, new Map([["A", 100], ["B", 500]])), 0);
  });

  test("an empty queue has no next, and a command without a payload is served like any other", () => {
    assert.equal(nextInLine([], new Map()), -1);
    assert.equal(nextInLine([{ id: "x", type: "click" }], new Map()), 0);
  });

  test("the close of a page whose agent is gone goes first, any other close keeps its place", () => {
    const queue = () => [cmd("A", "a1"), cmd("B", "b1"), cmd("A", "close", { type: "close_tab", receipt: "r1" })];
    assert.deepEqual(drain(queue()), ["a1", "b1", "close"]);
    const farewell = queue();
    farewell[2].payload.agentGone = true;
    assert.deepEqual(drain(farewell), ["close", "b1", "a1"]);
  });
});

describe("several commands at once", () => {
  const state = { lanes: 3, now: 5_000 };
  const next = (queue, runs = [], more = {}, servedAt = new Map()) => {
    const at = nextAmongLanes(queue, servedAt, runs, { ...state, ...more });
    return at < 0 ? null : queue[at].id;
  };
  const tab = (session, id, receipt, type) => cmd(session, id, { receipt, type });

  test("the lane is everything for a reload, the camera for a picture, else the tab, else the session", () => {
    assert.equal(laneOf(cmd("A", 1, { type: "reload_extension" })), "*");
    assert.equal(laneOf(tab("A", 1, "r1", "screenshot")), "camera");
    assert.equal(laneOf(tab("A", 1, "r1", "screenshot_element")), "camera");
    assert.equal(laneOf(tab("A", 1, "r1")), "r1");
    assert.equal(laneOf(cmd("A", 1)), "A");
  });

  test("another tab starts beside a running command, the same tab does not", () => {
    const running = [run(tab("A", "a1", "r1"))];
    assert.equal(next([tab("A", "a2", "r1"), tab("B", "b1", "r2")], running), "b1");
    assert.equal(next([tab("A", "a2", "r1")], running), null);
    assert.equal(next([tab("B", "b2", "r1")], running), null, "a tab two sessions share is still one tab");
  });

  test("a click in the tab that is being photographed waits, a second picture waits, a click elsewhere does not", () => {
    const running = [run(tab("A", "a1", "r1", "screenshot"))];
    assert.equal(next([tab("A", "a2", "r1")], running), null);
    assert.equal(next([tab("B", "b1", "r2", "screenshot")], running), null);
    assert.equal(next([tab("B", "b2", "r2")], running), "b2");
  });

  test("a command without a receipt shares with nothing of its own session", () => {
    assert.equal(next([cmd("A", "a2")], [run(tab("A", "a1", "r1"))]), null);
    assert.equal(next([tab("A", "a2", "r1")], [run(cmd("A", "a1"))]), null);
    assert.equal(next([cmd("B", "b1")], [run(cmd("A", "a1"))]), "b1");
    assert.equal(next([cmd("A", "a1"), tab("A", "a2", "r1")]), "a1");
    const waitsForItsOwn = [cmd("A", "a2"), tab("A", "a3", "r3")];
    assert.equal(next(waitsForItsOwn, [run(tab("A", "a1", "r1"))]), null, "a3 came after a2, which must not find its tab changed");
  });

  test("at most three run at once", () => {
    const three = ["A", "B", "C"].map((session, i) => run(tab(session, `x${i}`, `r${i}`)));
    assert.equal(next([tab("D", "d1", "r9")], three), null);
    assert.equal(next([tab("D", "d1", "r9")], three.slice(0, 2)), "d1");
  });

  test("a reload runs alone, and nothing passes it while it waits for that", () => {
    const reload = cmd("A", "reload", { type: "reload_extension" });
    assert.equal(next([reload, tab("B", "b1", "r2")], [run(tab("C", "c1", "r3"))]), null);
    assert.equal(next([reload, tab("B", "b1", "r2")]), "reload");
    assert.equal(next([tab("B", "b1", "r2")], [run(reload)]), null);
  });

  test("the fair order holds between the ones that may start", () => {
    const queue = [tab("A", "a3", "r3"), tab("B", "b1", "r4")];
    assert.equal(next(queue, [], {}, new Map([["A", 4_000], ["B", 1_000]])), "b1");
  });

  test("a session alone may use every lane, and leaves one as soon as another session is around", () => {
    const two = [run(tab("A", "a1", "r1")), run(tab("A", "a2", "r2"))];
    const third = [tab("A", "a3", "r3")];
    assert.equal(next(third, two, {}, new Map([["A", 4_000]])), "a3");
    assert.equal(next(third, two, {}, new Map([["A", 4_000], ["B", 4_500]])), null);
    assert.equal(next(third, two, { now: 4_500 + COMPANY_MS }, new Map([["A", 4_000], ["B", 4_500]])), "a3");
    assert.equal(next([tab("B", "b1", "r9")], two, {}, new Map([["A", 4_000], ["B", 4_500]])), "b1");
  });

  test("a hot Mac gets one command at a time", () => {
    const queue = [tab("B", "b1", "r2")];
    assert.equal(next(queue, [run(tab("A", "a1", "r1"))], { atOnce: 1 }), null);
    assert.equal(next(queue, [], { atOnce: 1 }), "b1");
    assert.equal(next(queue, [run(tab("A", "a1", "r1"), { over: true })], { atOnce: 1 }), "b1", "one nobody waits for does not count");
  });

  test("closing a stuck tab does not wait for the command that is stuck in it", () => {
    const stuck = [run(tab("A", "a1", "r1"))];
    const close = [tab("A", "close", "r1", "close_tab")];
    assert.equal(next(close, stuck, { now: STUCK_AFTER_MS - 1 }), null);
    assert.equal(next(close, stuck, { now: STUCK_AFTER_MS }), "close");
    const full = [...stuck, run(tab("B", "b1", "r2")), run(tab("C", "c1", "r3"))];
    assert.equal(next(close, full, { now: STUCK_AFTER_MS }), "close", "it frees a lane, so it does not need one");
    assert.equal(next([tab("D", "d1", "r4", "close_tab")], full, { now: STUCK_AFTER_MS }), null, "closing another tab does");
  });

  test("closing a page whose agent is gone waits for nothing but a reload", () => {
    const close = tab("A", "close", "r1", "close_tab");
    close.payload.agentGone = true;
    const full = [run(tab("A", "a1", "r1")), run(tab("B", "b1", "r2")), run(tab("C", "c1", "r3"))];
    assert.equal(next([tab("D", "d1", "r4"), close], full), "close");
    assert.equal(next([tab("D", "d1", "r4"), close], full.slice(0, 1), { atOnce: 1 }), "close", "on a hot Mac as well");
    assert.equal(next([close], [run(cmd("B", "reload", { type: "reload_extension" }))]), null);
  });

  test("a command whose caller was already answered keeps its own tab and nothing else", () => {
    const over = [run(tab("A", "a1", "r1"), { over: true })];
    assert.equal(next([tab("A", "a2", "r1")], over), null);
    assert.equal(next([cmd("A", "tabs", { type: "list_tabs" })], over), "tabs");
    assert.equal(next([cmd("A", "reload", { type: "reload_extension" })], over), "reload", "a reload is the way out");
    assert.equal(next([cmd("A", "tabs", { type: "list_tabs" })], [run(cmd("A", "a1", { type: "new_tab" }), { over: true })]), "tabs");
    const camera = [run(tab("A", "a1", "r1", "screenshot"), { over: true })];
    assert.equal(next([tab("B", "b1", "r2", "screenshot")], camera), null, "a picture that never ends still has the camera");
  });

  test("the command to name is the oldest in the way, or the youngest when any free lane would do", () => {
    const runs = [run(tab("A", "a1", "r1"), { at: 1_000 }), run(tab("B", "b1", "r2"), { at: 2_000 }), run(tab("C", "c1", "r3"), { at: 3_000 })];
    assert.equal(inTheWay(tab("D", "d1", "r1"), runs, state).command.id, "a1");
    assert.equal(inTheWay(tab("D", "d1", "r9"), runs, state).command.id, "c1");
    assert.equal(inTheWay(tab("D", "d1", "r9"), runs, { ...state, lanes: 1 }).command.id, "c1", "one at a time: the last one handed out");
    assert.equal(inTheWay(tab("D", "d1", "r9"), [], state), null);
  });
});

describe("what the workers have in their hands", () => {
  const tab = (session, id, receipt, type) => cmd(session, id, { receipt, type });
  const ids = (runs) => runs.map((one) => one.command.id);
  function lineOf(lanes, ...queue) {
    const line = createLine();
    line.offer("w", lanes);
    return { line, queue, take: (now = 0, atOnce) => line.take(queue, "w", { now, atOnce }) };
  }

  test("a worker that offered nothing gets the command as it is, whatever it still has", () => {
    const first = tab("A", "a1", "r1");
    const { line, take } = lineOf(1, first, tab("A", "a2", "r1"), tab("B", "b1", "r2"));
    assert.equal(line.lanesOf("w"), 1);
    assert.equal(take(), first);
    assert.equal(take().id, "b1", "the other session first");
    assert.equal(take().id, "a2");
    assert.equal(take(), null);
    assert.equal(line.inTheWay(cmd("C", "c1"), "w", { now: 0 }).command.id, "a2", "it is on the one it took last");
  });

  test("a worker with lanes is told the lane and gets nothing for a tab that is busy", () => {
    const { line, queue, take } = lineOf(3, tab("A", "a1", "r1"), tab("A", "a2", "r1"), tab("B", "b1", "r2"));
    assert.deepEqual([take(), take(), take()].map((command) => command && [command.id, command.lane]), [["a1", "r1"], ["b1", "r2"], null]);
    assert.deepEqual(queue.map((command) => command.id), ["a2"]);
    line.end("a1");
    assert.equal(take().id, "a2");
  });

  test("one session's turns alternate with another's even within one millisecond", () => {
    const { take } = lineOf(1, cmd("A", "a1"), cmd("A", "a2"), cmd("B", "b1"), cmd("B", "b2"));
    assert.deepEqual([take(7), take(7), take(7), take(7)].map((command) => command.id), ["a1", "b1", "a2", "b2"]);
  });

  test("a caller that was answered frees the line, but not the tab its command still has", () => {
    const { line, queue, take } = lineOf(3, tab("A", "a1", "r1"));
    take();
    line.abandon("a1");
    queue.push(tab("A", "a2", "r1"), tab("B", "b1", "r2"));
    assert.equal(take().id, "b1");
    assert.equal(take(), null);
    line.end("a1"); // its result came after all
    assert.equal(take().id, "a2");

    const old = lineOf(1, tab("A", "a1", "r1"));
    old.take();
    old.line.abandon("a1");
    assert.deepEqual(old.line.runsOf("w", 0), [], "one at a time, the worker is free or gone");
  });

  test("an abandoned run ends when the worker stops naming it, falls silent, or could not run any longer", () => {
    const abandoned = () => {
      const { line, take } = lineOf(3, tab("A", "a1", "r1"));
      take();
      line.abandon("a1");
      return line;
    };
    const named = abandoned();
    named.beat("w", ["a1"], 5_000);
    assert.deepEqual(ids(named.runsOf("w", 5_000)), ["a1"]);
    named.beat("w", null, 6_000);
    assert.deepEqual(ids(named.runsOf("w", 6_000)), ["a1"], "a beat that names nothing says nothing");
    named.beat("w", [], 7_000);
    assert.deepEqual(ids(named.runsOf("w", 7_000)), []);

    const silent = abandoned();
    silent.beat("w", ["a1"], 5_000);
    assert.deepEqual(ids(silent.runsOf("w", 5_000 + NO_BEAT_MS - 1)), ["a1"]);
    assert.deepEqual(ids(silent.runsOf("w", 5_000 + NO_BEAT_MS)), []);

    const endless = abandoned();
    endless.beat("w", ["a1"], RUN_FORGOTTEN_MS);
    assert.deepEqual(ids(endless.runsOf("w", RUN_FORGOTTEN_MS)), []);
  });

  test("a run somebody waits for stays when a beat does not name it: its result may be on the way", () => {
    const { line, take } = lineOf(3, tab("A", "a1", "r1"));
    take();
    line.beat("w", [], 5_000);
    assert.deepEqual(ids(line.runsOf("w", 5_000)), ["a1"]);
  });

  test("a command that passes a stuck one gets a lane name of its own", () => {
    const { line, queue, take } = lineOf(3, cmd("A", "11111111-open", { type: "new_tab" }));
    assert.equal(take().lane, "A");
    line.abandon("11111111-open");
    queue.push(cmd("A", "22222222-list", { type: "list_tabs" }));
    assert.equal(take().lane, "A~22222222");
  });

  test("a new worker starts with nothing in its hands", () => {
    const { line, queue, take } = lineOf(3, tab("A", "a1", "r1"));
    take();
    line.offer("w2", 3, { leader: "w" });
    queue.push(tab("A", "a2", "r1"));
    assert.equal(line.take(queue, "w2", { now: 0 }).id, "a2");
    line.clear();
    assert.deepEqual([line.runsOf("w", 0), line.runsOf("w2", 0)], [[], []]);
  });

  test("only a worker whose every place is taken for good has no room", () => {
    const { line, take } = lineOf(2, tab("A", "a1", "r1"), tab("B", "b1", "r2"));
    take();
    take();
    line.abandon("a1");
    assert.equal(line.hasRoom("w", 0), true);
    line.abandon("b1");
    assert.equal(line.hasRoom("w", 0), false);
    assert.equal(lineOf(1).line.hasRoom("w", 0), false, "one at a time, a command that never ends is a worker that is stuck");
  });

  test("the worker that leads keeps its lanes however many others connect", () => {
    const { line } = lineOf(3);
    for (let i = 0; i < 200; i++) line.offer(`other${i}`, 3, { leader: "w" });
    assert.equal(line.lanesOf("w"), 3);
    assert.equal(line.lanesOf("other0"), 1);
    line.offer("w", 1, { leader: "w" });
    assert.equal(line.lanesOf("w"), 1, "it connected again without them");
  });

  test("a worker is given the agent's name when it asked for it, with lanes or without", () => {
    const line = createLine();
    assert.equal(line.isNamed("w"), false);
    line.offer("w", 1, { named: true });
    assert.deepEqual([line.isNamed("w"), line.lanesOf("w")], [true, 1]);
    line.offer("w", 3);
    assert.deepEqual([line.isNamed("w"), line.lanesOf("w")], [false, 3], "it connected again and did not ask");
  });

  test("drawing the pointer does not cost a session its turn", () => {
    const { take } = lineOf(1, cmd("A", "a1"), cmd("B", "b1"), cmd("A", "point", { type: "pointer" }), cmd("A", "a2"), cmd("B", "b2"));
    assert.deepEqual([take(1), take(2), take(3), take(4), take(5)].map((command) => command.id), ["a1", "b1", "point", "a2", "b2"]);
  });
});

describe("how long a call waits", () => {
  const wait = (call) => patience({ since: 0, budget: 30_000, holder: null, now: 0, ...call });

  test("behind a command older than 20 s the answer comes after 10 s", () => {
    assert.equal(wait({ since: 41_000, now: 41_000, holder: { at: 0 } }), 10_000);
    assert.equal(wait({ since: 41_000, now: 51_000, holder: { at: 0 } }), 0);
  });

  test("a command that grows old while others wait ends their wait as well", () => {
    assert.equal(wait({ since: 5_000, now: 5_000, holder: { at: 0 } }), 15_000);
  });

  test("with nothing in the way, or a line that moves, the whole time is there", () => {
    assert.equal(wait({}), 30_000);
    assert.equal(wait({ now: 25_000, holder: { at: 24_000 } }), 5_000);
    assert.equal(wait({ budget: MAX_WAIT_MS }), 50_000);
  });

  test("an empty poll ends well before the extension's own 90 s and the server's 30 s", () => {
    assert.ok(POLL_HOLD_MS > 5_000 && POLL_HOLD_MS < 30_000);
  });

  test("one that the server can ring gets its empty answer sooner, for as long as it says so", () => {
    const line = createLine();
    assert.equal(line.holdOf("w"), POLL_HOLD_MS, "a worker nobody has met");
    line.offer("w", 1, { rings: true });
    assert.deepEqual([line.holdOf("w"), line.lanesOf("w"), line.isNamed("w")], [BELL_HOLD_MS, 1, false]);
    line.offer("w", 3);
    assert.equal(line.holdOf("w"), POLL_HOLD_MS, "it connected again without its bell");
    assert.ok(BELL_HOLD_MS < 10_000, "or no answer comes between 20 and 30 s after the last event");
  });
});

describe("what a call without an answer is told", () => {
  const base = { type: "click", session: "B", waited: 30_000, waiting: 3, pollAgo: 37_000, now: 41_000 };
  const held = { type: "evaluate", session: "A", at: 0 };

  test("behind another command: who, for how long, and that nothing ran", () => {
    const busy = noAnswer({ ...base, dispatched: false, running: held });
    assert.deepEqual([busy.code, busy.ran], ["BUSY", "no"]);
    assert.equal(busy.message, "Nothing ran. Safari runs one command at a time, and another session's evaluate has held it for 41 s " +
      "(3 are waiting). Repeat this call; if it is still busy, do something else for a minute.");
    assert.match(noAnswer({ ...base, dispatched: false, running: { ...held, session: "B" } }).message, /your own evaluate/);
    assert.doesNotMatch(noAnswer({ ...base, waiting: 1, dispatched: false, running: held }).message, /are waiting/);
  });

  test("in a long line that moves, no single command is blamed", () => {
    const busy = noAnswer({ ...base, waited: 50_000, waiting: 12, dispatched: false, running: { ...held, at: 39_000 } });
    assert.equal(busy.code, "BUSY");
    assert.match(busy.message, /^Nothing ran\. Safari runs one command at a time, and this call did not get its turn within 50 s \(12 are waiting\)\./);
  });

  test("with several at once: the tab that is busy, or all the places taken", () => {
    const sameTab = noAnswer({ ...base, lanes: 3, dispatched: false, running: { ...held, session: "B", sameTab: true } });
    assert.match(sameTab.message, /^Nothing ran\. Your own evaluate has been running in that tab for 41 s \(3 are waiting\)\. .*safari_close_tab/);
    const full = noAnswer({ ...base, lanes: 3, dispatched: false, running: held });
    assert.match(full.message, /^Nothing ran\. Safari runs at most 3 commands at a time, and another session's evaluate has held its place for 41 s/);
  });

  test("the extension sleeps, never came, or cannot be seen from here", () => {
    const asleep = noAnswer({ ...base, dispatched: false });
    assert.deepEqual([asleep.code, asleep.ran], ["ASLEEP", "no"]);
    assert.equal(asleep.message, "Nothing ran. The Safari extension has not asked for work for 37 s: Safari puts it to sleep, and it wakes " +
      "within a minute. Repeat this call once; if it fails again, run safari_doctor.");
    assert.match(noAnswer({ ...base, pollAgo: null, dispatched: false }).message, /^Nothing ran\. .*has not connected since this server started/);
    assert.match(noAnswer({ ...base, pollAgo: undefined, dispatched: false }).message, /^Nothing ran\. .*is not connected right now/);
    const gone = noAnswer({ ...base, pollAgo: 11 * 60_000, dispatched: false });
    assert.deepEqual([gone.code, gone.ran], ["ASLEEP", "no"]);
    assert.match(gone.message, /^Nothing ran\. The Safari extension has not asked for work for 11 min\. If Safari is closed, open it\./);
    assert.doesNotMatch(gone.message, /wakes within a minute/, "it would have, ten times over");
  });

  test("a page that answered with nothing: a read changed nothing, an action may have happened", () => {
    const read = emptyAnswer({ type: "read_page", reads: true });
    assert.deepEqual([read.code, read.ran], ["MAYBE_RAN", "no"]);
    assert.match(read.message, /^The page gave safari_read_page no answer.* Nothing changed; call again in a moment\.$/);
    const action = emptyAnswer({ type: "double_click" });
    assert.deepEqual([action.code, action.ran], ["MAYBE_RAN", "maybe"]);
    assert.match(action.message, /^The page took the double click and gave no answer.* look at the page before repeating it\.$/);
  });

  test("an answer that is larger than one call brings back: it was done, the answer is lost, and how to ask for less", () => {
    const script = tooLargeAnswer({ type: "evaluate", most: 10 });
    assert.deepEqual([script.code, script.ran], ["MAYBE_RAN", "yes"], "nobody does it again to get the same answer");
    assert.match(script.message, /^The script ran, but its answer is larger than 10 MB, .* so it is lost\. Let the script return less: /);
    const read = tooLargeAnswer({ type: "get_indexed_db", reads: true, most: 10 });
    assert.equal(read.ran, "yes");
    assert.match(read.message, /^The page answered safari_get_indexed_db, but its answer is larger .* Ask for less: one part of the page with a selector, /);
    assert.match(tooLargeAnswer({ type: "list_tabs", reads: true, most: 10 }).message, /^The Safari extension answered safari_list_tabs, but /);
  });

  test("the page took it and never answered: an action may have happened, a read changed nothing", () => {
    const action = noAnswer({ ...base, dispatched: true });
    assert.deepEqual([action.code, action.ran], ["MAYBE_RAN", "maybe"]);
    assert.equal(action.message, "The page took the click and did not answer within 30 s. It may have happened: look at the page before repeating it.");
    const read = noAnswer({ ...base, type: "read_page", reads: true, dispatched: true });
    assert.deepEqual([read.code, read.ran], ["MAYBE_RAN", "no"]);
    assert.match(read.message, /Nothing changed; reading again is safe\. If it repeats, the page is stuck: reload it or open it in a new tab\.$/);
  });

  test("a command about tabs is checked in the list of tabs, not in a page", () => {
    assert.match(noAnswer({ ...base, type: "new_tab", dispatched: true }).message, /^The Safari extension took the new tab .*If the tab still opens, it is closed again\. Repeat this call\.$/);
    assert.match(noAnswer({ ...base, type: "new_tab", dispatched: true, gone: true }).message, /lost during the new tab\. .*look at safari_list_tabs before/, "then no answer comes that names it");
    assert.match(noAnswer({ ...base, type: "reload_extension", dispatched: true }).message, /wait a few seconds, then run safari_doctor/);
    // Some commands are only a part of a tool. An agent has never heard their names.
    assert.match(noAnswer({ ...base, type: "get_tab_receipt", reads: true, dispatched: true }).message, /^The Safari extension did not answer the question about a tab within/);
    assert.match(noAnswer({ ...base, type: "click_open_popup", dispatched: true }).message, /^The page took the click and did not answer/);
    assert.doesNotMatch(noAnswer({ ...base, type: "list_tabs", reads: true, dispatched: true }).message, /the page/);
  });

  test("a worker that is gone is named instead of a time", () => {
    const gone = noAnswer({ ...base, dispatched: true, gone: true });
    assert.deepEqual([gone.code, gone.ran], ["MAYBE_RAN", "maybe"]);
    assert.match(gone.message, /^The connection to the Safari extension was lost during the click\. It may have happened/);
    assert.equal(noAnswer({ ...base, type: "snapshot", reads: true, dispatched: true, gone: true }).ran, "no");
  });

  test("a pause gives the hour it ends, or says that a person ends it", () => {
    const at = new Date(2026, 11, 22, 14, 30).getTime();
    const paused = pausedAnswer({ by: "user", until: at });
    assert.deepEqual([paused.code, paused.ran], ["PAUSED_BY_USER", "no"]);
    assert.equal(paused.message, "PAUSED_BY_USER until 14:30. The user paused browser agents; nothing was done. Do not retry, do not use another way " +
      "into the browser, and do not resume it yourself. Continue with work that needs no browser, or tell the user and stop.");
    assert.match(pausedAnswer({ by: "focus", until: null }).message, /^PAUSED_BY_USER until the user resumes\. /);
  });

  test("the error carries the code, whether it ran and whether a worker took it", () => {
    const error = lineError(noAnswer({ ...base, dispatched: true }), true);
    assert.ok(error instanceof Error);
    assert.deepEqual([error.code, error.ran, error.dispatched], ["MAYBE_RAN", "maybe", true]);
    assert.equal(lineError(noAnswer({ ...base, dispatched: false })).dispatched, false);
  });
});

describe("errors that come without a code", () => {
  const plain = (message, dispatched) => Object.assign(new Error(message), dispatched === undefined ? {} : { dispatched });
  const answered = (error, call = { type: "click" }) => { const { code, ran, dispatched } = withAnswer(error, call); return [code, ran, dispatched]; };

  test("a timeout of an older server says whether the command had left the line", () => {
    assert.deepEqual(answered(plain("Extension timeout after 30000ms", false)), ["BUSY", "no", false]);
    assert.deepEqual(answered(plain("Extension timeout after 30000ms", true)), ["MAYBE_RAN", "maybe", true]);
    assert.deepEqual(answered(plain("Extension timeout after 30000ms")), ["MAYBE_RAN", "maybe", true], "unknown is not nothing");
    assert.match(withAnswer(plain("Extension timeout after 30000ms", false), { type: "click" }).message, /did not get its turn within 30 s/);
  });

  test("a lost connection does too", () => {
    assert.deepEqual(answered(plain("Extension disconnected: HTTP poll timeout", true)), ["MAYBE_RAN", "maybe", true]);
    assert.deepEqual(answered(plain("Extension not connected", false)), ["ASLEEP", "no", false]);
    assert.deepEqual(answered(plain("Extension disconnected: HTTP poll timeout", true), { type: "snapshot", reads: true }), ["MAYBE_RAN", "no", true]);
  });

  test("the steps of a reload", () => {
    assert.deepEqual(answered(new Error("Extension reload requires an active HTTP worker")), ["ASLEEP", "no", false]);
    assert.deepEqual(answered(new Error("Extension reload is already in progress")), ["BUSY", "no", false]);
    assert.deepEqual(answered(new Error("Extension reload did not produce a verified reconnect within 30000ms")), ["ASLEEP", "yes", true]);
  });

  test("a command the extension gave back did not run", () => {
    const given = withAnswer(new Error("Not run: this command comes after \"evaluate\"."), { type: "click" });
    assert.deepEqual([given.code, given.ran, given.dispatched], ["BUSY", "no", false]);
    assert.match(given.message, /^Not run: this command comes after/);
  });

  test("websites the person has not allowed yet: nothing ran, and where to wait for them", () => {
    const words = "SITE_ACCESS_NEEDED: click did not start, because Safari does not let Safari MCP work on websites.";
    const kept = withAnswer(new Error(words), { type: "click" });
    assert.deepEqual([kept.code, kept.ran, kept.dispatched], ["SITE_ACCESS", "no", false]);
    assert.equal(kept.message, `${words} safari_setup tells when it is done.`);
    const quoted = new Error(`the page says "${words}"`);
    assert.equal(withAnswer(quoted, { type: "click" }), quoted);
  });

  test("a tab without a page: which it is, whether anything ran, and that nobody has to try another way", () => {
    for (const [words, code, ran] of [
      ["PAGE_NOT_OPENED: Safari could not open http://127.0.0.1:1/ and shows a page of its own there.", "PAGE_NOT_OPENED", "yes"],
      ["NO_ANSWER_YET: nothing ran. No page has come from https://slow.test yet.", "NO_ANSWER_YET", "no"],
      ["NO_ANSWER_YET: the tab was sent to https://slow.test/, and no page has come from there yet.", "NO_ANSWER_YET", "yes"],
      ["NO_PAGE: nothing ran. This tab is blank. Give it an address with safari_navigate.", "NO_PAGE", "no"],
      ["NO_PAGE: the tab left its page while this was at work, and shows none now.", "NO_PAGE", "yes"],
    ]) {
      const kept = withAnswer(new Error(words), { type: "read_page" });
      assert.deepEqual([kept.code, kept.ran, kept.message, isFinal(kept), hasNoPage(kept)], [code, ran, words, true, true]);
      const quoted = new Error(`the page says "${words}"`);
      assert.equal(withAnswer(quoted, { type: "read_page" }), quoted);
    }
    for (const code of ["PAUSED_BY_USER", "SITE_ACCESS", "BLOCKED", "TAKEN_BACK", "ENDING"]) assert.deepEqual([isFinal({ code }), hasNoPage({ code })], [true, false], code);
    for (const error of [{ code: "BUSY" }, { code: "ASLEEP" }, {}, undefined]) assert.deepEqual([isFinal(error), hasNoPage(error)], [false, false]);
  });

  test("a pause keeps its own words, and nothing ran", () => {
    const paused = Object.assign(new Error("PAUSED_BY_USER until 14:30. The user paused browser agents; nothing was done."), { code: "PAUSED_BY_USER", dispatched: false });
    assert.equal(withAnswer(paused, { type: "click" }), paused);
    assert.deepEqual([paused.ran, paused.dispatched], ["no", false]);
  });

  test("anything else, and an error that has its code, comes back as it is", () => {
    const other = new Error("Tab safety: refusing");
    assert.equal(withAnswer(other, { type: "click" }), other);
    const coded = lineError(pausedAnswer({ until: null }));
    assert.equal(withAnswer(coded, { type: "click" }), coded);
  });
});

describe("the log and safari_doctor", () => {
  test("a failed command is one line: what, how it ended, how long it waited and ran", () => {
    assert.equal(failureLine({ type: "click", code: "MAYBE_RAN", waitedMs: 2_140, ranMs: 30_000 }), "click failed (MAYBE_RAN): waited 2.1 s, ran 30.0 s");
    assert.equal(failureLine({ type: "new_tab", code: "BUSY", waitedMs: 10_000, ranMs: null }), "new_tab failed (BUSY): waited 10.0 s, never started");
    assert.equal(failureLine({ type: "https://example.com/?q=1", code: undefined, waitedMs: 0, ranMs: 0 }), "command failed (ERROR): waited 0.0 s, ran 0.0 s");
  });

  test("the doctor's line", () => {
    const state = { waiting: 0, runs: [], lanes: 1, pollAgo: 2_000, now: 41_000 };
    const held = run(cmd("A", "a1", { type: "evaluate" }));
    assert.deepEqual(lineReport(state), ["line: free"]);
    assert.deepEqual(lineReport({ ...state, waiting: 3, runs: [held] }), ["line: 3 waiting, held by evaluate for 41 s"]);
    assert.deepEqual(lineReport({ ...state, runs: [held] }), ["line: nobody waiting, running evaluate for 41 s"]);
    assert.deepEqual(lineReport({ ...state, waiting: 1, pollAgo: 37_000 }), ["line: 1 waiting, the extension last asked for work 37 s ago"]);
    assert.deepEqual(lineReport({ ...state, waiting: 1, pollAgo: null }), ["line: 1 waiting, no extension has asked for work yet"]);
    assert.deepEqual(lineReport({ ...state, waiting: 2, lanes: 3, runs: [held, run(cmd("B", "b1"), { at: 40_000 })] }),
      ["line: 2 waiting, 2 of 3 at once running, the longest is evaluate for 41 s"]);
  });
});
