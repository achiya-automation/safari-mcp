// What the person is told while they look elsewhere (notices.js): which notices there are at a moment, and when the
// app that shows them is started. Only a clock is needed. How the server feeds it is in control.test.mjs.
import test from "node:test";
import assert from "node:assert/strict";
import { createNoticeApp, createNotices, NOTIFY } from "../src/notices.js";

const S = 1000;
const MIN = 60 * S;
const START = 1_766_400_000_000;

function world() {
  /** @type {any} */
  const w = { t: START, notify: "needs", asks: [], trouble: null };
  w.notices = createNotices({ now: () => w.t });
  w.look = () => w.notices.look(w);
  w.list = () => w.look().list;
  w.ended = (job = {}) => w.notices.ended({ agent: "Claude", task: "Checking prices", host: "shop.example", answered: true, tookMs: 5 * S, ...job }, w.notify);
  return w;
}
const question = { id: "a1b2", agent: "Claude", what: "The code from your phone", host: "clinic.example", since: START };

test("the person is told of what needs them unless they chose otherwise", () => {
  assert.deepEqual(NOTIFY, ["needs", "all", "off"]);
});

test("a question becomes a notice when it is still open after three seconds, and leaves with its answer", () => {
  const w = world();
  w.asks = [question];
  assert.deepEqual(w.look(), { list: [], next: START + 3 * S });
  w.t += 3 * S;
  const notice = { id: "a1b2", kind: "ask", agent: "Claude", what: "The code from your phone", host: "clinic.example", since: START };
  assert.deepEqual(w.look(), { list: [notice], next: Infinity });
  w.t += 20 * MIN;
  assert.deepEqual(w.list(), [notice], "the same one for as long as it is open, so the app shows it once");
  w.asks = [];
  assert.deepEqual(w.list(), []);
});

test("a question about the page in front of the person waits half a minute", () => {
  const w = world();
  w.asks = [{ ...question, seen: true }];
  w.t += 29 * S;
  assert.deepEqual(w.look(), { list: [], next: START + 30 * S });
  w.t += 1 * S;
  assert.equal(w.list().length, 1);
});

test("trouble is told after a call waited twenty seconds, stays until Safari is back, and comes once in fifteen minutes", () => {
  const w = world();
  w.trouble = { since: START, waiting: null };
  w.t += 10 * MIN;
  assert.deepEqual(w.look(), { list: [], next: Infinity }, "nobody waits");
  w.trouble.waiting = { since: w.t, agent: "Claude" };
  assert.deepEqual(w.look(), { list: [], next: w.t + 20 * S });
  w.t += 20 * S;
  const [notice] = w.list();
  assert.deepEqual({ ...notice, id: "" }, { id: "", kind: "trouble", agent: "Claude", what: null, host: null, since: START });
  w.trouble.waiting = null;
  w.t += 5 * MIN;
  assert.deepEqual(w.list(), [notice], "the call gave up, and Safari is still not there");
  w.trouble = null;
  assert.deepEqual(w.list(), [], "it is back");

  // Gone again, ten minutes after the person was told.
  w.t += 5 * MIN;
  w.trouble = { since: w.t, waiting: { since: w.t, agent: "Claude" } };
  w.t += MIN;
  assert.deepEqual(w.look(), { list: [], next: START + 10 * MIN + 20 * S + 15 * MIN });
  w.t = w.look().next;
  const [later] = w.list();
  assert.equal(later.kind, "trouble");
  assert.notEqual(later.id, notice.id);
});

test("a finished job is told to a person who answered a question in it, and to one who wants to hear of every long one", () => {
  const w = world();
  w.ended({ answered: false, tookMs: 10 * MIN });
  assert.deepEqual(w.list(), [], "nobody waits for it");
  w.ended({ task: null });
  assert.deepEqual(w.list(), [], "and one without words says nothing");
  w.ended();
  const [notice] = w.list();
  assert.deepEqual({ ...notice, id: "" }, { id: "", kind: "done", agent: "Claude", what: "Checking prices", host: "shop.example", since: START });
  assert.equal(w.look().next, START + 2 * MIN);
  w.t += 2 * MIN;
  assert.deepEqual(w.look(), { list: [], next: Infinity });

  w.notify = "all";
  w.ended({ answered: false, tookMs: 59 * S });
  assert.deepEqual(w.list(), []);
  w.ended({ answered: false, tookMs: 60 * S });
  assert.equal(w.list().length, 1);
});

test("several jobs that end together are one notice, which stays the same one", () => {
  const w = world();
  w.ended();
  const [first] = w.list();
  assert.equal("more" in first, false);
  w.t += 4 * S;
  w.ended({ task: "Reading the news" });
  w.t += 4 * S;
  w.ended({ task: "Booking a table" });
  assert.deepEqual(w.list(), [{ ...first, more: 2 }]);
  w.t += 3 * S;
  w.ended({ task: "Writing it down" });
  assert.deepEqual(w.list().map((notice) => [notice.what, notice.more]), [["Checking prices", 2], ["Writing it down", undefined]]);
});

test("off: the list is empty, and what ended meanwhile is not told later", () => {
  const w = world();
  w.ended();
  Object.assign(w, { notify: "off", asks: [question], trouble: { since: START, waiting: { since: START, agent: null } } });
  w.t += MIN;
  assert.deepEqual(w.look(), { list: [], next: Infinity });
  w.ended();
  Object.assign(w, { notify: "needs", asks: [], trouble: null });
  assert.deepEqual(w.list(), []);
});

// ---------- the app ----------

function appWorld() {
  /** @type {any} */
  const w = { t: START, starts: 0 };
  w.app = createNoticeApp({ now: () => w.t, start: () => { w.starts += 1; } });
  w.call = (...ids) => w.app.call(ids.map((id) => ({ id, since: START })));
  return w;
}

test("the app is started once for a notice, and again only for a new one", () => {
  const w = appWorld();
  assert.equal(w.call(), Infinity);
  assert.equal(w.starts, 0, "nothing to tell");
  assert.equal(w.call("a1"), Infinity);
  w.t += MIN;
  w.call("a1");
  assert.equal(w.starts, 1);
  w.call("a1", "d2");
  assert.equal(w.starts, 2);
  w.t += 2 * S;
  assert.equal(w.call("a1", "d2", "d3"), w.t + 3 * S, "at most once in five seconds");
  assert.equal(w.starts, 2);
  w.t += 3 * S;
  assert.equal(w.call("a1", "d2", "d3"), Infinity);
  assert.equal(w.starts, 3);
});

test("an app that is there is not started: it watches, or did three seconds ago", () => {
  const w = appWorld();
  const left = w.app.watches();
  assert.equal(w.call("a1"), Infinity);
  left();
  left();
  assert.equal(w.call("a1"), w.t + 3 * S, "it comes back at once when it is still there");
  w.t += 2 * S;
  w.app.told([{ id: "a1", since: START }]);
  w.t += MIN;
  assert.equal(w.call("a1"), Infinity);
  assert.equal(w.starts, 0, "it came back and heard of it");
  w.app.told([]);
  assert.equal(w.call("a1", "d2"), w.t + 3 * S);
  w.t += 3 * S;
  w.call("a1", "d2");
  assert.equal(w.starts, 1, "it had left");
});

test("a notice that left before the app had to be started starts nothing", () => {
  const w = appWorld();
  w.app.told([]);
  const again = w.call("a1");
  assert.equal(again, w.t + 3 * S);
  w.t = again;
  assert.equal(w.call(), Infinity);
  assert.equal(w.starts, 0);
});
