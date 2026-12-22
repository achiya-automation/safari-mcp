/**
 * The line to Safari from end to end: this checkout's server, called over HTTP by several sessions,
 * with a worker that does only what the test tells it to. The decisions themselves are tested in
 * test/lane.test.mjs. The server's clock runs 20 times as fast, so all times here are its seconds.
 *
 * Both servers listen on free ports (SAFARI_MCP_BRIDGE_PORT, SAFARI_MCP_BRIDGE_WS_PORT), and
 * nothing here reaches the Safari of whoever runs the tests: see test/line-lab.mjs.
 *
 * Run:  node --test test/line.test.mjs
 */
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { sleep, startServer } from "./line-lab.mjs";

/** A server with one worker connected to it, as every test here needs. */
async function ready(t, options = {}) {
  const server = await startServer(t, options);
  const worker = server.worker(options);
  const hello = await worker.connect();
  assert.equal(hello.code, 200);
  return { server, worker, hello };
}
const about = (seconds, took, slack = 3) => assert.ok(took >= seconds - 0.5 && took <= seconds + slack, `${took.toFixed(1)} s, expected about ${seconds}`);

describe("whose turn it is", () => {
  test("a session that sends many commands does not hold up the others", async (t) => {
    const { server, worker } = await ready(t);
    const flood = ["a1", "a2", "a3", "a4", "a5"].map((ref) => server.send("A", "click", { ref }));
    await sleep(100); // all five are in the line before anyone else comes
    const others = [server.send("B", "snapshot", { ref: "b1" }), server.send("C", "snapshot", { ref: "c1" })];
    await sleep(100);
    const served = [];
    for (let i = 0; i < 7; i++) {
      const command = await worker.take();
      served.push(command.payload.ref);
      await worker.answer(command);
    }
    // Before, "b1" and "c1" were sixth and seventh.
    assert.deepEqual(served, ["a1", "b1", "c1", "a2", "a3", "a4", "a5"]);
    for (const reply of await Promise.all([...flood, ...others])) assert.equal(reply.result, "done");
  });

  test("the time a command may run starts when the worker takes it, not when it was sent", async (t) => {
    const { server, worker } = await ready(t);
    const first = server.send("A", "read_page");
    const running = await worker.take();
    const second = server.send("B", "click");
    await server.secs(14);
    await worker.answer(running);
    const late = await worker.take();
    // 14 s in the line and 24 s in the page: 38 s after it was sent, and only 24 s of its own 30.
    await server.secs(24);
    assert.equal((await worker.answer(late)).code, 200);
    assert.equal((await second).result, "done");
    assert.equal((await first).result, "done");
  });
});

describe("a call that gets no answer is told why, and whether anything ran", () => {
  test("behind a command that holds Safari it is answered after 10 s, with nothing run", async (t) => {
    const { server, worker } = await ready(t);
    const slow = server.send("A", "evaluate", { script: "secret()" });
    const running = await worker.take();
    // The page works, and the extension says every 5 s that it does.
    const beat = setInterval(() => worker.beat().catch(() => {}), 5000 / 20);
    t.after(() => clearInterval(beat));
    await server.secs(21);
    const [click, other] = await Promise.all([server.send("B", "click"), server.send("C", "read_page")]);
    for (const reply of [click, other]) {
      about(10, reply.took);
      assert.deepEqual([reply.code, reply.ran, reply.dispatched], ["BUSY", "no", false]);
      assert.match(reply.error, /^Nothing ran\. Safari runs one command at a time, and another session's evaluate has held it for 3\d s \(2 are waiting\)\. Repeat this call/);
      assert.doesNotMatch(reply.error, /secret/);
    }
    // They left the line: when the page is free again, the worker does not get them.
    await worker.answer(running, "finished");
    assert.equal((await slow).result, "finished", "the long command itself was not disturbed");
    assert.equal((await worker.poll()).code, 204);
  });

  test("a page that takes a command and never answers: a click may have happened, a read changed nothing", async (t) => {
    const { server, worker } = await ready(t);
    for (const [type, ran] of [["click", "maybe"], ["read_page", "no"]]) {
      const reply = server.send("A", type, { ref: "0_1" });
      await worker.take();
      const { code, ran: did, dispatched, error, took } = await reply;
      about(30, took);
      assert.deepEqual([code, did, dispatched], ["MAYBE_RAN", ran, true]);
      assert.match(error, ran === "maybe" ? /^The page took the click and did not answer within 30 s\. It may have happened: look at the page/ : /Nothing changed; reading again is safe/);
      await worker.beat(); // still there
    }
  });

  test("a worker that says for minutes that it is at work, and never ends, loses its place", async (t) => {
    const { server, worker } = await ready(t, { speed: 100 });
    const reply = server.send("A", "click");
    await worker.take();
    const beat = setInterval(() => worker.beat().catch(() => {}), 5000 / 100);
    t.after(() => clearInterval(beat));
    const { code, ran, took } = await reply;
    about(180, took, 40);
    assert.deepEqual([code, ran], ["MAYBE_RAN", "maybe"]);
    clearInterval(beat);
    // The next worker is let in at once, and the old one has to connect again.
    const next = server.worker();
    assert.equal((await next.connect()).code, 200);
    const second = server.send("B", "click");
    await next.answer(await next.take());
    assert.equal((await second).result, "done");
    assert.equal((await worker.poll()).code, 423);
  });

  test("a sleeping extension: the call waits for it, and the worker that wakes serves it", async (t) => {
    const { server, worker } = await ready(t);
    const poll = worker.poll();
    await server.secs(2);
    poll.catch(() => {});
    poll.gone(); // Safari unloads the background, and its open request ends with it
    const reply = server.send("A", "click");
    await server.secs(38); // it was told "timeout" after 30
    const awake = server.worker();
    assert.equal((await awake.connect()).code, 200);
    await awake.answer(await awake.take());
    assert.equal((await reply).result, "done");
  });

  test("one that does not wake: after 50 s the call says that nothing ran, and what to do", async (t) => {
    const { server, worker } = await ready(t);
    assert.equal((await worker.poll()).code, 204);
    const { code, ran, dispatched, error, took } = await server.send("A", "click");
    about(50, took);
    assert.deepEqual([code, ran, dispatched], ["ASLEEP", "no", false]);
    assert.match(error, /^Nothing ran\. The Safari extension has not asked for work for \d+ s.* Repeat this call once; if it fails again, run safari_doctor\.$/);
    // A worker that comes back later does not get a click whose caller was told that nothing ran.
    assert.equal((await worker.poll()).code, 204);
  });

  test("a pause ends the wait at once, and lets a session close its own tab", async (t) => {
    const { server, worker } = await ready(t);
    const waiting = server.send("A", "click");
    await server.secs(5);
    server.mac.pause();
    const { code, ran, error, took } = await waiting;
    about(5, took);
    assert.deepEqual([code, ran], ["PAUSED_BY_USER", "no"]);
    assert.match(error, /^PAUSED_BY_USER until the user resumes\. The user paused browser agents; nothing was done\./);
    const close = server.send("A", "close_tab", { receipt: "r1" });
    const command = await worker.take();
    assert.equal(command.type, "close_tab");
    await worker.answer(command, "Tab closed");
    assert.equal((await close).result, "Tab closed");
  });

  test("one line in the log for each of them: what, how it ended, how long; never an address, a title or a receipt", async (t) => {
    const { server, worker } = await ready(t);
    const secrets = { url: "https://example.com/private?token=abc", receipt: "r_1234567890abcdef", text: "My bank" };
    const navigate = server.send("A", "navigate", secrets);
    const command = await worker.take();
    await worker.answer(command, new Error("Tab safety: receipt r_1234567890abcdef is not valid for https://example.com/private"));
    assert.match((await navigate).error, /^Tab safety/);
    await server.send("A", "click", secrets);
    const lines = server.log().split("\n").filter((line) => / failed \(/.test(line)).map((line) => line.replace(/^\S+ \[Safari MCP\] /, ""));
    assert.equal(lines.length, 2);
    assert.match(lines[0], /^navigate failed \(ERROR\): waited 0\.\d s, ran \d+\.\d s$/);
    assert.match(lines[1], /^click failed \(ASLEEP\): waited 5\d\.\d s, never started$/);
    assert.doesNotMatch(server.log(), /example\.com|r_1234567890|My bank/);
  });
});
