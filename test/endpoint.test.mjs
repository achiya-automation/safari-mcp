#!/usr/bin/env node
/**
 * POST /cli, the way in for the command line, without a server around it: who may use it, what it answers, and when the
 * tabs of a shell that nobody hears of any more are closed. How the commands do on the whole server is in
 * command-line.test.mjs.
 *
 * Run:  node --test test/endpoint.test.mjs
 */
import assert from "node:assert/strict";
import { AsyncLocalStorage } from "node:async_hooks";
import { EventEmitter } from "node:events";
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mock, test } from "node:test";
import { z } from "zod";
import { announce, createCommandLine } from "../src/endpoint.js";

const CALLER = "0123456789abcdef";
const SESSION = `cli:${CALLER}`;
const URL_ = "https://shop.test/basket";
const text = (what) => ({ content: [{ type: "text", text: what }] });

/** A server with one shell's tabs in a list, and tools that a test writes. */
function door({ handlers = {}, ends = async () => true, closedHow = {}, renewed = {}, ...more } = {}) {
  const open = new Map(); // session → [[key, { receipt, url }]]
  const context = new AsyncLocalStorage();
  const ended = [];
  const ran = [];
  const tabsOf = (session) => open.get(session) || [];
  const fresh = (receipt) => renewed[receipt] || receipt;
  const tool = (name, shape = {}) => [`safari_${name}`, {
    description: name, shape: { ...shape, receipt: z.string().optional() },
    handler: async (args) => { ran.push({ name, args, by: context.getStore() }); return handlers[name] ? handlers[name](args) : text(`${name} did it`); },
  }];
  const tools = new Map([tool("read_page"), tool("click", { selector: z.string().optional() }), tool("evaluate", { script: z.string() }), tool("screenshot"), tool("close_tab"), tool("doctor")]);
  const here = { closes: false, run: (work) => work(), leave: async () => true };
  let signal;
  const line = createCommandLine({
    authorized: (req) => req.headers["x-local-token"] === "right", maxBody: 2000, context, tabsOf, fresh,
    forget: (receipt) => { for (const [session, tabs] of open) open.set(session, tabs.filter(([, tab]) => tab.receipt !== receipt)); },
    asks: () => false, howItClosed: (receipt) => closedHow[receipt] || "", safeUrl: (url) => String(url).replace(/code=\w+/, "code=[redacted]"),
    endSession: async (session, why) => {
      ended.push({ session, why });
      const closed = await ends(session);
      if (closed) open.delete(session);
      return closed;
    },
    hostFor: (given) => {
      signal = given;
      return {
        tools, here, look: async () => here, cancelled: given, current: () => tabsOf(SESSION).at(-1)?.[1].receipt || "", fresh, missed: (reply) => /^Element not found/.test(reply),
        noteTask() {}, now: () => Date.now(), sleep: async () => {}, state: async () => ({ ready: "complete text" }), glance: async () => ({}), address: async () => URL_,
        page: async () => ({ address: URL_, title: "Basket" }),
        open: async (url) => { const receipt = `R${ran.length}${tabsOf(SESSION).length}`; open.set(SESSION, [...tabsOf(SESSION), [`k-${receipt}`, { receipt, url }]]); return { receipt }; },
      };
    },
    ...more,
  });
  const send = (body, { token = "right", url = "/cli", method = "POST" } = {}) => {
    const req = Object.assign(new EventEmitter(), { method, url, headers: { "x-local-token": token }, setEncoding() {} });
    const res = Object.assign(new EventEmitter(), { headersSent: false, destroyed: false });
    const answer = new Promise((resolve) => {
      res.writeHead = (status) => { res.headersSent = true; res.status = status; };
      res.end = (said) => { resolve({ status: res.status, ...JSON.parse(said) }); };
    });
    const taken = line.routes(req, res);
    setImmediate(() => { req.emit("data", typeof body === "string" ? body : JSON.stringify(body)); req.emit("end"); });
    return { taken, answer, hangUp: () => res.emit("close") };
  };
  return { send, ask: (body, options) => send({ v: 1, caller: CALLER, ...body }, options).answer, open, ended, ran, signal: () => signal };
}

test("only a holder of the private token gets in, and only with a call of this version", async () => {
  const { send, ask, ran } = door();
  assert.equal((await ask({ url: URL_ }, { token: "wrong" })).status, 403);
  assert.equal((await send("{").answer).status, 400);
  assert.equal((await send(JSON.stringify({ v: 2, caller: CALLER })).answer).status, 400);
  assert.equal((await send(JSON.stringify({ v: 1, caller: "../../x" })).answer).status, 400);
  assert.equal((await send("x".repeat(3000)).answer).status, 413);
  assert.equal(send({}, { url: "/proxy-command" }).taken, false, "other routes are left alone");
  assert.equal(send({}, { method: "GET" }).taken, false);
  assert.equal(ran.length, 0);
});

test("a field that is not one is named, and nothing runs", async () => {
  const { ask, ran } = door();
  const { code, message, ran: did } = await ask({ step: [{ do: "read" }] });
  assert.deepEqual([code, did, ran.length], ["USAGE", "no", 0]);
  assert.match(message, /^Nothing ran\. .*step/);
});

test("every step works in the session of its caller, and the server learns which agent it is and what for", async () => {
  const { ask, ran } = door();
  const { ok, answer, page, tab, tabs } = await ask({ agent: "claude", task: "Ordering", url: `${URL_}?code=abc`, keepOpen: true, page: true, steps: [{ do: "read" }] });
  assert.deepEqual([ok, answer, page], [true, [{ text: "read_page did it" }], { url: URL_, title: "Basket" }]);
  assert.deepEqual([ran[0].by.sessionId, ran[0].by.agent, ran[0].by.task], [SESSION, "claude", "Ordering"]);
  assert.deepEqual(tabs.map(({ id, url }) => [id, url]), [[tab, `${URL_}?code=[redacted]`]], "the address is masked");
  assert.match(tab, /^[0-9a-f]{12}$/);
});

test("a caller that only brings its names in step hears of new receipts and of closed tabs, and no step runs", async () => {
  const { ask, ran } = door({ renewed: { OLD: "NEW" }, closedHow: { GONE: "4 min ago (with safari_close_tab)" } });
  const { ok, held, tabs } = await ask({ known: ["OLD", "GONE"] });
  assert.deepEqual([ok, tabs, ran.length], [true, [], 0]);
  assert.deepEqual(held, [{ was: "OLD", now: "NEW", closed: "" }, { was: "GONE", now: "GONE", closed: "4 min ago (with safari-mcp close)" }]);
});

test("a tab that the person closed is dropped, and called closed already", async () => {
  const gone = () => { throw new Error("Tab safety: the receipt's tab is closed. Open a new one with safari_new_tab."); };
  const { ask, open } = door({ handlers: { read_page: gone } });
  open.set(SESSION, [["k", { receipt: "MINE", url: URL_ }]]);
  const { code, message, held, tabs } = await ask({ receipt: "MINE", known: ["MINE"], steps: [{ do: "read" }] });
  assert.deepEqual([code, held[0].closed, tabs], ["TAB", "already", []]);
  assert.equal(message, "The receipt's tab is closed. Open a new one with safari-mcp open.");
});

test("what stopped a command has a name, and whether it ran", async () => {
  const fails = (error, more) => () => { throw Object.assign(new Error(error), more); };
  for (const [what, handler, code, ran] of [
    ["not on the page", () => text("Element not found: #a"), "MISS", "no"],
    ["the server says it", fails("x", { code: "BUSY", ran: "no" }), "BUSY", "no"],
    ["sent, and no answer", fails("Extension timeout (90000ms)"), "MAYBE_RAN", "maybe"],
    ["never sent", fails("The Safari extension is not connected"), "ASLEEP", "no"],
    ["never sent, by its mark", fails("anything", { dispatched: false }), "ASLEEP", "no"],
    ["not allowed on websites", fails("SITE_ACCESS_NEEDED: click did not start", { code: "SITE_ACCESS", ran: "no", dispatched: false }), "SITE_ACCESS", "no"],
    ["Safari could not open the page", fails("PAGE_NOT_OPENED: Safari could not open https://shop.test/", { code: "PAGE_NOT_OPENED", ran: "yes" }), "PAGE_NOT_OPENED", "yes"],
    ["the site has not answered", fails("NO_ANSWER_YET: nothing ran.", { code: "NO_ANSWER_YET", ran: "no" }), "NO_ANSWER_YET", "no"],
    ["a tab without a page", fails("NO_PAGE: nothing ran. This tab is blank.", { code: "NO_PAGE", ran: "no" }), "NO_PAGE", "no"],
    ["an error of the extension", fails("safari_click: There is no such option"), "FAILED", "maybe"],
    ["no script runs there", fails("This site refused every JavaScript injection strategy."), "CSP", "no"],
    ["paused by the person", fails("Tab safety: PAUSED_BY_USER until 14:30. The user paused browser agents; nothing was done.", { code: "PAUSED_BY_USER" }), "PAUSED_BY_USER", "maybe"],
    ["paused, as a reply", () => ({ ...text("PAUSED_BY_USER until 14:30. The user paused browser agents; nothing was done."), isError: true }), "PAUSED_BY_USER", "no"],
    ["paused on the way", () => ({ isError: true, content: [...text("Clicked").content, ...text("PAUSED_BY_USER until 14:30. The user paused browser agents while this call was running: what had already started was finished.").content] }), "PAUSED_BY_USER", "maybe"],
    ["a DOM error has a number for a code", fails("nope", { code: 12 }), "FAILED", "maybe"],
  ]) {
    const reply = await door({ handlers: { click: handler } }).ask({ steps: [{ do: "click", selector: "#a" }] });
    assert.deepEqual([reply.ok, reply.code, reply.ran], [false, code, ran], what);
  }
});

test("messages name the commands of a shell, not the tools of an agent", async () => {
  const says = "The page did not open. safari_doctor says what is wrong; safari_new_tab opens it again, and safari_extract_links has no command.";
  const { message } = await door({ handlers: { click: () => { throw new Error(says); } } }).ask({ steps: [{ do: "click" }] });
  assert.equal(message, "The page did not open. safari-mcp doctor says what is wrong; safari-mcp open opens it again, and safari_extract_links has no command.");
  const several = await door({ handlers: { click: () => text("Element not found: #a") } }).ask({ steps: [{ do: "read" }, { do: "click" }] });
  assert.equal(several.message, "Step 2 of 2 (click): Element not found: #a. Step 1 ran.");
  assert.deepEqual(several.answer, [{ text: "read_page did it" }], "what was read before it is not lost");
  const tells = () => text("The extension is not connected. Call safari_setup, then run safari_doctor again.");
  const { answer } = await door({ handlers: { doctor: tells, read_page: tells } }).ask({ steps: [{ do: "doctor" }, { do: "read" }] });
  assert.deepEqual(answer, [
    { text: "The extension is not connected. Call safari-mcp setup, then run safari-mcp doctor again." },
    { text: "The extension is not connected. Call safari_setup, then run safari_doctor again." },
  ], "the doctor's own words are put in those of a shell, and a page's are left as they are");
});

test("a page is its text; where it stopped, and that the tab had moved, are told beside it", async () => {
  const read_page = () => ({ content: [
    ...text(JSON.stringify({ title: "Shop", url: URL_, text: "Your basket", part: "characters 0-20000 of 64000; next part: safari_read_page offset=20000" })).content,
    ...text("Note: this tab moved to login.test.").content,
  ] });
  const { answer, notes } = await door({ handlers: { read_page } }).ask({ steps: [{ do: "read" }] });
  assert.deepEqual([answer, notes], [[{ text: "Your basket" }], ["These are characters 0-20000 of 64000; next part: --offset 20000.", "Note: this tab moved to login.test."]]);
  const one = await door({ handlers: { read_page: () => text("Half of it\n[characters 0-10 of 40; next part: safari_read_page offset=10]") } }).ask({ steps: [{ do: "read" }] });
  assert.deepEqual([one.answer, one.notes], [[{ text: "Half of it" }], ["These are characters 0-10 of 40; next part: --offset 10."]]);
  const picture = await door({ handlers: { screenshot: () => ({ content: [{ type: "image", data: "AAAA", mimeType: "image/jpeg" }] }) } }).ask({ steps: [{ do: "shot" }] });
  assert.deepEqual(picture.answer, [{ picture: "AAAA" }]);
});

test("a shell that hangs up takes its command back", async () => {
  let answerLate;
  const { send, signal, ran } = door({ handlers: { click: () => new Promise((resolve) => { answerLate = resolve; }) } });
  const { hangUp } = send({ v: 1, caller: CALLER, steps: [{ do: "click" }, { do: "read" }] });
  while (!ran.length) await new Promise(setImmediate);
  assert.equal(signal().aborted, false);
  hangUp();
  assert.equal(signal().aborted, true);
  answerLate(text("late"));
  await new Promise(setImmediate);
  assert.deepEqual(ran.map(({ name }) => name), ["click"], "the step after it does not run");
});

// ---------- a caller that is not heard of any more ----------

const MINUTE = 60_000;
const settle = async () => { for (let turn = 0; turn < 5; turn++) await new Promise(setImmediate); };

test("the tabs of a shell that has been silent for half an hour close, and not a minute sooner", async (t) => {
  mock.timers.enable({ apis: ["setInterval", "Date"] });
  t.after(() => mock.timers.reset());
  let asleep = true;
  const { ask, ended, open } = door({ ends: async () => !asleep });
  await ask({ url: URL_, keepOpen: true });
  mock.timers.tick(20 * MINUTE);
  await ask({ steps: [{ do: "read" }] });
  mock.timers.tick(29 * MINUTE);
  await settle();
  assert.deepEqual(ended, [], "each command begins the half hour anew");
  mock.timers.tick(MINUTE);
  await settle();
  assert.deepEqual(ended, [{ session: SESSION, why: "the command line that opened it had been silent for half an hour" }]);
  assert.equal(open.get(SESSION).length, 1, "the extension was asleep");
  asleep = false;
  mock.timers.tick(4 * MINUTE);
  await settle();
  assert.equal(ended.length, 1);
  mock.timers.tick(MINUTE);
  await settle();
  assert.deepEqual([ended.length, open.has(SESSION)], [2, false], "it is tried again after five minutes");
  mock.timers.tick(60 * MINUTE);
  await settle();
  assert.equal(ended.length, 2, "and then it is forgotten");
});

test("a shell that leaves no tab open is forgotten at once", async () => {
  const { ask, ended } = door();
  await ask({ steps: [{ do: "read" }] });
  assert.deepEqual(ended.map(({ session }) => session), [SESSION]);
});

test("a shell that waits for the person is not forgotten before they had their time to answer", async () => {
  let asked = true;
  const { ask, ended } = door({ asks: (session) => session === SESSION && asked });
  await ask({ steps: [{ do: "read" }] });
  assert.deepEqual(ended, []);
  asked = false;
  await ask({ steps: [{ do: "read" }] });
  assert.deepEqual(ended.map(({ session }) => session), [SESSION]);
});

// ---------- which server is it ----------

test("a server says in a private file which port it holds, for which Safari profile", (t) => {
  const dir = join(mkdtempSync(join(tmpdir(), "safari-mcp-host-")), "made");
  t.after(() => rmSync(join(dir, ".."), { recursive: true, force: true }));
  announce(dir, { port: 9224, profile: "Automation", version: "1.2.3" });
  assert.deepEqual(JSON.parse(readFileSync(join(dir, "host-9224.json"), "utf8")), { port: 9224, profile: "Automation", version: "1.2.3", pid: process.pid });
  assert.equal(statSync(join(dir, "host-9224.json")).mode & 0o077, 0);
  assert.doesNotThrow(() => announce("/dev/null/x", { port: 1 }), "a folder that cannot be written stops no server");
});
