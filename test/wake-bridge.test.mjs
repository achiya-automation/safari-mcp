#!/usr/bin/env node
/**
 * A command wakes an extension that Safari has unloaded, seen from the outside: the real server, a
 * scripted extension and a scripted Safari (wake-lab.mjs). What wake.js decides, and when, is tested
 * with a clock of its own in wake.test.mjs.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { controlKey } from "../src/control.js";
import { signedClient } from "./control-harness.mjs";
import { makeMac, startServer } from "./wake-lab.mjs";

const NEW = "bell,lanes,show,control"; // what a current extension tells /connect

// It has worked here before, and then Safari unloaded it: half a minute without an event.
async function asleep(server, extension) {
  const worker = await extension.load();
  assert.equal(worker.code, 200, server.log());
  const first = server.send("get_url");
  await worker.serve("https://example.com/");
  assert.deepEqual(await first, { result: "https://example.com/" });
  await server.skip(40);
  return worker;
}

// "the extension woke with the bell in 41 ms (wake 12 ms, …" → 41
function lastWake(server) {
  const found = [...server.log().matchAll(/the extension woke (.*?) in (\d+) ms/g)].pop();
  return found && { how: found[1], ms: Number(found[2]) };
}

test("a command rings the bell, and the extension answers it at once", async (t) => {
  const server = await startServer(t);
  const extension = server.extension({ can: NEW });
  const old = await asleep(server, extension);
  assert.equal(old.wake, "bell", "/connect says how it will be woken");
  const bell = extension.bell();
  await server.did();

  const click = server.send("click", { selector: "#buy" });
  const rung = await bell;
  assert.equal(rung.code, 200);
  assert.deepEqual(Object.keys(rung.body), ["ring"], "it says only: ask. No command, no tab, no receipt");
  const worker = await extension.load();
  assert.equal((await worker.serve("clicked")).type, "click");
  assert.deepEqual(await click, { result: "clicked" });

  await server.until("the log line", () => lastWake(server));
  assert.equal(lastWake(server).how, "with the bell");
  assert.ok(lastWake(server).ms < 2000, server.log()); // how long the bell has before a page is opened
  assert.deepEqual(server.mac.done(), [], "no page was opened");
  assert.deepEqual((await server.did()).processes, [], "and no process started");
});

test("an extension from before the bell is woken by a local page that opens once and closes again", async (t) => {
  const server = await startServer(t);
  const extension = server.extension(); // offers nothing to /connect
  await asleep(server, extension);
  const url = `http://127.0.0.1:${server.port}/wake`;

  // Two sessions call at the same moment. One page serves both.
  const calls = Promise.all([server.send("click", { selector: "#one" }), server.send("click", { selector: "#two" })]);
  await server.until("the page", () => server.mac.done().length);
  assert.deepEqual(server.mac.done(), [`page opened ${url}`]);
  const page = await server.get("/wake");
  assert.equal(page.code, 200);
  assert.match(page.body, /closes by itself/);

  const worker = await extension.load(); // the page's load is the event
  await worker.serve("one");
  await server.until("the page to close", () => server.mac.done().length > 1);
  await worker.serve("two");
  assert.deepEqual(await calls, [{ result: "one" }, { result: "two" }]);
  assert.deepEqual(server.mac.done(), [`page opened ${url}`, "page closed"]);
  assert.equal(lastWake(server).how, "with a local page");
  assert.ok(lastWake(server).ms < 5000, server.log()); // a quarter of a second on a Mac that has time
});

test("Safari is opened once, behind the app in front, and the command that waited is answered", async (t) => {
  const mac = makeMac(t);
  const server = await startServer(t, { mac });
  await asleep(server, server.extension({ can: NEW }));
  await mac.quitSafari();

  const call = server.send("new_tab", { url: "https://example.com/" });
  await server.until("Safari", () => mac.done().length);
  assert.deepEqual(mac.done(), ["open -g -a Safari"]);
  // The new Safari loads its extensions by itself, and each has a new origin.
  const worker = await server.extension({ can: NEW }).load();
  assert.equal(worker.code, 200, server.log());
  assert.equal((await worker.serve({ tabId: 5 })).type, "new_tab");
  assert.deepEqual(await call, { result: { tabId: 5 } });
  assert.deepEqual(mac.done(), ["open -g -a Safari"]);
  assert.equal(mac.front(), "com.example.Editor");
});

test("a profile whose window is closed is given one by the command that opens it", async (t) => {
  const mac = makeMac(t);
  const opener = mac.program("opener", 'echo "a window for $1" >> done; rm closed');
  const server = await startServer(t, { mac, env: { SAFARI_MCP_OPEN_WINDOW_CMD: opener } });
  const extension = server.extension();
  await asleep(server, extension);
  mac.set("closed");
  const call = server.send("click", { selector: "#buy" });
  await server.until("the window", () => mac.done().length);
  await (await extension.load()).serve("clicked"); // a new window is an event too
  assert.deepEqual(await call, { result: "clicked" });
  assert.deepEqual(mac.done(), ["a window for Agents"]);
});

test("a page that brings Safari forward does not keep it there", async (t) => {
  const mac = makeMac(t);
  mac.set("jumps");
  const server = await startServer(t, { mac });
  const extension = server.extension();
  await asleep(server, extension);
  const call = server.send("click", { selector: "#buy" });
  await server.until("the app that was in front", () => mac.done().includes("front com.example.Editor"));
  assert.equal(mac.front(), "com.example.Editor");
  await (await extension.load()).serve();
  await call;
});

test("on a locked screen the page opens in the window that was proven before, and in no other", async (t) => {
  const mac = makeMac(t);
  const server = await startServer(t, { mac });
  const extension = server.extension();
  await asleep(server, extension);
  mac.set("locked");
  const call = server.send("click", { selector: "#buy" });
  await server.until("the page", () => mac.done().length);
  await (await extension.load()).serve("clicked");
  assert.deepEqual(await call, { result: "clicked" });

  // The same window also proves the profile of an extension that is here for the first time.
  const newcomer = server.extension();
  assert.deepEqual(await newcomer.prove(), { match: true });
  assert.equal((await newcomer.prove("Personal")).inconclusive, true, "it says nothing about any other profile");
});

test("a server that started on a locked screen knows no window, and guesses none", async (t) => {
  const mac = makeMac(t);
  mac.set("locked");
  const server = await startServer(t, { mac });
  assert.equal((await server.extension().prove()).inconclusive, true);
  const call = server.send("new_tab");
  await server.secs(2);
  assert.deepEqual(mac.done(), []);
  mac.set("locked", false);
  assert.deepEqual(await server.extension().prove(), { match: true });
  await (await server.extension().load()).serve("opened");
  assert.deepEqual(await call, { result: "opened" });
});

test("SAFARI_MCP_WAKE stops at an earlier way", async (t) => {
  const mac = makeMac(t);
  const tab = await startServer(t, { mac, env: { SAFARI_MCP_WAKE: "tab" } });
  const extension = tab.extension({ can: NEW });
  assert.equal((await extension.load()).wake, "tab");
  assert.deepEqual((await extension.bell()).body, { retire: true }, "its page is told to go");
  await tab.stop();

  const legacy = await startServer(t, { mac, env: { SAFARI_MCP_WAKE: "legacy" } });
  const again = legacy.extension({ can: NEW });
  assert.equal((await asleep(legacy, again)).wake, "legacy");
  assert.deepEqual((await again.bell()).body, { retire: true });
  const call = legacy.send("click", { selector: "#buy" });
  await legacy.secs(1);
  assert.deepEqual(mac.done(), [], "only the extension's own alarm brings it back");
  await (await again.load()).serve("clicked");
  assert.deepEqual(await call, { result: "clicked" });
});

test("safari_doctor says how the extension is woken, that it sleeps, and how long the last wake took", async (t) => {
  const server = await startServer(t);
  const extension = server.extension({ can: NEW });
  await asleep(server, extension);
  const bell = extension.bell();
  const call = server.send("click", { selector: "#buy" });
  await bell;
  await (await extension.load()).serve();
  await call;
  extension.bell(); // the page asks again at once
  await server.skip(40);
  const { text } = await (await server.agent())("safari_doctor");
  assert.match(text, /profile "Agents" verified .*\(asleep until the next command\)/);
  assert.match(text, /wake: bell, held, so a command wakes the extension at once/);
  assert.match(text, /last wake: \d+ s ago, with the bell in \d+ ms/);
});

test("without a profile a call waits for an extension that comes back, and not for one that was never here", async (t) => {
  const server = await startServer(t, { profile: "", speed: 5 }); // so that it is soon known to be silent
  const agent = await server.agent();
  await agent("safari_list_tabs");
  assert.deepEqual(server.mac.done(), [], "AppleScript was asked at once, and no page opened");

  // An extension from before the bell: silent for half a minute, it counts as gone.
  const extension = server.extension();
  await asleep(server, extension);
  await server.until("the silence to be noticed", () => server.log().includes("Extension disconnected (HTTP poll timeout)"));
  await server.hurry(1); // a call waits 8 seconds, and a busy Mac needs some of them
  const call = agent("safari_list_tabs");
  await server.until("the page", () => server.mac.done().length);
  const worker = await extension.load();
  assert.equal((await worker.serve([{ index: 1, title: "From the extension", url: "https://example.com/" }])).type, "list_tabs");
  const { text, isError } = await call;
  assert.equal(isError, false, text);
  assert.match(text, /From the extension/);
});

test("a pause is seen at once in the toolbar of every profile, and a step of an agent only in its own", async (t) => {
  const server = await startServer(t);
  const agents = server.extension({ can: NEW });
  await asleep(server, agents);
  const elsewhere = server.extension({ can: NEW }); // a profile where nobody works
  const person = signedClient(server.port, controlKey(server.mac.secret(".safari-mcp-bridge-token")));
  // Without a ring a page is answered only after 50 seconds, with nothing.
  const rung = async (bell) => Object.keys((await Promise.race([bell, server.secs(10)]))?.body || {});

  let icon = elsewhere.bell("idle");
  let bell = agents.bell();
  assert.equal((await person("POST /control/v1/pause/30")).code, 200);
  assert.deepEqual(await Promise.all([rung(bell), rung(icon)]), [["ring"], ["ring"]], "the extension rests in both");

  icon = elsewhere.bell("idle");
  bell = agents.bell();
  assert.equal((await person("POST /control/v1/resume")).code, 200);
  assert.deepEqual(await Promise.all([rung(bell), rung(icon)]), [["ring"], ["ring"]], "and when it is over");

  icon = elsewhere.bell("idle");
  const call = server.send("click", { selector: "#buy" });
  await (await agents.load()).serve("clicked");
  assert.deepEqual(await call, { result: "clicked" });
  assert.equal(await Promise.race([icon, server.secs(0.5)]), undefined, "a profile where nobody works is left alone");
});

test("while nobody works, a server starts no process and runs no timer", async (t) => {
  const tenMinutes = async (options, use = async (_server) => {}) => {
    const server = await startServer(t, options);
    await use(server);
    await server.skip(5 * 60); // so long some of what a tool call starts goes on
    await server.hurry(120);
    await server.secs(2 * 60);
    await server.did();
    await server.secs(10 * 60);
    return server.did();
  };
  const current = (server) => asleep(server, server.extension({ can: NEW }));
  const older = (server) => asleep(server, server.extension());
  // The page of the extension asks for the bell again each time it was answered.
  const withBell = async (server) => {
    const extension = server.extension({ can: NEW });
    await asleep(server, extension);
    (async () => { while ((await extension.bell()).code === 204); })().catch(() => {}); // until the server ends
  };
  const [bell, ...others] = await Promise.all([
    tenMinutes({}, withBell), tenMinutes({}, current), tenMinutes({}, older), tenMinutes({}),
    tenMinutes({ profile: "" }, current), tenMinutes({ profile: "" }, older), tenMinutes({ profile: "" }),
  ]);
  for (const [i, did] of others.entries()) assert.deepEqual(did, { processes: [], timers: [] }, `case ${i + 1}`);
  // Held for 50 seconds each time, because Safari gives up on a request after 60: about 12 times. Fewer
  // when a busy Mac lets the page wait before it can ask again, which this clock counts 120 times.
  assert.deepEqual(bell.processes, []);
  assert.ok(bell.timers.length >= 4 && bell.timers.length <= 16, `${bell.timers.length} timers`);
  assert.ok(bell.timers.every((from) => from.includes("/wake.js")), bell.timers.join("\n"));
});
