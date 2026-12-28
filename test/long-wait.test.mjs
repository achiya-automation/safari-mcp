/**
 * A wait for something on a page, made of short ones (long-wait.js). How the server's line treats them is tested in
 * test/line.test.mjs.
 *
 * Run:  node --test test/long-wait.test.mjs
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { lineError, pausedAnswer, takenBackAnswer } from "../src/lane.js";
import { PIECE_MS, PROXIED_PIECE_MS, staysBehind, waitInPieces } from "../src/long-wait.js";
import { pageLab } from "./page-lab.mjs";
import { fakeExtension, fakeMac, freePort, serverCopy, startServer } from "./server-lab.mjs";

const WANTED = { selector: "#x", receipt: "r_1", sessionId: "A" };
const NOT_THERE = Symbol("the page was asked for the whole piece, and it was not there");
const busy = (dispatched = false) => lineError({ code: "BUSY", ran: "no", message: "Nothing ran. Your own evaluate has been running in that tab for 23 s." }, dispatched);

/**
 * One wait of `timeout` ms. `page(ms, piece)` says what comes of a piece that is sent `ms` after the call: NOT_THERE, an
 * answer, an error to throw, or { inLine, then } when it waits for its turn first.
 *
 * @param {number | undefined} timeout
 * @param {(ms: number, piece: number) => any} page
 * @param {{ call?: import("../src/long-wait.js").Call, piece?: number }} [how]
 */
function world(timeout, page, { call = {}, piece = PIECE_MS } = {}) {
  let ms = 0;
  const sent = [];
  const answer = waitInPieces({
    payload: { ...WANTED, ...(timeout === undefined ? {} : { timeout }) }, call, piece: () => piece, now: () => 1_000_000 + ms,
    async send(payload, its) {
      sent.push({ at: ms, timeout: payload.timeout, waited: its.waited || 0, call: its });
      let what = page(ms, sent.length);
      if (what?.inLine) {
        ms += what.inLine;
        if (!(what.then instanceof Error)) its.waited = (its.waited || 0) + what.inLine;
        what = what.then;
      }
      if (what instanceof Error) throw what;
      if (what !== NOT_THERE) return what;
      ms += payload.timeout;
      return `TIMEOUT after ${payload.timeout}ms waiting for selector: #x`;
    },
    async sleep(pause) { ms += pause; },
  });
  return { answer, sent, call, took: () => ms, pieces: () => sent.map((one) => one.timeout) };
}

test("a short wait goes to the page as it came", async () => {
  for (const timeout of [1, 3000, PIECE_MS]) {
    const w = world(timeout, () => NOT_THERE);
    assert.equal(await w.answer, `TIMEOUT after ${timeout}ms waiting for selector: #x`);
    assert.deepEqual(w.pieces(), [timeout]);
    assert.equal(w.sent[0].call, w.call);
  }
});

test("a long one goes in pieces until its time is over, and answers once with the time it took", async () => {
  const w = world(12_000, () => NOT_THERE);
  assert.equal(await w.answer, "TIMEOUT after 12000ms waiting for selector: #x");
  assert.deepEqual(w.pieces(), [5000, 5000, 2000]);
  // One that names no time takes ten seconds, as in the extension.
  const usual = world(undefined, () => NOT_THERE);
  assert.equal(await usual.answer, "TIMEOUT after 10000ms waiting for selector: #x");
  assert.deepEqual(usual.pieces(), [5000, 5000]);
});

test("what it waits for ends it", async () => {
  const w = world(60_000, (ms) => (ms < 20_000 ? NOT_THERE : "Found: #x"));
  assert.equal(await w.answer, "Found: #x");
  assert.equal(w.took(), 20_000);
});

test("its time begins when the page has it, and each piece may wait for its turn as long as a call may", async () => {
  const w = world(12_000, (_ms, piece) => (piece < 3 ? { inLine: 3000, then: NOT_THERE } : NOT_THERE), { call: { waited: 4000 } });
  assert.equal(await w.answer, "TIMEOUT after 13000ms waiting for selector: #x"); // 5 s, 3 s in the line, 5 s
  assert.deepEqual(w.sent.map(({ timeout, waited }) => [timeout, waited]), [[5000, 4000], [5000, 0]]);
  assert.equal(w.call.waited, 7000, "what the first one waited is what the call waited");
});

test("it looks once more when its time is nearly over", async () => {
  const w = world(12_000, (_ms, piece) => (piece === 2 ? { inLine: 1950, then: NOT_THERE } : NOT_THERE));
  assert.equal(await w.answer, "TIMEOUT after 12150ms waiting for selector: #x");
  assert.deepEqual(w.pieces(), [5000, 5000, 200]);
});

test("a call that never had its turn is told so, like any other", async () => {
  const w = world(60_000, () => ({ inLine: 19_000, then: busy() }));
  await assert.rejects(w.answer, /^Error: Nothing ran\. Your own evaluate/);
  assert.equal(w.sent.length, 1);
});

for (const [what, error] of [
  ["another command has the tab", busy()],
  ["the answer got lost", lineError({ code: "MAYBE_RAN", ran: "no", message: "The connection to the Safari extension was lost during safari_wait_for." }, true)],
  ["the page is busy", new Error("execInTab failed: injection stalled in both MAIN and ISOLATED worlds (the page is not answering)")],
  ["the site has not answered", new Error("NO_ANSWER_YET: nothing ran. No page has come from https://example.com yet.")],
]) {
  test(`it goes on while there is time, although ${what} for a while`, async () => {
    const w = world(30_000, (ms, piece) => (piece === 2 ? { inLine: 9000, then: error } : ms < 20_000 ? NOT_THERE : "Found: #x"));
    assert.equal(await w.answer, "Found: #x");
    assert.equal(w.took(), 20_000); // 5 s on the page, 9 s for nothing, a second's pause, and 5 s on the page again
  });

  test(`at the end it says that it was not there, and that the last look failed because ${what}`, async () => {
    const w = world(20_000, (_ms, piece) => (piece === 1 ? NOT_THERE : { inLine: 9000, then: error }));
    assert.equal(await w.answer, `TIMEOUT after 24000ms waiting for selector: #x. The last look got no answer: ${error.message}`);
  });
}

test("a page that never answered is told as that, once the time is over", async () => {
  const stuck = new Error("execInTab failed (the page is not answering)");
  const w = world(20_000, () => ({ inLine: 15_000, then: stuck }));
  await assert.rejects(w.answer, stuck);
  assert.equal(w.took(), 31_000);
});

for (const [what, error] of [
  ["a pause", lineError(pausedAnswer({ until: null }))],
  ["its caller", lineError(takenBackAnswer())],
  ["a tab that moved on", Object.assign(new Error("Tab safety: receipt is not valid for this origin"), { dispatched: true })],
  ["a selector that is none", new Error("'##' is not a valid selector")],
  ["the end of Safari", lineError({ code: "MAYBE_RAN", ran: "no", message: "Safari was closed in the middle of this command, which changes nothing." }, true)],
]) {
  test(`${what} ends it at once`, async () => {
    const w = world(60_000, (_ms, piece) => (piece < 3 ? NOT_THERE : error));
    await assert.rejects(w.answer, error);
    assert.equal(w.took(), 10_000);
  });
}

test("sent again for a tab that moved on, it takes the time that is left", async () => {
  const moved = new Error("Tab safety: receipt is not valid for this origin");
  const call = {};
  const first = world(20_000, (_ms, piece) => (piece < 3 ? NOT_THERE : moved), { call });
  await assert.rejects(first.answer, moved);
  const again = world(20_000, () => NOT_THERE, { call }); // its clock starts at the same moment: 20 s are left of 20
  assert.equal(await again.answer, "TIMEOUT after 20000ms waiting for selector: #x");
  call.wait.began -= 14_000;
  const later = world(20_000, () => NOT_THERE, { call });
  assert.equal(await later.answer, "TIMEOUT after 20000ms waiting for selector: #x");
  assert.deepEqual(later.pieces(), [5000, 1000]);
});

test("another server gets longer pieces, which it cuts itself", async () => {
  const w = world(250_000, () => NOT_THERE, { piece: PROXIED_PIECE_MS });
  assert.equal(await w.answer, "TIMEOUT after 250000ms waiting for selector: #x");
  assert.deepEqual(w.pieces(), [100_000, 100_000, 50_000]);
});

test("a call that was sent together with a wait stays behind it, however old the wait is", () => {
  const wait = { since: 5000, began: 7000, notYet: "" };
  assert.equal(staysBehind(wait, 5200), true);
  assert.equal(staysBehind(wait, 4999), true, "both waited for the extension, and their clocks were read a moment apart");
  assert.equal(staysBehind(wait, 8000), false, "it came later, and has its turn between two pieces");
  assert.equal(staysBehind({ ...wait, began: 0 }, 5200), false, "a wait that has not begun is before it in the line, or never will be");
  assert.equal(staysBehind(undefined, 5200), false);
});

test("without the extension a pause, or its caller, ends a wait at its next look as well", async () => {
  const { tools } = pageLab("<p>Saving</p>", ["waitFor", "setPauseCheck"]);
  let looks = 0;
  await tools.setPauseCheck(async () => { if (++looks === 4) throw new Error("paused"); });
  await assert.rejects(tools.waitFor({ selector: "#x", timeout: 2000 }), /^Error: paused$/);
});

// An agent sends a wait and the click that depends on it in one go. Its own server reads both at once and works on them
// side by side, so one step more on the way of the wait is enough for the click to pass it.
test("sent in one go with a click, a wait goes to the page first", { timeout: 60_000 }, async (t) => {
  const mac = fakeMac(t);
  mac.installApp();
  const port = await freePort();
  const server = await startServer(t, mac, { port, cwd: serverCopy(t, mac), env: { SAFARI_MCP_EXTENSION_ONLY: "1" } });
  let commands = [];
  const extension = fakeExtension({
    port, key: mac.secret(".safari-mcp-bridge-token"),
    run: ({ type, payload }) => {
      commands.push(type);
      return { result: type === "new_tab" ? { tabIndex: 2, url: payload.url, receipt: "r_1" } : `${type} done` };
    },
  });
  t.after(() => extension.stop());
  assert.equal(await extension.connect(), 200);
  await server.call("safari_new_tab", { url: "https://example.com/" });
  const { stdin } = server.client.transport._process;
  for (const timeout of [3000, 60_000]) {
    commands = [];
    stdin.cork(); // both lines leave in one write
    const both = [server.call("safari_wait_for", { text: "Saved", timeout }), server.call("safari_click", { selector: "#next" })];
    stdin.uncork();
    assert.deepEqual((await Promise.all(both)).map(({ content }) => content[0].text), ["wait_for done", "click done"]);
    assert.deepEqual(commands, ["wait_for", "click"], `a wait of ${timeout} ms`);
  }
});
