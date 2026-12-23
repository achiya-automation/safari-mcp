/**
 * The line to Safari from end to end: this checkout's server, called over HTTP by several sessions,
 * with a worker that does only what the test tells it to. The decisions themselves are tested in
 * test/lane.test.mjs. All times here are the server's own: see makeClock() in test/line-lab.mjs.
 *
 * Both servers listen on free ports (SAFARI_MCP_BRIDGE_PORT, SAFARI_MCP_BRIDGE_WS_PORT), and
 * nothing here reaches the Safari of whoever runs the tests: see test/line-lab.mjs.
 *
 * Run:  node --test test/line.test.mjs
 */
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { describe, test } from "node:test";
import { makeMac, startServer } from "./line-lab.mjs";

// Nearly all of the time here is waiting, and every test has a server of its own.
const TOGETHER = { concurrency: true };

/** A server with one worker connected to it, as every test here needs. */
async function ready(t, options = {}) {
  const server = await startServer(t, options);
  const worker = server.worker(options);
  const hello = await worker.connect();
  assert.equal(hello.code, 200);
  return { server, worker, hello };
}
const CLICK_UNANSWERED = /^The page took the click and did not answer within 3\d s\. It may have happened: look at the page before repeating it\.$/;
const about = (seconds, took) => assert.ok(took >= seconds - 0.5 && took <= seconds + 3, `${took.toFixed(1)} s, expected about ${seconds}`);

/** What the extension answers to new_tab. */
const opened = (command, n = 1) => ({ tabIndex: n, url: command.payload.url, receipt: `r_${String(n).padStart(32, "0")}` });
/** An agent with a tab of its own, the way every agent begins. */
async function withTab(server, worker, n = 1) {
  const agent = await server.agent();
  const opening = agent("safari_new_tab", { url: "https://example.com/" });
  const command = await worker.take();
  await worker.answer(command, opened(command, n));
  assert.equal((await opening).isError, false);
  return agent;
}
/** The lines about failed commands in the server's log, once there are `count` of them. */
async function failures(server, count = 1) {
  const lines = () => server.log().split("\n").slice(0, -1).filter((line) => / failed \(/.test(line));
  await server.until("the line in the log", () => lines().length >= count);
  return lines().map((line) => line.replace(/^\S+ \[Safari MCP\] /, ""));
}

describe("the line to Safari", TOGETHER, () => {
  describe("whose turn it is", TOGETHER, () => {
    test("a session that sends many commands does not hold up the others", async (t) => {
      const { server, worker } = await ready(t);
      const flood = ["a1", "a2", "a3", "a4", "a5"].map((ref) => server.send("A", "click", { ref }));
      await server.secs(1); // all five are in the line before anyone else comes
      const others = [server.send("B", "snapshot", { ref: "b1" }), server.send("C", "snapshot", { ref: "c1" })];
      await server.secs(1);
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

  describe("a call that gets no answer is told why, and whether anything ran", TOGETHER, () => {
    test("behind a command that holds Safari it is answered after 10 s, with nothing run", async (t) => {
      const { server, worker } = await ready(t);
      const slow = server.send("A", "evaluate", { script: "secret()" });
      const running = await worker.take();
      // The page works, and the extension says every 5 s that it does.
      server.every(5, () => worker.beat().catch(() => {}));
      await server.secs(21);
      const [click, other] = await Promise.all([server.send("B", "click"), server.send("C", "read_page")]);
      for (const reply of [click, other]) {
        about(10, reply.took);
        assert.deepEqual([reply.code, reply.ran, reply.dispatched], ["BUSY", "no", false]);
        assert.match(reply.error, /^Nothing ran\. Safari runs one command at a time, and another session's evaluate has held it for 3\d s( \(2 are waiting\))?\. Repeat this call/);
        assert.doesNotMatch(reply.error, /secret/);
      }
      assert.match(`${click.error} ${other.error}`, /\(2 are waiting\)/, "the first of them was told that the other waits too");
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
        assert.match(error, ran === "maybe" ? CLICK_UNANSWERED : /Nothing changed; reading again is safe/);
        await worker.connect(); // it was silent for so long that it lost its place
      }
    });

    test("a tab that opens after its call had ended is closed again, unless the agent found it and works in it", async (t) => {
      const { server, worker } = await ready(t);
      const agent = await server.agent();
      const late = async (n) => {
        const opening = agent("safari_new_tab", { url: "https://example.com/" });
        const command = await worker.take();
        const { isError, text } = await opening;
        assert.equal(isError, true);
        assert.match(text, /The Safari extension took the new tab and did not answer within 3\d s\. If the tab still opens, it is closed again\. Repeat this call\./);
        await worker.connect(); // it was silent for so long that it lost its place
        return { command, tab: opened(command, n) };
      };

      const first = await late(1);
      assert.equal((await worker.answer(first.command, first.tab)).code, 200);
      const close = await worker.take();
      assert.deepEqual([close.type, close.payload.receipt, close.payload.sessionId], ["close_tab", first.tab.receipt, first.command.payload.sessionId]);
      await worker.answer(close, "Tab closed");
      await server.until("the line in the log", () => /A tab opened after its call had ended: closed it again/.test(server.log()));
      assert.equal((await worker.answer(first.command, first.tab)).code, 409, "once");

      const second = await late(2);
      const reading = agent("safari_read_page", { receipt: second.tab.receipt });
      await worker.answer(await worker.take(), JSON.stringify({ title: "Example", url: "https://example.com/", text: "Hello" }));
      assert.equal((await reading).isError, false);
      assert.equal((await worker.answer(second.command, second.tab)).code, 200);
      assert.equal((await worker.poll()).code, 204, "nothing closes it");
    });

    test("a tab whose client took its call back is closed as soon as it is there", async (t) => {
      const { server, worker } = await ready(t);
      const agent = await server.agent();
      const cancel = new AbortController();
      const opening = agent("safari_new_tab", { url: "https://example.com/" }, { signal: cancel.signal });
      const command = await worker.take();
      cancel.abort("the client's own time was over");
      await assert.rejects(opening);
      await server.secs(2);
      await worker.answer(command, opened(command));
      const close = await worker.take();
      assert.deepEqual([close.type, close.payload.receipt], ["close_tab", opened(command).receipt]);
      await worker.answer(close, "Tab closed");
    });

    test("a worker that says for minutes that it is at work, and never ends, loses its place", async (t) => {
      const { server, worker } = await ready(t, { step: 500 });
      const reply = server.send("A", "click");
      await worker.take();
      const quiet = server.every(5, () => worker.beat().catch(() => {}));
      const { code, ran, took } = await reply;
      about(180, took);
      assert.deepEqual([code, ran], ["MAYBE_RAN", "maybe"]);
      quiet();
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
      assert.equal(await worker.next(), null);
    });

    test("a pause ends the wait at once, and lets a session close its own tab", async (t) => {
      const { server, worker } = await ready(t);
      const waiting = server.send("A", "click");
      await server.secs(5);
      server.mac.pause();
      const { code, ran, error, took } = await waiting;
      about(5, took);
      assert.deepEqual([code, ran], ["PAUSED_BY_USER", "no"]);
      assert.match(error, /PAUSED_BY_USER until the user resumes\. The user paused browser agents; nothing was done\./);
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
      const lines = await failures(server, 2);
      assert.equal(lines.length, 2);
      assert.match(lines[0], /^navigate failed \(ERROR\): waited \d\.\d s, ran \d+\.\d s$/);
      assert.match(lines[1], /^click failed \(ASLEEP\): waited 5\d\.\d s, never started$/);
      assert.doesNotMatch(server.log(), /example\.com|r_1234567890|My bank/);
    });
  });

  // Before, the clicks waited for their turn and then landed one after the other, although their caller had pressed Esc.
  describe("a call that its caller took back never begins", TOGETHER, () => {
    const PAY = { selector: "#pay" };
    /** Whether the client still heard of a call. */
    const heard = (call) => call.then(() => "answered", () => "taken back");
    /** The next thing the worker is asked is the click of `agent` that is still wanted, and after it there is nothing. */
    async function onlyWhatIsWanted(agent, worker) {
      const wanted = agent("safari_click", { selector: "#ok" });
      const command = await worker.take();
      assert.deepEqual([command.type, command.payload.selector], ["click", "#ok"]);
      await worker.answer(command, { ok: true });
      assert.equal((await wanted).text, '{"ok":true}');
      assert.equal(await worker.next(), null);
    }

    for (const [where, second] of [["through the server that has the extension", false], ["through the server of a second client", true]]) {
      test(`four clicks behind a script, ${where}`, async (t) => {
        const { server, worker } = await ready(t);
        const agent = await withTab(second ? await startServer(t, { mac: server.mac, port: server.port }) : server, worker);
        const esc = new AbortController();
        const calls = [agent("safari_evaluate", { script: "1" }, { signal: esc.signal })];
        const running = await worker.take();
        for (let i = 0; i < 4; i++) calls.push(agent("safari_click", PAY, { signal: esc.signal }));
        await server.secs(2);
        esc.abort("Esc");
        assert.deepEqual(await Promise.all(calls.map(heard)), Array(5).fill("taken back"));
        await server.secs(2);
        await worker.answer(running, "1"); // what had begun runs to its end
        await onlyWhatIsWanted(agent, worker);
        assert.match((await failures(server, 4)).join("\n"), /^(click failed \(TAKEN_BACK\): waited [2-4]\.\d s, never started\n?){4}$/);
      });
    }

    test("a click of a second client whose server is gone", async (t) => {
      const { server, worker } = await ready(t);
      const second = await startServer(t, { mac: server.mac, port: server.port });
      const [agent, theirs] = [await withTab(server, worker, 1), await withTab(second, worker, 2)];
      const script = agent("safari_evaluate", { script: "1" });
      const running = await worker.take();
      const click = heard(theirs("safari_click", PAY));
      await server.secs(2);
      await second.stop();
      await click;
      await server.secs(2);
      await worker.answer(running, "1");
      assert.equal((await script).text, "1");
      await onlyWhatIsWanted(agent, worker);
    });

    test("a call that waits for the extension to come back", async (t) => {
      const server = await startServer(t);
      const [gone, stays] = [await server.agent(), await server.agent()];
      const esc = new AbortController();
      const taken = heard(gone("safari_new_tab", { url: "https://example.com/gone" }, { signal: esc.signal }));
      await server.secs(2);
      const wanted = stays("safari_new_tab", { url: "https://example.com/stays" });
      await server.secs(3);
      esc.abort("Esc");
      assert.equal(await taken, "taken back");
      await server.secs(3);
      const worker = server.worker();
      await worker.connect();
      const command = await worker.take();
      assert.equal(command.payload.url, "https://example.com/stays");
      await worker.answer(command, opened(command));
      assert.equal((await wanted).isError, false);
      assert.equal(await worker.next(), null);
    });

    for (const [why, take] of [
      ["when its client takes the script back", async (server, esc) => { await server.secs(3); esc.abort("Esc"); }],
      ["when the time of the script is over", async () => {}],
    ]) {
      test(`a step of a script that waits for its turn, ${why}`, async (t) => {
        const { server, worker } = await ready(t);
        const [other, agent] = [await withTab(server, worker, 1), await withTab(server, worker, 2)];
        const slow = other("safari_evaluate", { script: "1" });
        const running = await worker.take();
        const esc = new AbortController();
        const script = heard(agent("safari_run_script", { steps: [{ do: "click", ...PAY }, { do: "click", ...PAY }], timeout: 6000 }, { signal: esc.signal }));
        await take(server, esc);
        await script;
        await server.secs(2);
        await worker.answer(running, "1");
        assert.equal((await slow).text, "1");
        await onlyWhatIsWanted(agent, worker);
      });
    }

    test("a command of a shell that was ended with Ctrl-C", async (t) => {
      const { server, worker } = await ready(t);
      const agent = await withTab(server, worker);
      const slow = agent("safari_evaluate", { script: "1" });
      const running = await worker.take();
      const click = server.shell({ steps: [{ do: "click", ...PAY, receipt: opened(running, 2).receipt }] });
      await server.secs(3);
      click.gone();
      await assert.rejects(click);
      await server.secs(2);
      await worker.answer(running, "1");
      assert.equal((await slow).text, "1");
      await onlyWhatIsWanted(agent, worker);
    });

    test("but the tabs of a session that ends are closed all the same", async (t) => {
      const { server, worker } = await ready(t);
      const agent = await withTab(server, worker);
      void heard(agent("safari_click", PAY));
      const running = await worker.take();
      await agent.leave();
      await worker.answer(running, { ok: true });
      const close = await worker.take();
      assert.deepEqual([close.type, close.payload.receipt], ["close_tab", opened(running).receipt]);
      await worker.answer(close, "Tab closed");
    });
  });

  // As one command it kept its tab, and a lane, for its whole time: long-wait.js.
  describe("a wait for something on a page", TOGETHER, () => {
    const SAVED = { selector: "#saved" };
    const notThere = (ms) => `TIMEOUT after ${ms}ms waiting for selector: #saved`;
    /** The page looks for as long as it is asked to, and does not find it. */
    async function looks(server, worker, command) {
      assert.equal(command.type, "wait_for");
      await server.secs(command.payload.timeout / 1000);
      await worker.answer(command, notThere(command.payload.timeout));
    }
    /** Serves every command until `last` is answered, and gives the commands in their order. */
    async function serve(server, worker, last) {
      const served = [];
      let over = false;
      void last.finally(() => { over = true; });
      while (!over) {
        const command = await Promise.race([worker.take(), last]);
        if (!command.type) break;
        served.push(command.type);
        if (command.type === "wait_for") await looks(server, worker, command);
        else await worker.answer(command, { ok: true });
        await server.secs(0.5);
      }
      return served;
    }

    for (const [where, second] of [["through the server that has the extension", false], ["through the server of a second client", true]]) {
      const starts = async (t) => {
        const { server, worker } = await ready(t);
        const agent = await withTab(second ? await startServer(t, { mac: server.mac, port: server.port }) : server, worker);
        return { server, worker, agent };
      };

      test(`its tab is free a few seconds after its caller took it back, ${where}`, async (t) => {
        const { server, worker, agent } = await starts(t);
        const esc = new AbortController();
        const gone = agent("safari_wait_for", { ...SAVED, timeout: 40_000 }, { signal: esc.signal }).catch(() => "taken back");
        const running = await worker.take();
        await server.secs(1);
        esc.abort("Esc");
        assert.equal(await gone, "taken back");
        const next = agent("safari_click", { selector: "#ok" }); // it was told after 19 s that the wait had its tab
        await looks(server, worker, running);
        const command = await worker.take();
        assert.equal(command.type, "click");
        await worker.answer(command, { ok: true });
        const { text, took } = await next;
        assert.equal(text, '{"ok":true}');
        assert.ok(took < 8, `${took} s`);
        assert.equal(await worker.next(), null, "nobody waits any more");
      });

      test(`a pause ends it, ${where}`, async (t) => {
        const { server, worker, agent } = await starts(t);
        const wait = agent("safari_wait_for", { ...SAVED, timeout: 40_000 });
        const running = await worker.take();
        server.mac.pause(new Date(2030, 0, 1, 14, 30).getTime());
        await looks(server, worker, running);
        const { text, isError, took } = await wait;
        about(5, took);
        assert.equal(isError, true);
        assert.match(text, /^PAUSED_BY_USER until 14:30\. The user paused browser agents/);
      });
    }

    // One command may run for three minutes, and a server that works through another one sends its waits in longer pieces.
    test("it may take longer than one command may", async (t) => {
      const { server, worker } = await ready(t, { step: 2000 });
      const agent = await withTab(await startServer(t, { mac: server.mac, port: server.port }), worker);
      const wait = agent("safari_wait_for", { ...SAVED, timeout: 190_000 }, { patience: 400_000 });
      await serve(server, worker, wait);
      const { text, took } = await wait;
      assert.match(text, /^TIMEOUT after (?:19|2[0-4])\d{4}ms waiting for selector: #saved$/);
      assert.ok(took >= 190 && took < 250, `${took} s`);
    });

    test("another call in its tab has its turn between two pieces", async (t) => {
      const { server, worker } = await ready(t);
      const agent = await withTab(server, worker);
      const wait = agent("safari_wait_for", { ...SAVED, timeout: 15_000 });
      const running = await worker.take();
      await server.secs(2);
      const click = agent("safari_click", { selector: "#ok" });
      await looks(server, worker, running);
      assert.deepEqual((await serve(server, worker, wait)).slice(0, 2), ["click", "wait_for"]);
      assert.ok((await click).took < 8);
      assert.match((await wait).text, /^TIMEOUT after 1[5-9]\d{3}ms/);
    });

    // The button may be another one until what the wait waits for is there.
    for (const can of ["", "lanes"]) {
      test(`what was sent together with it stays behind the whole of it${can && ", side by side"}`, async (t) => {
        const { server, worker } = await ready(t, { can });
        const agent = await withTab(server, worker);
        for (const [timeout, atLeast] of [[9000, 2], [35_000, 6]]) {
          const both = [agent("safari_wait_for", { ...SAVED, timeout }), agent("safari_click", { selector: "#go" })];
          const served = await serve(server, worker, Promise.all(both));
          assert.deepEqual(served.slice(-2), ["wait_for", "click"], served.join(", ")); // after 20 s it went between two pieces
          assert.ok(served.length > atLeast, served.join(", "));
          assert.deepEqual([(await both[1]).text, (await both[1]).isError], ['{"ok":true}', false]);
        }
      });
    }

    test("also while the wait rests, because its page is busy or has not come yet", async (t) => {
      const { server, worker } = await ready(t);
      const agent = await withTab(server, worker);
      const both = [agent("safari_wait_for", { ...SAVED, timeout: 40_000 }), agent("safari_click", { selector: "#go" })];
      const types = [];
      for (const answer of [
        new Error("NO_ANSWER_YET: nothing ran. No page has come from https://example.com yet."),
        new Error("execInTab failed: injection stalled in both MAIN and ISOLATED worlds (the page is not answering)"),
        "Found: #saved", { ok: true },
      ]) {
        const command = await worker.take();
        types.push(command.type);
        await worker.answer(command, answer);
      }
      assert.deepEqual(types, ["wait_for", "wait_for", "wait_for", "click"]);
      assert.deepEqual((await Promise.all(both)).map(({ text }) => text), ["Found: #saved", '{"ok":true}']);
    });

    test("and is not done through AppleScript either, when the wait takes longer than a call may wait", async (t) => {
      const { server, worker } = await ready(t, { profile: "" });
      const agent = await withTab(server, worker);
      const wait = agent("safari_wait_for", { ...SAVED, timeout: 60_000 }, { patience: 400_000 });
      const click = agent("safari_click", { selector: "#go" }, { patience: 400_000 });
      assert.ok(!(await serve(server, worker, wait)).includes("click"));
      const { text, isError, took } = await click;
      about(50, took);
      assert.equal(isError, true);
      assert.match(text, /^Nothing ran\. Your own wait for has been running in that tab for 5\d s\. Repeat this call; if the tab is still busy, close it/);
      assert.doesNotMatch(server.log(), /click: not done through the extension|click via AppleScript/);
    });

    test("two that were sent together go one after the other, and both find what they wait for", async (t) => {
      const { server, worker } = await ready(t);
      const agent = await withTab(server, worker);
      const both = [agent("safari_wait_for", { ...SAVED, timeout: 12_000 }), agent("safari_wait_for", { text: "Done", timeout: 12_000 })];
      const served = [];
      while (served.length < 6) {
        const command = await worker.take();
        served.push(command.payload.text ?? "#saved");
        await looks(server, worker, command);
      }
      assert.deepEqual(served, ["#saved", "#saved", "#saved", "Done", "Done", "Done"]);
      for (const { text } of await Promise.all(both)) assert.match(text, /^TIMEOUT after 1[2-5]\d{3}ms/);
    });

    test("three of them leave room for the other calls of their agent", async (t) => {
      const { server, worker } = await ready(t, { can: "lanes" });
      const agent = await withTab(server, worker, 1);
      for (const n of [2, 3, 4]) {
        const opening = agent("safari_new_tab", { url: "https://example.com/" });
        const command = await worker.take();
        await worker.answer(command, opened(command, n));
        await opening;
      }
      const receipt = (n) => ({ receipt: `r_${String(n).padStart(32, "0")}` });
      const esc = new AbortController();
      for (const n of [1, 2, 3]) agent("safari_wait_for", { ...SAVED, timeout: 60_000, ...receipt(n) }, { signal: esc.signal }).catch(() => {});
      const running = [await worker.take(), await worker.take(), await worker.take()];
      const click = agent("safari_click", { selector: "#ok", ...receipt(4) }); // it was told after 19 s that all lanes were taken
      await Promise.all(running.map((command) => looks(server, worker, command)));
      let command = await worker.take();
      if (command.type === "wait_for") command = await worker.take();
      if (command.type === "wait_for") command = await worker.take();
      assert.equal(command.type, "click");
      await worker.answer(command, { ok: true });
      assert.ok((await click).took < 8);
      esc.abort("Esc");
    });

    test("it goes on, on its own clock, when its tab moves on to another site", async (t) => {
      const { server, worker } = await ready(t);
      const agent = await withTab(server, worker);
      const wait = agent("safari_wait_for", { ...SAVED, timeout: 12_000 });
      await looks(server, worker, await worker.take());
      await worker.answer(await worker.take(), new Error("Tab safety: receipt is forged, stale, ambiguous, or not valid for this origin"));
      const renewal = await worker.take();
      assert.equal(renewal.type, "get_tab_receipt");
      const fresh = `r_${"9".repeat(32)}`;
      await worker.answer(renewal, { index: 1, receipt: fresh, url: "https://login.example.org/", title: "Sign in" });
      const next = await worker.take();
      assert.deepEqual([next.type, next.payload.receipt, next.payload.timeout], ["wait_for", fresh, 5000]);
      await looks(server, worker, next);
      const last = await worker.take();
      assert.ok(last.payload.timeout <= 2000, `${last.payload.timeout} ms are left`);
      await worker.answer(last, "Found: #saved");
      const { text } = await wait;
      assert.match(text, /^Found: #saved\nThe tab had moved from https:\/\/example\.com to https:\/\/login\.example\.org\/, so this call ran there; its receipt still works\.$/);
    });

    test("a page that is busy for a while does not end it", async (t) => {
      const { server, worker } = await ready(t);
      const agent = await withTab(server, worker);
      const wait = agent("safari_wait_for", { ...SAVED, timeout: 60_000 });
      const busy = await worker.take();
      await server.secs(15);
      await worker.answer(busy, new Error("execInTab failed: injection stalled in both MAIN and ISOLATED worlds (the page is not answering)"));
      const command = await worker.take();
      assert.equal(command.type, "wait_for");
      await worker.answer(command, "Found: #saved");
      assert.deepEqual([(await wait).text, (await wait).isError], ["Found: #saved", false]);
    });
  });

  describe("a tool call while the extension is away, in a named profile", TOGETHER, () => {
    test("it waits, and the calls run in the order they came once the extension is back", async (t) => {
      const server = await startServer(t);
      const agents = [await server.agent(), await server.agent(), await server.agent()];
      const calls = [];
      for (const [i, agent] of agents.entries()) {
        calls.push(agent("safari_new_tab", { url: `https://example.com/${i}` }));
        await server.secs(5);
      }
      assert.match(server.log(), /\[lab\] woken: a call waits/);
      await server.secs(21); // the first one was refused after 30
      const worker = server.worker();
      await worker.connect();
      const served = [];
      for (let i = 1; i <= 3; i++) {
        const command = await worker.take();
        served.push(command.payload.url);
        await worker.answer(command, opened(command, i));
      }
      assert.deepEqual(served, ["https://example.com/0", "https://example.com/1", "https://example.com/2"]);
      for (const reply of await Promise.all(calls)) assert.match(reply.text, /"receipt":"r_0+[123]"/);
    });

    test("when it does not come, the call says within 50 s that nothing ran and that repeating it is safe", async (t) => {
      const server = await startServer(t);
      const agent = await server.agent();
      const { text, isError, took } = await agent("safari_new_tab", { url: "https://example.com/" });
      about(47, took);
      assert.equal(isError, true);
      assert.equal(text, "Nothing ran. The Safari extension has not connected since this server started. If Safari is closed, open it. " +
        "Repeat this call once; if it fails again, run safari_setup: it says the next step.");
      assert.match((await failures(server)).join("\n"), /^new_tab failed \(ASLEEP\): waited 4\d\.\d s, never started$/);
    });

    test("the wait for the extension and the wait for a turn are 50 s together", async (t) => {
      const server = await startServer(t);
      const agents = [await server.agent(), await server.agent()];
      const calls = [];
      for (const [i, agent] of agents.entries()) {
        calls.push(agent("safari_new_tab", { url: `https://example.com/${i}` }));
        await server.secs(4);
      }
      await server.secs(32);
      const worker = server.worker();
      await worker.connect();
      const first = await worker.take(); // and it works on that until the second call is over
      const { text, took } = await calls[1];
      about(50, took);
      assert.match(text, /^Nothing ran\. Safari runs one command at a time, and this call did not get its turn within (4\d|50) s\. Repeat this call/);
      await worker.answer(first, opened(first));
      assert.equal((await calls[0]).isError, false);
      assert.equal((await worker.poll()).code, 204, "the second one is not handed out any more");
    });

    test("a pause ends the wait at once", async (t) => {
      const server = await startServer(t);
      const agent = await server.agent();
      const waiting = agent("safari_new_tab", { url: "https://example.com/" });
      await server.secs(5);
      server.mac.pause(new Date(2030, 0, 1, 14, 30).getTime());
      const { text, took } = await waiting;
      about(5, took);
      assert.match(text, /^PAUSED_BY_USER until 14:30\. The user paused browser agents; nothing was done\. Do not retry/);
    });
  });

  describe("what a tool says about a command that ended without an answer", TOGETHER, () => {
    test("in a named profile it is the message of the line, word for word", async (t) => {
      const { server, worker } = await ready(t);
      const agent = await withTab(server, worker);
      const click = agent("safari_click", { ref: "1_1" });
      await worker.take();
      assert.match((await click).text, CLICK_UNANSWERED);
      await worker.connect();
      const cookies = agent("safari_get_cookies");
      assert.equal((await worker.take()).type, "evaluate");
      assert.match((await cookies).text, /^The page did not answer safari_get_cookies within 3\d s\. Nothing changed; reading again is safe\. If it repeats, the page is stuck: reload it or open it in a new tab\.$/);
      await worker.connect();
      const read = agent("safari_read_page");
      await worker.answer(await worker.take(), null);
      assert.equal((await read).text, "The page gave safari_read_page no answer: it is loading, or it moved on in that moment. Nothing changed; call again in a moment.");
    });

    for (const [profile, where] of [["Agents", "in a named profile"], ["", "without a profile, where AppleScript could do it again"]]) {
      test(`a click that may have happened is not done a second time: ${where}`, async (t) => {
        const { server, worker } = await ready(t, { profile });
        const agent = await withTab(server, worker);
        const late = agent("safari_click", { ref: "1_1" });
        await worker.take();
        assert.match((await late).text, CLICK_UNANSWERED);
        await worker.connect();
        const gone = agent("safari_click", { ref: "1_1" });
        await worker.answer(await worker.take(), null); // the page was replaced under the click
        assert.equal((await gone).text, "The page took the click and gave no answer: it may have moved on in that moment. It may have happened: look at the page before repeating it.");
        assert.doesNotMatch(server.log(), /falling back to AppleScript/);
      });
    }

    // The bridge used to refuse it without a word: the caller waited for 30 s and heard that the page had not answered, and
    // whoever wanted the same tab was told for 20 s that it was busy.
    test("an answer that is larger than one call brings back: the caller hears it at once, and how to ask for less", async (t) => {
      const { server, worker } = await ready(t, { profile: "" });
      const agent = await withTab(server, worker);
      const script = agent("safari_evaluate", { script: "document.documentElement.outerHTML" });
      const running = await worker.take();
      const next = agent("safari_click", { ref: "1_1" });
      await worker.answer(running, "x".repeat(11 * 1024 * 1024)).catch(() => {}); // the bridge hangs up in the middle of it
      const { text, isError, took } = await script;
      assert.equal(isError, true);
      assert.equal(text, "The script ran, but its answer is larger than 10 MB, the most that one call brings back, so it is lost. " +
        "Let the script return less: only the values you need, or one part of a long text, with .slice(0, 1000000).");
      assert.ok(took < 10, `${took.toFixed(1)} s`);
      const click = await worker.take();
      assert.equal(click.type, "click", "the tab is free for the next call");
      await worker.answer(click, "Clicked");
      assert.ok((await next).took < 15);
      assert.doesNotMatch(server.log(), /falling back to AppleScript/, "it is not run a second time");
    });

    // The stand-in for osascript says nothing at all, as where macOS does not let the server control Safari.
    test("what is not on the page is told as that, where AppleScript cannot look for it: the tab is not lost", async (t) => {
      const { server, worker } = await ready(t, { profile: "" });
      const agent = await withTab(server, worker);
      for (const [tool, args] of [["click", { selector: "#nope", timeout: 0 }], ["fill", { selector: "#nope", value: "x", timeout: 0 }], ["read_page", { selector: "#nope" }]]) {
        const call = agent(`safari_${tool}`, args);
        const command = await worker.take();
        assert.equal(command.type, tool);
        await worker.answer(command, "Element not found: #nope");
        assert.match((await call).text, /^Element not found: #nope/, tool);
      }
      assert.doesNotMatch(server.log(), /falling back to AppleScript/);
    });

    test("without a profile AppleScript still does what surely did not run", async (t) => {
      const { server, worker } = await ready(t, { profile: "" });
      const agent = await withTab(server, worker);
      const slow = server.send("B", "click");
      await worker.take();
      await server.secs(21);
      const read = await agent("safari_read_page");
      await server.until("AppleScript's turn", () => /read_page: not done through the extension — falling back to AppleScript/.test(server.log()));
      assert.doesNotMatch(read.text, /Nothing ran/, "it was read in another way, or that way says why not");
      assert.equal((await slow).code, "MAYBE_RAN");
    });
  });

  describe("the server of a second client, which works through the first", TOGETHER, () => {
    async function two(t, options = {}) {
      const first = await startServer(t, options);
      return { first, second: await startServer(t, { ...options, mac: first.mac, port: first.port }) };
    }

    test("its calls wait for the extension as well, and the first server wakes it", async (t) => {
      const { first, second } = await two(t);
      const agent = await second.agent();
      const call = agent("safari_new_tab", { url: "https://example.com/" });
      await first.until("the wake-up", () => first.log().includes("[lab] woken: another server's call waits"));
      await second.secs(36);
      const worker = first.worker();
      await worker.connect();
      const command = await worker.take();
      await worker.answer(command, opened(command));
      assert.match((await call).text, /"receipt":"r_0+1"/);
    });

    test("its agent reads the same words, and each log has its line", async (t) => {
      const { first, second } = await two(t);
      const worker = first.worker();
      await worker.connect();
      const agent = await withTab(second, worker);
      const read = first.send("B", "read_page");
      const running = await worker.take();
      const click = agent("safari_click", { ref: "1_1" });
      await first.secs(6);
      await worker.answer(running, "text");
      await worker.take();
      assert.match((await click).text, CLICK_UNANSWERED);
      for (const server of [first, second]) assert.match((await failures(server)).join("\n"), /^click failed \(MAYBE_RAN\): waited [5-8]\.\d s, ran 3\d\.\d s$/);
      // The second server says how long a call has waited, and hears how long it did in the end. One
      // from before this says nothing about it, and hears nothing new.
      assert.deepEqual({ ...await read, took: 0 }, { status: 200, result: "text", took: 0 });
    });

    test("the first server ends: what was under way may have happened, what comes next did not run, and then all is well", async (t) => {
      const { first, second } = await two(t);
      const worker = first.worker();
      await worker.connect();
      const agent = await withTab(second, worker);
      const click = agent("safari_click", { ref: "1_1" });
      await worker.take();
      await first.stop();
      assert.equal((await click).text, "The connection to the Safari extension was lost during the click. It may have happened: look at the page before repeating it.");
      const { text } = await agent("safari_click", { ref: "1_1" });
      assert.match(text, /^Nothing ran\. The safari-mcp server that holds port \d+ has stopped, and this one takes its place\. Repeat this call once; if it fails again, run safari_doctor\.$/);
      await second.until("the bridge", () => second.log().includes(`listening on port ${second.port} (extension host)`));
      const again = agent("safari_click", { ref: "1_1" });
      const next = second.worker();
      await next.connect();
      await next.answer(await next.take(), { ok: true });
      assert.equal((await again).text, '{"ok":true}');
    });

    test("a first server from before the codes: its words are put into the same sentences", async (t) => {
      const old = createServer((req, res) => {
        req.resume();
        res.end(JSON.stringify(req.url.startsWith("/proxy-check") ? { extensionConnected: true, profileMatch: true } : { error: "Extension timeout after 30000ms", dispatched: false }));
      });
      await new Promise((resolve) => { old.listen(0, "127.0.0.1", () => resolve()); });
      t.after(() => { old.closeAllConnections(); old.close(); });
      const server = await startServer(t, { port: /** @type {import("node:net").AddressInfo} */ (old.address()).port });
      const agent = await server.agent();
      const { text } = await agent("safari_new_tab", { url: "https://example.com/" });
      assert.match(text, /^Nothing ran\. Safari runs one command at a time, and this call did not get its turn within 30 s\. Repeat this call/);
    });
  });

  describe("an extension with nothing to do", TOGETHER, () => {
    test("its question for work is held for 25 s, and answered at once when a command comes", async (t) => {
      const { server, worker } = await ready(t);
      const timed = async (poll) => {
        const started = server.now();
        const { code, body } = await poll;
        return { code, body, took: server.now() - started };
      };
      const empty = await timed(worker.poll());
      assert.equal(empty.code, 204);
      about(25, empty.took);
      const poll = timed(worker.poll());
      await server.secs(12);
      const read = server.send("A", "read_page");
      const { code, body, took } = await poll;
      assert.deepEqual([code, body.type], [200, "read_page"]);
      about(12, took);
      await worker.answer(body, "text");
      assert.equal((await read).result, "text");
    });

    test("one that the server can ring has stopped asking when Safari unloads it", async (t) => {
      const { server, worker } = await ready(t, { can: "bell,lanes,show" });
      const click = server.send("A", "click");
      const command = await worker.take();
      const lastEvent = server.now(); // Safari unloads it 30 s after this, and it stops asking 20 s after this
      await server.secs(8);
      await worker.answer(command);
      assert.equal((await click).result, "done");
      do assert.equal(await worker.next(), null); while (server.now() - lastEvent <= 20);
      about(23, server.now() - lastEvent);
    });

    test("as long as it asks it keeps its place, and 20 s after it was last there another one gets it", async (t) => {
      const { server, worker } = await ready(t);
      const poll = worker.poll();
      poll.catch(() => {});
      const other = server.worker();
      for (const wait of [3, 20]) {
        await server.secs(wait);
        assert.equal((await other.connect()).code, 423);
      }
      poll.gone(); // Safari stopped it, and with it the open request
      await server.secs(9);
      assert.equal((await other.connect()).code, 423);
      await server.secs(12);
      assert.equal((await other.connect()).code, 200);
    });
  });

  describe("an extension that works in several tabs at once", TOGETHER, () => {
    test("gets the commands of different tabs side by side, and those of one tab in order", async (t) => {
      const { server, worker, hello } = await ready(t, { can: "lanes,show" });
      assert.equal(hello.body.lanes, 3);
      const click = server.send("A", "click", { receipt: "r1" });
      const first = await worker.take();
      const snapshot = server.send("A", "snapshot", { receipt: "r1" });
      await server.secs(1);
      const other = server.send("B", "click", { receipt: "r2" });
      const second = await worker.take(); // the first one is still at work
      assert.deepEqual([first.lane, second.lane], ["r1", "r2"]);
      await worker.answer(second);
      assert.equal((await other).result, "done");
      const poll = worker.poll();
      await worker.answer(first);
      const { body: third } = await poll;
      assert.deepEqual([third.type, third.lane], ["snapshot", "r1"]);
      await worker.answer(third, "text");
      assert.deepEqual([(await click).result, (await snapshot).result], ["done", "text"]);
    });

    test("two agents with a tab each do not wait for one another", async (t) => {
      const { server, worker } = await ready(t, { can: "lanes" });
      const [one, two] = [await withTab(server, worker, 1), await withTab(server, worker, 2)];
      const click = one("safari_click", { ref: "1_1" });
      const slow = await worker.take();
      const read = two("safari_read_page");
      const quick = await worker.take();
      assert.deepEqual([slow.lane, quick.lane], [1, 2].map((n) => opened(quick, n).receipt));
      await worker.answer(quick, "text");
      assert.equal((await read).text, "text");
      await worker.answer(slow, { ok: true });
      assert.equal((await click).text, '{"ok":true}');
    });

    test("a heartbeat names what still runs: a command that got lost does not live on with the others", async (t) => {
      const { server, worker } = await ready(t, { can: "lanes" });
      const [kept, lost] = ["r1", "r2"].map((receipt) => server.send(receipt, "click", { receipt }));
      const taken = [await worker.take(), await worker.take()];
      const running = taken.find((command) => command.payload.receipt === "r1");
      server.every(5, () => worker.beat([running.id]).catch(() => {}));
      const { code, took } = await lost;
      assert.equal(code, "MAYBE_RAN");
      about(30, took);
      await server.secs(12); // 42 s for a command that has 30 without a heartbeat
      await worker.answer(running);
      assert.equal((await kept).result, "done");
    });

    test("a command that never ends keeps its own tab and no other, and that tab can be closed", async (t) => {
      const { server, worker } = await ready(t, { can: "lanes", step: 500 });
      const stuck = server.send("A", "click", { receipt: "r1" });
      const held = await worker.take();
      server.every(5, () => worker.beat([held.id]).catch(() => {}));
      const { code, took } = await stuck;
      assert.equal(code, "MAYBE_RAN");
      about(180, took);
      const other = server.send("B", "click", { receipt: "r2" });
      const next = await worker.take(); // it kept its place
      assert.equal(next.payload.receipt, "r2");
      await worker.answer(next);
      assert.equal((await other).result, "done");
      assert.match((await server.send("A", "snapshot", { receipt: "r1" })).error,
        /^Nothing ran\. Your own click has been running in that tab for \d+ s\. Repeat this call; if the tab is still busy, close it with safari_close_tab/);
      const close = server.send("A", "close_tab", { receipt: "r1" });
      const closing = await worker.take();
      assert.equal(closing.type, "close_tab");
      assert.match(closing.lane, /^r1~/, "under the lane of the stuck one the extension would put it behind that one");
      await worker.answer(closing, "Tab closed");
      assert.equal((await close).result, "Tab closed");
    });

    test("on a hot Mac it gets them one at a time", async (t) => {
      const mac = makeMac(t);
      const heat = join(mac.home, "heat.json");
      const chip = (degrees) => writeFileSync(heat, JSON.stringify({ _t: degrees, _ts: Date.now() / 1000 + 3600 }));
      chip(76);
      const { server, worker } = await ready(t, { can: "lanes", mac, env: { SAFARI_MCP_THERMAL_FILE: heat, SAFARI_MCP_THERMAL_MAX: "80" } });
      const calls = ["r1", "r2"].map((receipt) => server.send(receipt, "click", { receipt }));
      const first = await worker.take();
      let second = null;
      const poll = worker.poll().then(({ body }) => { second = body; });
      await server.secs(5);
      assert.equal(second, null);
      chip(50);
      await server.secs(4);
      assert.equal(second?.type, "click", "it goes as soon as the Mac is cooler");
      await poll;
      for (const command of [first, second]) await worker.answer(command);
      for (const reply of await Promise.all(calls)) assert.equal(reply.result, "done");
    });

    for (const [what, options] of [["an extension from before", {}], ["one that offers it, with SAFARI_MCP_LANES=1,", { can: "lanes", env: { SAFARI_MCP_LANES: "1" } }]]) {
      test(`${what} gets what it always got`, async (t) => {
        const { server, worker, hello } = await ready(t, options);
        assert.equal(hello.body.lanes, 1);
        const click = server.send("A", "click", { receipt: "r1" });
        const command = await worker.take();
        assert.deepEqual(Object.keys(command), ["id", "type", "payload"]);
        await worker.answer(command);
        assert.equal((await click).result, "done");
      });
    }

    for (const [can, pointer, agent] of [["lanes,pointer", "on", "Codex"], ["pointer", "on", "Codex"], ["lanes", "on", undefined], ["lanes,pointer", "off", undefined]]) {
      test(`the name of the agent comes with the command: can=${can}, pointer ${pointer}: ${agent ? "yes" : "no"}`, async (t) => {
        const { server, worker } = await ready(t, { can, env: { LAB_AGENT: "Codex", SAFARI_MCP_POINTER: pointer } });
        const click = server.send("A", "click", { receipt: "r1" });
        const command = await worker.take();
        assert.equal(command.agent, agent);
        assert.deepEqual(command.payload, { receipt: "r1", sessionId: "A" });
        assert.equal(command.lane, can.includes("lanes") ? "r1" : undefined);
        await worker.answer(command);
        await click;
      });
    }
  });

  describe("what safari_doctor says about the line", TOGETHER, () => {
    /** The line of its report that is about the line. */
    const line = async (doctor) => (await doctor("safari_doctor")).text.split("\n").find((one) => /^ *line: /.test(one));

    test("who waits, what holds Safari and for how long", async (t) => {
      const { server, worker } = await ready(t);
      const doctor = await server.agent();
      assert.equal(await line(doctor), "   line: free");
      const calls = [server.send("A", "evaluate", { script: "secret()" })];
      const running = await worker.take();
      assert.match(await line(doctor), /^ {3}line: nobody waiting, running evaluate for \d+ s$/);
      calls.push(server.send("B", "click"), server.send("C", "click"));
      await server.secs(1);
      assert.match(await line(doctor), /^ {3}line: 2 waiting, held by evaluate for \d+ s$/);
      await worker.answer(running);
      for (let i = 0; i < 2; i++) await worker.answer(await worker.take());
      await Promise.all(calls);
      assert.equal(await line(doctor), "   line: free");
    });

    test("how many run side by side", async (t) => {
      const { server, worker } = await ready(t, { can: "lanes" });
      const doctor = await server.agent();
      const calls = ["r1", "r2"].map((receipt) => server.send(receipt, "click", { receipt }));
      const running = [await worker.take(), await worker.take()];
      const third = worker.next();
      assert.match(await line(doctor), /^ {3}line: 2 of 3 at once running, the longest is click for \d+ s$/);
      assert.equal(await third, null, "it asks the extension nothing: behind calls that hang it would wait for its answer");
      for (const command of running) await worker.answer(command);
      await Promise.all(calls);
    });

    test("a call that waits for an extension which was never there counts as well", async (t) => {
      const server = await startServer(t);
      const [doctor, agent] = [await server.agent(), await server.agent()];
      const waiting = agent("safari_new_tab", { url: "https://example.com/" });
      await server.until("the wait", () => server.log().includes("[lab] woken: a call waits"));
      assert.equal(await line(doctor), "   line: 1 waiting, no extension has asked for work yet");
      server.mac.pause();
      await waiting;
    });
  });
});
