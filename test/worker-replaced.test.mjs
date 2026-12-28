#!/usr/bin/env node
/**
 * Safari may end the extension's background script in the middle of a command, and the answer of the
 * script that had it never comes. The next script proves that, so the command is settled at once: one
 * that changes nothing is sent again, once, and for any other the caller hears that it may have run.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { provesHolderGone, settleCommands } from "../src/worker-replaced.js";
import { makeMac, startServer } from "./wake-lab.mjs";

const MAY_HAVE_RUN = "The extension restarted in the middle of this command, so it may have run: look at the page before repeating it";

// ---------- the rules ----------

test("only a later worker of the same context proves that the one that leads is gone", () => {
  const holder = { id: "old", origin: "a1", metAt: 100, aliveAt: 500 };
  const next = { id: "new", origin: "a1", metAt: 501 };
  assert.equal(provesHolderGone(next, holder), true);
  assert.equal(provesHolderGone({ ...next, origin: "b2" }, holder), false, "another profile, or another copy of the app");
  assert.equal(provesHolderGone({ ...next, origin: "none" }, { ...holder, origin: "none" }), false, "nobody knows where either comes from");
  assert.equal(provesHolderGone({ ...next, metAt: 499 }, holder), false, "the holder was heard of after it");
  assert.equal(provesHolderGone({ ...next, metAt: 99 }, { ...holder, aliveAt: 0 }), false, "an older script that outlived a reload");
  assert.equal(provesHolderGone(next, { ...holder, aliveAt: Infinity }), false, "the holder is listening right now");
  assert.equal(provesHolderGone({ ...next, id: "old" }, holder), false, "itself");
  assert.equal(provesHolderGone(next, { ...holder, id: "" }), false, "nobody leads");
});

function settle(taken, safariClosed = false) {
  const seen = { again: [], failed: {} };
  seen.log = settleCommands({
    taken, safariClosed,
    again: (ids) => seen.again.push(...ids),
    fail: (id, error) => { seen.failed[id] = error; },
  });
  return seen;
}

test("what changes nothing is sent again once, in its order, and anything else is never repeated", () => {
  const { again, failed, log } = settle([
    { id: "1", type: "snapshot", reads: true },
    { id: "2", type: "click", reads: false },
    { id: "3", type: "read_page", reads: true },
    { id: "4", type: "list_tabs", reads: true, sentAgain: true },
  ]);
  assert.deepEqual(again, ["1", "3"]);
  assert.deepEqual(Object.keys(failed), ["2", "4"]);
  assert.equal(failed[2].message, MAY_HAVE_RUN);
  assert.deepEqual({ code: failed[2].code, ran: failed[2].ran, dispatched: failed[2].dispatched }, { code: "MAYBE_RAN", ran: "maybe", dispatched: true });
  assert.equal(failed[4].message, "The extension restarted twice in the middle of this command. Nothing changed: call it again in a moment");
  assert.equal(failed[4].ran, "no");
  assert.equal(log, "sent again: snapshot, read_page; ended without an answer: click, list_tabs");
});

test("after Safari was closed nothing is sent again: the tab is gone as well", () => {
  const { again, failed } = settle([{ id: "1", type: "snapshot", reads: true }, { id: "2", type: "click", reads: false }], true);
  assert.deepEqual(again, []);
  assert.match(failed[1].message, /^Safari was closed in the middle of this command, which changes nothing\./);
  assert.match(failed[2].message, /^Safari was closed in the middle of this command, so it may have run\. .* safari_new_tab$/);
});

test("with nothing to settle nothing is called and nothing is logged", () => {
  const { again, failed, log } = settle([]);
  assert.deepEqual([again, failed, log], [[], {}, ""]);
});

// ---------- the real server ----------

async function connected(t, options) {
  const server = await startServer(t, options);
  const extension = server.extension({ can: "bell" });
  const worker = await extension.load();
  assert.equal(worker.code, 200, server.log());
  return { server, extension, worker };
}

// An agent with a tab of its own: tool(name, args) acts in that tab.
async function agentWithTab(server, worker) {
  const agent = await server.agent();
  const receipt = "r".repeat(32);
  const opened = agent("safari_new_tab", { url: "https://example.com/" });
  await worker.serve({ tabIndex: 1, url: "https://example.com/", receipt });
  assert.equal((await opened).isError, false);
  return (tool, args = {}) => agent(tool, { receipt, ...args });
}

test("a click whose worker is gone fails at once, and the next worker is not given it", async (t) => {
  const { server, extension, worker } = await connected(t);
  const click = server.send("click", { selector: "#buy" });
  await worker.take(); // and then Safari ends it
  const startedAt = Date.now();
  const next = await extension.load();
  assert.equal(next.code, 200, "it leads at once, although the old one was heard of a moment ago");
  assert.deepEqual(await click, { error: MAY_HAVE_RUN, dispatched: true, code: "MAYBE_RAN", ran: "maybe" });
  assert.ok(Date.now() - startedAt < 5000);

  const later = server.send("get_url");
  assert.equal((await next.serve("https://example.com/")).type, "get_url", "the click is not in the queue");
  await later;
  assert.match(server.log(), /the extension restarted in the middle of a command; ended without an answer: click/);
  assert.equal((await worker.poll()).code, 423, "an old one that comes back after all is turned away");
});

test("a read whose worker is gone is answered by the next one, and is not sent a third time", async (t) => {
  const { server, extension, worker } = await connected(t);
  const read = server.send("read_page");
  const first = await worker.take();
  const second = await extension.load();
  assert.equal((await second.serve({ text: "hello" })).id, first.id, "the same command");
  assert.deepEqual(await read, { result: { text: "hello" } });
  assert.match(server.log(), /sent again: read_page/);

  const again = server.send("read_page");
  await second.take();
  const third = await extension.load();
  await third.take();
  await extension.load();
  const { error, ran } = await again;
  assert.match(error, /restarted twice .* Nothing changed/);
  assert.equal(ran, "no");
});

test("one that was met while the leader still listened proves nothing when that request is over", async (t) => {
  const { server, extension, worker } = await connected(t);
  const asks = worker.poll();
  await server.secs(0.2);
  const older = await extension.load(); // a script of this extension that outlived a reload
  assert.equal(older.code, 423, "the leader listens");
  const click = server.send("click", { selector: "#buy" });
  const command = (await asks).body;
  assert.equal((await extension.load(older.id)).code, 423, "the leader was heard of after it");
  await worker.answer(command, "clicked");
  assert.deepEqual(await click, { result: "clicked" });

  const last = worker.poll();
  await server.secs(0.2);
  const another = await extension.load();
  assert.equal(another.code, 423);
  last.catch(() => {});
  last.gone(); // Safari has ended the leader
  await server.secs(0.2);
  assert.equal((await extension.load(another.id)).code, 423);
  assert.equal((await extension.load()).code, 200, "one that comes after it has taken its place");
});

test("a worker of another profile never proves anything, and waits as before", async (t) => {
  const { server, worker } = await connected(t);
  const click = server.send("click", { selector: "#buy" });
  const command = await worker.take();
  assert.equal((await server.extension({ can: "bell" }).load()).code, 423);
  await worker.answer(command, "clicked");
  assert.deepEqual(await click, { result: "clicked" });
});

test("the agent hears it in the same words, also through the server of a second client", async (t) => {
  const { server, extension, worker } = await connected(t);
  const tool = await agentWithTab(server, worker);
  const click = tool("safari_click", { selector: "#buy" });
  await worker.take();
  const next = await extension.load();
  const { text, isError } = await click;
  assert.equal(isError, true);
  assert.ok(text.includes(MAY_HAVE_RUN), text);
  assert.doesNotMatch(text, /unavailable|AppleScript/);

  const second = await startServer(t, { mac: server.mac, port: server.port });
  await second.until("the first server's extension", () => second.log().includes("proxy mode enabled"));
  const fill = second.send("get_title"); // through the bridge, which is the first server's
  await next.serve("Example");
  await fill;
  const other = await agentWithTab(second, next);
  const press = other("safari_press_key", { key: "Enter" });
  await next.take();
  await extension.load();
  assert.ok((await press).text.includes(MAY_HAVE_RUN), `${server.log()}\n${second.log()}`);
});

test("a tool that only reads through page scripts asks once more", async (t) => {
  const { server, extension, worker } = await connected(t);
  const tool = await agentWithTab(server, worker);
  const tables = tool("safari_extract_tables");
  assert.equal((await worker.take()).type, "evaluate");
  const next = await extension.load();
  assert.equal((await next.serve("[]")).type, "evaluate");
  assert.equal((await tables).isError, false, server.log());

  // A page tool that acts does not.
  const upload = tool("safari_set_local_storage", { key: "a", value: "b" });
  await next.take();
  await extension.load();
  assert.ok((await upload).text.includes(MAY_HAVE_RUN));
});

test("Safari quits in the middle of a click: the caller hears that, and Safari is not opened for it", async (t) => {
  const mac = makeMac(t);
  const { server, worker } = await connected(t, { mac });
  const click = server.send("click", { selector: "#buy" });
  await worker.take();
  await mac.quitSafari();
  await server.skip(20); // nothing is heard of the worker, so the server looks
  const { error, ran } = await click;
  assert.match(error, /^Safari was closed in the middle of this command, so it may have run\./);
  assert.equal(ran, "maybe");
  assert.deepEqual(mac.done(), []);
});

test("on a Mac in another language a command that takes a while is not given up, and nobody opens the Safari that is open", async (t) => {
  const mac = makeMac(t);
  const { server, worker } = await connected(t, { mac, env: { LC_ALL: "he_IL.UTF-8" } }); // ps writes its dates in Hebrew
  const click = server.send("click", { selector: "#buy" });
  const command = await worker.take();
  await server.secs(3); // long enough for the server to look whether Safari is still there
  await worker.answer(command, "Clicked");
  assert.deepEqual(await click, { result: "Clicked" }, server.log());
  assert.deepEqual(mac.done(), []);
});
