// The person's side in the whole server: index.js itself, a real MCP client, a scripted extension, and nobody's
// Safari. What control.js and jobs.js do on their own is in their own tests; this is about where index.js asks them.
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { controlCommand } from "../src/control-client.js";
import { controlKey } from "../src/control.js";
import { SAFARI_EXTENSION_STORAGE_GLOB } from "../src/worker-ledger.js";
import { call, fakeExtension, freePort, makeMac, signedClient, wholeServer } from "./control-harness.mjs";

const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });
const PAUSED = /^PAUSED_BY_USER until \d\d:\d\d\. The user paused browser agents; nothing was done\. Do not retry/;

/** One server with an extension, given to every test in turn. */
let mac, server, extension, agent;
test.before(async () => {
  mac = makeMac();
  mac.safariRuns();
  server = await wholeServer({ mac, port: await freePort() });
  extension = await fakeExtension(server);
  agent = await server.agent();
});
test.afterEach(() => server.ask("POST /control/v1/resume"));
test.after(async () => {
  extension?.stop();
  await server?.stop();
  mac?.remove();
});
const receiptOf = (reply) => JSON.parse(reply.text).receipt;
const APP = "open -g safari-mcp-app:notices";
const appStarts = () => mac.called().filter((one) => one === APP).length;
// Asking which app is in front, or what this process is allowed to do, touches no page.
const reachesSafari = (one) => /^(?:osascript|open|screencapture|safari-helper)\b/.test(one) && one !== APP &&
  !/^safari-helper .*"(?:getFrontApp|preflight)"|do JavaScript "1" in document 1/.test(one);
// A busy Mac holds every request up. So what one takes that asks for nothing is measured just before and taken off, and
// the best of ten counts. A wait in the server itself would show in each of them.
async function quickly(by, name, args) {
  const replies = [];
  const took = [];
  while (took.length < 10 && !(took.at(-1) < 100)) {
    const nothing = await by.ping();
    replies.push(await by(name, args));
    took.push(replies.at(-1).ms - nothing);
  }
  assert.ok(took.at(-1) < 100, `${name} took ${took.map((ms) => Math.round(ms)).join(", ")} ms`);
  return replies[0];
}
const newTab = async (args = {}, by = agent) => receiptOf(await by("safari_new_tab", { url: "https://example.com/", ...args }));

test("the control key opens these routes and nothing else, and nothing else opens them", async () => {
  const { port, httpPort, token, ask } = server;
  const peerToken = readFileSync(join(mac.home, ".safari-mcp-proxy-token"), "utf8").trim();
  assert.equal((await ask("GET /control/v1/status")).code, 200);
  for (const headers of [{}, { "x-safari-mcp-token": token }, { "x-local-token": peerToken }, { authorization: `Bearer ${token}` }]) {
    assert.equal((await call(port, "GET", "/control/v1/status", headers)).code, 401);
    assert.equal((await call(port, "POST", "/control/v1/pause/0", headers)).code, 401);
  }
  await assert.rejects(signedClient(port, token)("GET /control/v1/status"), /does not hold the key/);
  assert.equal((await ask("GET /control/v1/status", { key: token })).code, 401, "signed with the bridge token itself");
  assert.equal((await server.status()).paused, null, "none of these paused anything");

  // A web page is turned away before the key is looked at, and the port of the MCP server knows no such route.
  assert.equal((await call(port, "GET", `/control/v1/challenge?c=${"ab".repeat(24)}`, { origin: "https://evil.example" })).code, 403);
  assert.equal((await ask("GET /control/v1/status", { headers: { origin: "https://evil.example" } })).code, 403);
  assert.notEqual((await call(httpPort, "GET", "/control/v1/status")).code, 200);

  // The other way round: what the control key signs is no extension and no other server.
  const worker = { origin: "safari-web-extension://0123ABCD-test" };
  for (const line of ["GET /poll", "POST /heartbeat", "POST /connect?verifier=existing-tab-v1&protocol=popup-opener-lease-v2"]) {
    assert.equal((await ask(line, { headers: worker, signPath: line.split(" ")[1].split("?")[0] })).code, 401, line);
  }
  assert.equal((await call(port, "POST", "/proxy-command", { "x-local-token": controlKey(token) }, "{}")).code, 403);
});

test("a person sees what an agent is doing in words and host names, and never an address, a title or a receipt", async () => {
  extension.answers.new_tab = ({ url }) => ({ title: "Secret title", safeUrl: url, receipt: "R".repeat(8) + "abcdefgh12345678ijkl", tabIndex: 1 });
  const receipt = await newTab({ url: "https://clinic.example/private/path?token=abc123", task: "Booking an appointment" });
  delete extension.answers.new_tab;
  const status = await server.status();
  const job = status.jobs.find((one) => one.host === "clinic.example");
  assert.deepEqual([job.agent, job.task, job.doing], ["Claude", "Booking an appointment", "opening"]);
  assert.deepEqual([status.state, status.agent, status.sessions], ["working", "Claude", 1]);
  const all = JSON.stringify(status);
  for (const secret of ["private", "path", "token", "abc123", "Secret title", receipt, server.token, mac.root]) assert.ok(!all.includes(secret), secret);

  await agent("safari_read_page", { receipt });
  assert.equal((await server.status()).jobs.find((one) => one.id === job.id).doing, "reading");
  await agent("safari_close_tab", { receipt });
  const after = await server.status();
  assert.equal(after.jobs.some((one) => one.id === job.id), false);
  assert.deepEqual([after.done[0].task, after.done[0].host], ["Booking an appointment", "clinic.example"]);
});

test("during a pause a call is answered in under 100 ms and nothing reaches the extension", async () => {
  const receipt = await newTab();
  const { body: paused } = await server.ask("POST /control/v1/pause/30");
  assert.deepEqual([paused.state, paused.paused.by], ["paused", "user"]);
  const before = extension.commands.length;
  for (const [name, args] of [["safari_read_page", { receipt }], ["safari_new_tab", { url: "https://example.com/" }], ["safari_list_tabs", {}],
    ["safari_evaluate", { receipt, script: "1" }], ["safari_run_script", { steps: [{ action: "readPage", args: {} }] }], ["safari_reload_extension", {}]]) {
    const reply = await quickly(agent, name, args);
    assert.match(reply.text, PAUSED, name);
    assert.equal(reply.isError, true, name);
  }
  assert.equal(extension.commands.length, before);
  assert.equal((await server.status()).held, 1, "one agent was refused, however often it asked");

  // How things stand, and closing one's own page, work all the same.
  assert.match((await agent("safari_doctor")).text, /Pause: ON, until \d\d:\d\d\. Only the user ends it, in Safari's toolbar or in a terminal with: npx safari-mcp resume\./);
  assert.equal((await agent("safari_close_tab", { receipt })).isError, false);
  assert.equal(extension.sent("close_tab").at(-1).payload.receipt, receipt);

  const { body: resumed } = await server.ask("POST /control/v1/resume");
  assert.equal(resumed.paused, null);
  assert.equal((await agent("safari_new_tab", { url: "https://example.com/" })).isError, false);
});

test("a call that waits for the extension hears of the pause at once, and never runs", async () => {
  const receipt = await newTab();
  extension.asleep = true;
  await server.until("the poll that was still open", async () => { await agent("safari_doctor"); return true; });
  // The open poll takes one command. The next one finds nobody and waits.
  const first = agent("safari_read_page", { receipt });
  await Promise.race([first, sleep(3000)]);
  const second = agent("safari_read_page", { receipt });
  await sleep(500);
  const before = extension.sent("read_page").length;
  const pausedAt = performance.now();
  await server.ask("POST /control/v1/pause/0");
  const reply = await second;
  assert.match(reply.text, /^PAUSED_BY_USER until the user resumes\. The user paused browser agents; nothing was done\./);
  assert.ok(performance.now() - pausedAt < 3000, "at once, where it used to wait for 30 s and more");
  await first;
  extension.asleep = false;
  await server.ask("POST /control/v1/resume");
  await sleep(300);
  assert.equal(extension.sent("read_page").length, before, "the refused call did not run after the pause either");
});

test("a script stops at the step where the pause began, and says so", async () => {
  const receipt = await newTab();
  extension.answers.read_page = async () => { await server.ask("POST /control/v1/pause/60"); return JSON.stringify({ title: "", url: "", text: "read" }); };
  const clicks = extension.sent("click").length;
  const reply = await agent("safari_run_script", { steps: [
    { action: "readPage", args: { receipt } }, { action: "click", args: { receipt, selector: "#pay" } }, { action: "click", args: { receipt, selector: "#pay" } },
  ] });
  delete extension.answers.read_page;
  assert.match(reply.text, /PAUSED_BY_USER until \d\d:\d\d\. The user paused browser agents while this call was running: what had already started was finished, and nothing after it was done\./);
  assert.equal(reply.isError, true);
  assert.equal(extension.sent("click").length, clicks);
});

test("an agent asks the person, who sees the question and answers it with a press", async () => {
  const receipt = await newTab({ url: "https://www.linkedin.com/feed" });
  const { tools } = await agent.client.listTools();
  const tool = tools.find((one) => one.name === "safari_ask_person");
  assert.deepEqual([tool.inputSchema.required, tool.annotations], [["what"], { destructiveHint: false }]);

  const before = extension.commands.length;
  const waiting = agent("safari_ask_person", { receipt, what: "Sign in to LinkedIn at https://www.linkedin.com/login?next=abc" });
  await server.until("the question", async () => (await server.status()).asks.length === 1);
  const status = await server.status();
  const [question] = status.asks;
  assert.deepEqual([status.state, question.what, question.host], ["waiting", "Sign in to LinkedIn at linkedin.com", "linkedin.com"]);
  assert.equal(status.jobs.find((job) => job.host === "linkedin.com").doing, "waiting");
  const { code, body } = await server.ask(`POST /control/v1/ask/${question.id}/done`);
  assert.deepEqual([code, body.asks], [200, []]);
  const reply = await waiting;
  assert.match(reply.text, /^done: the person says it is taken care of\. Look at the page again/);
  assert.equal(reply.isError, false);
  assert.equal(extension.commands.length, before, "asking does nothing in the page");
  assert.equal((await server.ask(`POST /control/v1/ask/${question.id}/done`)).code, 409, "answered once");
  await agent("safari_close_tab", { receipt });
});

test("a question that stays open starts the app in the background, once, and the end of that job is told as well", async () => {
  const asOne = (notice) => [notice.kind, notice.what, notice.host];
  const receipt = await newTab({ url: "https://clinic.example/", task: "Booking an appointment" });
  assert.deepEqual([(await server.status()).notify, appStarts()], ["needs", 0]);
  const waiting = agent("safari_ask_person", { receipt, what: "The code from your phone" });
  await server.until("the app", () => appStarts() === 1);
  const { notices, asks } = await server.status();
  assert.deepEqual(notices.map(asOne), [["ask", "The code from your phone", "clinic.example"]]);
  assert.deepEqual([notices[0].id, notices[0].since], [asks[0].id, asks[0].since]);
  assert.deepEqual((await server.ask(`POST /control/v1/ask/${asks[0].id}/done`)).body.notices, []);
  await waiting;
  await agent("safari_close_tab", { receipt });
  assert.deepEqual((await server.status()).notices.map(asOne), [["done", "Booking an appointment", "clinic.example"]]);
  assert.equal(appStarts(), 1, "at most once in five seconds");
  await server.until("the app for the next one", () => appStarts() === 2);
});

test("an agent that ends with its pages open has finished as well", async () => {
  const other = await server.agent("some-other-client");
  const receipt = await newTab({ url: "https://last.example/", task: "Checking the timetable" }, other);
  await newTab({ url: "https://other.example/" }, other); // closed after it, so the status is made up in between
  const waiting = other("safari_ask_person", { receipt, what: "Pick a day" });
  await server.until("the question", async () => (await server.status()).asks.length === 1);
  await server.ask(`POST /control/v1/ask/${(await server.status()).asks[0].id}/done`);
  await waiting;
  // Off and on again empties the list, else this joins what was told a moment ago.
  for (const choice of ["off", "needs"]) await server.ask(`POST /control/v1/notify/${choice}`);
  const before = appStarts();
  let seen = await server.status();
  extension.answers.close_tab = async () => { await sleep(300); return "Tab closed"; };
  await other.client.transport.terminateSession();
  // Whoever watches sees the pages go one after the other, with no call of an agent to bring the news.
  for (const began = Date.now(); seen.jobs.some((job) => /^(?:last|other)\.example$/.test(job.host));) {
    seen = (await server.ask(`GET /control/v1/watch/${seen.rev}`)).body;
    assert.ok(Date.now() - began < 10_000, "at once, and not at the end of a watch of 25 s");
  }
  delete extension.answers.close_tab;
  assert.equal(seen.notices.at(-1).what, "Checking the timetable");
  await server.until("the app", () => appStarts() === before + 1);
});

test("every poll reply names the revision of the status, so the extension knows when to look", async () => {
  const { rev } = await server.status();
  assert.ok(rev > 0);
  await server.ask("POST /control/v1/pause/0");
  await server.ask("POST /control/v1/resume");
  const then = (await server.status()).rev;
  assert.ok(then >= rev + 2);
  await newTab(); // a command takes the open poll back with it
  await server.until("a poll with the new revision", () => extension.revisions.at(-1) >= then);
});

test("a second server on the same Mac obeys the pause, and the one with the extension lists what its agents do", async () => {
  const second = await wholeServer({ mac, port: server.port });
  try {
    assert.match(second.log(), /in use/);
    const other = await second.agent("some-other-client");
    const receipt = await newTab({ url: "https://second.example/a/b", task: "Reading the news" }, other);
    const job = (await server.status()).jobs.find((one) => one.host === "second.example");
    assert.deepEqual([job?.agent, job?.task], ["some-other-client", "Reading the news"]);
    const seen = extension.commands.length;
    await server.ask("POST /control/v1/pause/120");
    await sleep(300); // it looks at the record four times a second
    assert.match((await quickly(other, "safari_read_page", { receipt })).text, PAUSED);
    assert.equal(extension.commands.length, seen);
    await server.until("the refused agent on the list", async () => (await server.status()).held === 1);
    await server.ask("POST /control/v1/resume");
    await sleep(300);
    assert.equal((await other("safari_read_page", { receipt })).isError, false);
    await other("safari_close_tab", { receipt });
  } finally {
    await second.stop();
  }
});

test("an extension that draws the agent's pointer hears what the agent waits for, and that the person stopped it", async () => {
  const port = await freePort();
  const host = await wholeServer({ mac, port });
  const drawing = await fakeExtension({ ...host, can: "lanes,pointer", answers: { pointer: () => ({ seen: true }) } });
  const [second, silent] = await Promise.all([
    wholeServer({ mac, port }),
    wholeServer({ mac, port: await freePort(), env: { SAFARI_MCP_POINTER: "off" } }),
  ]);
  const off = await fakeExtension({ ...silent, can: "lanes,pointer" });
  try {
    await newTab({}, await silent.agent());
    for (const [by, name] of [[await host.agent(), "Claude"], [await second.agent("some-other-client"), "some-other-client"]]) {
      const receipt = await newTab({ url: "https://bank.example/" }, by);
      const orders = () => drawing.sent("pointer").map((one) => one.payload).filter((order) => order.receipt === receipt);
      const waiting = by("safari_ask_person", { receipt, what: "Sign in to your bank", ref: "0_5" });
      await host.until("the question on the page", () => orders().length === 1);
      const [{ id }] = (await host.status()).asks;
      const [{ sessionId, ...order }] = orders();
      assert.deepEqual(order, { receipt, agent: name, state: "waiting", words: "Sign in to your bank", ask: id, ref: "0_5" });
      assert.equal(sessionId, drawing.sent("new_tab").at(-1).payload.sessionId);
      await host.ask(`POST /control/v1/ask/${id}/done`);
      assert.match((await waiting).text, /^done/);
      await host.until("the page without it", () => orders().length === 2);
      await host.ask("POST /control/v1/pause/0");
      await host.until("the pause on the page", () => orders().length === 3);
      await host.ask("POST /control/v1/resume");
      await host.until("its end", () => orders().length === 4);
      assert.deepEqual(orders().map((one) => one.state), ["waiting", "working", "stopped", "working"]);
      await sleep(300); // the other server looks at the record four times a second
      // The name beside every other command comes with the line that hands them out (lane.js).
      if (/_agentName\(command/.test(readFileSync(join(mac.app, "index.js"), "utf8"))) assert.equal(drawing.sent("new_tab").at(-1).agent, name);
      // And with it what the status calls the page, for the popover: a site can be open in more than one tab.
      const { jobs } = await host.status();
      await by("safari_close_tab", { receipt });
      assert.equal(drawing.sent("close_tab").at(-1).job, jobs.find((job) => job.host === "bank.example").id);
    }
    assert.deepEqual([off.sent("pointer"), extension.sent("pointer")], [[], []], "switched off, and an extension from before");
  } finally {
    for (const one of [drawing, off]) one.stop();
    await Promise.all([host, second, silent].map((one) => one.stop()));
  }
});

test("a question reaches its page although the extension slept, and once more when its script is a new one", async () => {
  const host = await wholeServer({ mac, port: await freePort() });
  const drawing = { ...host, can: "lanes,pointer", answers: { pointer: () => ({ seen: true }) } };
  const first = await fakeExtension(drawing);
  let next;
  try {
    const by = await host.agent();
    const receipt = await newTab({ url: "https://bank.example/" }, by);
    const told = (extension) => extension.sent("pointer").map((one) => `${one.payload.state}: ${one.payload.words}`);
    first.asleep = true;
    await by("safari_read_page", { receipt }); // the poll that was still open takes one command
    await sleep(8300); // the server counts it as away after eight seconds
    const waiting = by("safari_ask_person", { receipt, what: "Sign in to your bank" });
    await host.until("the question", async () => (await host.status()).asks.length === 1);
    await sleep(300);
    assert.deepEqual(told(first), []);
    first.asleep = false;
    await host.until("the question on the page", () => told(first).length === 1);

    // Safari ends the script as soon as nothing is open any more, and starts another one.
    first.stop();
    await by("safari_read_page", { receipt });
    next = await fakeExtension(drawing);
    await host.until("the question on the page once more", () => told(next).length === 1);
    assert.deepEqual([told(first), told(next)], [["waiting: Sign in to your bank"], ["waiting: Sign in to your bank"]]);
    await host.ask(`POST /control/v1/ask/${(await host.status()).asks[0].id}/done`);
    assert.match((await waiting).text, /^done/);
  } finally {
    for (const one of [first, next]) one?.stop();
    await host.stop();
  }
});

test("the person's commands in a terminal stop the agents, show the page and close it", async () => {
  let said, front = 0;
  const type = async (line) => {
    said = [];
    const say = (text) => said.push(text);
    const code = await controlCommand(line.split(" "), {
      env: { SAFARI_MCP_BRIDGE_PORT: String(server.port) }, home: mac.home, print: say, complain: say, inTerminal: true, bringSafari: async () => { front += 1; },
    });
    return [code, said.join("\n")];
  };
  const receipt = await newTab({ url: "https://clinic.example/" });
  assert.match((await type("status")).join(" "), /^0 Claude is working in .*clinic\.example/);
  assert.match((await type("pause 30")).join(" "), /^0 The agents are paused until \d\d:\d\d\. To let them go on: npx safari-mcp resume$/);
  assert.match((await agent("safari_read_page", { receipt })).text, PAUSED);
  assert.match((await type("status")).join(" "), /^0 The agents are paused until \d\d:\d\d, and one of them waits to go on\./);
  assert.deepEqual(await type("resume"), [0, "The agents can use Safari again."]);
  assert.equal((await agent("safari_read_page", { receipt })).isError, false);
  assert.deepEqual(await type("show-tabs"), [0, "The page is in front of you in Safari."]);
  assert.deepEqual([extension.sent("show_tab").map((one) => one.payload.receipt), front], [[receipt], 1]);
  const { open } = (await server.status()).tabs;
  assert.deepEqual(await type("close-tabs --all"), [0, open === 1 ? "Closed one page." : `Closed ${open} pages.`]);
  assert.ok(extension.sent("close_tab").some((one) => one.payload.receipt === receipt));
  assert.deepEqual(await type("close-tabs --all"), [0, "The agents have no page open."]);
});

test("a page nobody uses any more is closed by its receipt, and not while the person has paused the agents", async () => {
  const other = await wholeServer({ mac, port: await freePort(), env: { SAFARI_MCP_TAB_IDLE_MIN: "0.05" } });
  let browser;
  try {
    browser = await fakeExtension(other);
    const claude = await other.agent();
    const closed = () => browser.sent("close_tab").map((one) => one.payload.receipt);
    const first = await newTab({}, claude);
    await other.until("the first page's end", () => closed().length === 1);
    assert.equal((await other.status()).tabs.open, 0);
    const second = await newTab({}, claude);
    await other.ask("POST /control/v1/pause/0");
    await sleep(3700);
    assert.deepEqual(closed(), [first], "nobody could have used the page during the pause");
    await other.ask("POST /control/v1/resume");
    await other.until("the second page's end", () => closed().length === 2);
    assert.deepEqual(closed(), [first, second]);
  } finally {
    browser?.stop();
    await other.stop();
  }
});

test("nothing was done in the person's own Safari in any of this, except through the extension", () => {
  // The server asks Safari how many windows there are and which one belongs to the profile. If it changes anything
  // there, it is a page of its own.
  const own = `http://127.0.0.1:${server.port}/`;
  const changes = /\bdo JavaScript\b|\bset (?:the )?(?:URL|index|bounds|visible|frontmost|current tab)\b|\b(?:activate|make new|close|click|keystroke)\b/;
  const asked = mac.called().filter((one) => one !== APP && !one.includes(own));
  assert.ok(asked.some((one) => /\btell application\b/.test(one)), "it asked");
  assert.deepEqual(asked.filter((one) => changes.test(one) || /^(?:open|screencapture)\b/.test(one)), []);
});

test("without a profile there is another way into Safari, and a pause closes it in the middle of a call as well", async () => {
  const other = makeMac();
  other.safariRuns();
  const plain = await wholeServer({ mac: other, port: await freePort(), profile: "", env: { SAFARI_MCP_NOTICES: "off" } });
  const worker = await fakeExtension(plain);
  try {
    const claude = await plain.agent();
    const receipt = await newTab({}, claude);
    // The extension fails while the person presses the button. AppleScript would be tried next.
    const pauseThen = (then) => async () => { await plain.ask("POST /control/v1/pause/0"); return then(); };
    const fails = () => { throw new Error("The page did not answer"); };
    for (const [name, command, answer, args] of [
      ["safari_read_page", "read_page", fails, {}], ["safari_extract_meta", "evaluate", fails, {}],
      ["safari_native_click", "get_tab_locus", () => ({
        tabId: 1, windowId: 1, index: 1, windowTabCount: 1, url: "https://example.com/", title: "", active: true, activeTabTitle: "",
      }), { x: 5, y: 5 }],
    ]) {
      worker.answers[command] = pauseThen(answer);
      const before = other.called().filter(reachesSafari).length;
      const reply = await claude(name, { receipt, ...args });
      assert.match(reply.text, /PAUSED_BY_USER until the user resumes/, name);
      assert.equal(reply.isError, true, name);
      assert.deepEqual(other.called().filter(reachesSafari).slice(before), [], `${name} reached for Safari`);
      delete worker.answers[command];
      await plain.ask("POST /control/v1/resume");
    }
    // A script does its steps through AppleScript here. The one that runs finishes, and no other begins.
    const script = claude("safari_run_script", { steps: [{ action: "waitForTime", args: { ms: 2000 } }, { action: "waitForTime", args: { ms: 1 } }] });
    await plain.until("the script", async () => (await plain.status()).jobs.some((job) => job.doing === "running"));
    await sleep(300);
    await plain.ask("POST /control/v1/pause/0");
    assert.match((await script).text, /^PAUSED_BY_USER until the user resumes\. The user paused browser agents while this call was running/);
    assert.equal((await plain.status()).notify, "off");
  } finally {
    worker.stop();
    await plain.stop();
    other.remove();
  }
});

test("the switch in the toolbar of an older extension stops the agents too, although it tells the server nothing", async () => {
  const other = makeMac();
  // What Safari keeps for the extension in one profile, where worker-ledger.js looks for it.
  const store = join(other.home, SAFARI_EXTENSION_STORAGE_GLOB, "0123-ABCD", "com.achiya-automation.safari-mcp.Extension (0123)");
  mkdirSync(store, { recursive: true });
  execFileSync("/usr/bin/sqlite3", [join(store, "LocalStorage.db"), "CREATE TABLE extension_storage (key TEXT, value TEXT);" +
    `INSERT INTO extension_storage VALUES ('mcpVerifiedProfile','"Agents"'),('mcpStatus','"paused"'),('_heartbeat','${Date.now()}');`]);
  const old = await wholeServer({ mac: other, port: await freePort() });
  try {
    const reply = await (await old.agent())("safari_new_tab", { url: "https://example.com/" });
    assert.match(reply.text, /^PAUSED_BY_USER until the user resumes\./);
    assert.ok(reply.ms < 15_000, `${Math.round(reply.ms)} ms, where a call used to wait for the extension for 30 s and more`);
    assert.equal((await old.status()).state, "paused");
  } finally {
    await old.stop();
    other.remove();
  }
});
