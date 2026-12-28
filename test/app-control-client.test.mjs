// The app, its Control Center switch and its shortcuts reach Safari MCP through one small client. Here the
// real Swift code talks to a server that checks its signatures with the project's own bridge-challenge.js.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { createServer } from "node:http";
import { connect, createServer as createSocketServer } from "node:net";
import { createInterface } from "node:readline";
import { after, describe, test } from "node:test";
import { controlKey, EMPTY, startControlServer } from "./app/control-server.mjs";
import { compileTool, noSwift } from "./app/swift.mjs";

const REAL = new URL("../src/control.js", import.meta.url);
const BRIDGE = randomBytes(32).toString("hex");
const cleanup = [];
const later = (stop) => { cleanup.push(stop); };
after(async () => { for (const stop of cleanup.reverse()) await stop(); });

let tool;
/** Runs the app's client against these ports. Every line sent to it is one call. */
function client(ports, secret = BRIDGE, ...name) {
  tool ??= compileTool("control-client", ["Shared/TokenFile.swift", "Shared/ControlStatus.swift", "Shared/ControlClient.swift"]);
  const child = spawn(tool, [ports.join(","), secret, ...name], { stdio: ["pipe", "pipe", "inherit"] });
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  later(() => child.kill());
  return async (call) => { child.stdin.write(`${call}\n`); return JSON.parse((await lines.next()).value); };
}

/** A program that is not Safari MCP and sits on a port. It records whatever it is told. */
async function stranger(answer) {
  const heard = [];
  const server = createServer((req, res) => { heard.push({ method: req.method, url: req.url, headers: req.headers }); answer(req, res); });
  await new Promise((ready) => server.listen(0, "127.0.0.1", ready));
  later(() => { server.closeAllConnections(); return new Promise((done) => server.close(done)); });
  return { port: server.address().port, heard };
}

/** A port where nobody listens. */
async function closedPort() {
  const server = createSocketServer();
  await new Promise((ready) => server.listen(0, "127.0.0.1", ready));
  const { port } = server.address();
  await new Promise((done) => server.close(done));
  return port;
}

const control = async (options) => { const server = await startControlServer(BRIDGE, options); later(() => server.stop()); return server; };

describe("the app talks to the running Safari MCP", { skip: noSwift }, () => {
  test("every call arrives signed, on its own path", async () => {
    const server = await control();
    const call = client([server.port]);
    assert.equal((await call("status")).state, "resting");
    for (const line of ["pause 0", "pause 30", "pause 60", "pause 120", "resume", "focus on", "focus off", "close idle", "close all", "show-tabs", "show j7", "answered a3", "reconnect"]) {
      const answer = await call(line);
      assert.equal(answer.error, undefined, line);
      assert.equal(answer.rev, 1, `${line} returns what is true afterwards`);
    }
    assert.deepEqual(server.calls, ["pause/0", "pause/30", "pause/60", "pause/120", "resume", "focus/on", "focus/off", "close-tabs/idle", "close-tabs/all", "show-tabs", "show/j7", "ask/a3/done", "reconnect"]);
    assert.equal(server.seen.filter((request) => request.url.includes("challenge")).length, 1, "one challenge serves a whole conversation");

    for (const which of ["off", "all", "needs"]) assert.equal((await call(`notify ${which}`)).notify, which);
    assert.deepEqual(server.calls.slice(-3), ["notify/off", "notify/all", "notify/needs"]);
  });

  test("only the app says who it is", async () => {
    // Safari MCP does not start the app while the app is listening. The switch in Control Center listens too,
    // and nobody would see a notice if it said the same.
    const who = async (...name) => {
      const server = await control();
      const call = client([server.port], BRIDGE, ...name);
      await call("watch 0");
      await call("status");
      return server.seen.filter(({ url }) => !url.includes("challenge")).map(({ headers }) => headers["x-safari-mcp-control-as"]);
    };
    assert.deepEqual(await who("app"), ["app", "app"]);
    assert.deepEqual(await who(), [undefined, undefined]);
  });

  test("the secret never travels, and neither does the key made from it", async () => {
    const server = await control();
    await client([server.port])("pause 30");
    const heard = JSON.stringify(server.seen);
    assert.ok(heard.includes("x-safari-mcp-proof"));
    assert.ok(!heard.includes(BRIDGE) && !heard.includes(controlKey(BRIDGE)));
  });

  test("finds Safari MCP on any of its ports, past programs that are not Safari MCP", async () => {
    const page = await stranger((_req, res) => { res.writeHead(200, { "Content-Type": "text/html" }); res.end("<h1>Hello</h1>"); });
    const server = await control();
    const answer = await client([await closedPort(), page.port, await closedPort(), server.port])("status");
    assert.equal(answer.state, "resting");
    assert.ok(answer.ms < 1000, `found in ${answer.ms} ms`);
  });

  test("takes the first port when several copies run", async () => {
    const second = await control({ status: { ...EMPTY, rev: 22 } });
    const first = await control({ status: { ...EMPTY, rev: 11 } });
    for (let i = 0; i < 3; i++) assert.equal((await client([first.port, second.port])("status")).rev, 11);
  });

  test("tells a program that cannot prove itself nothing", async () => {
    // It copies the shape of a real answer, and even a real proof that names another port.
    const real = await control();
    const thief = await stranger(async (req, res) => {
      const answer = await fetch(`http://127.0.0.1:${real.port}${req.url}`, { method: req.method });
      res.writeHead(answer.status, { "Content-Type": "application/json" });
      res.end(await answer.text());
    });
    assert.equal((await client([thief.port])("pause 30")).error, "notRunning");
    assert.ok(thief.heard.length > 0);
    for (const request of thief.heard) {
      assert.equal(request.method, "GET");
      assert.match(request.url, /^(\/control\/v1)?\/challenge\?c=[0-9a-f]{48}$/);
      assert.equal(Object.keys(request.headers).filter((name) => name.startsWith("x-safari")).length, 0);
    }
    assert.deepEqual(real.calls, []);
  });

  test("does not follow a listener to another address", async () => {
    const real = await control();
    const pointer = await stranger((req, res) => { res.writeHead(302, { Location: `http://127.0.0.1:${real.port}${req.url}` }); res.end(); });
    assert.equal((await client([pointer.port])("status")).error, "notRunning");
    assert.equal(real.seen.length, 0);
  });

  test("knows an older Safari MCP from a stranger", async () => {
    const older = await control({ as: "older" });
    assert.equal((await client([older.port])("pause 30")).error, "older");
    const other = await startControlServer(randomBytes(32).toString("hex"), { as: "older" });
    later(() => other.stop());
    assert.equal((await client([other.port])("status")).error, "notRunning");
    const current = await control();
    assert.equal((await client([older.port, current.port])("status")).state, "resting", "a current one is preferred on any port");
  });

  test("sees that Safari MCP runs even when its secret cannot be read, and gives nothing away", async () => {
    const page = await stranger((_req, res) => { res.writeHead(200, { "Content-Type": "application/json" }); res.end('{"nonce":"x","proof":"y"}'); });
    const server = await control();
    assert.deepEqual(await client([page.port, server.port], "none")("alive"), { alive: true });
    assert.deepEqual(await client([page.port, await closedPort()], "none")("alive"), { alive: false });
    for (const { method, url, headers } of [...server.seen, ...page.heard]) {
      assert.match(`${method} ${url}`, /^GET \/challenge\?c=[0-9a-f]{48}$/);
      assert.ok(!Object.keys(headers).some((name) => name.startsWith("x-safari")), "nothing is signed");
    }
  });

  test("answers within two seconds when nobody does", async () => {
    const nobody = await client([await closedPort(), await closedPort()])("status");
    assert.equal(nobody.error, "notRunning");
    assert.ok(nobody.ms < 1000, `nobody listens: ${nobody.ms} ms`);

    // The client gives up after two seconds, and hears of it a moment later on a busy Mac. The server's own answer comes after five.
    const busy = await control(), call = client([busy.port]);
    busy.delay = 5000;
    const late = await call("pause 30");
    assert.equal(late.error, "notRunning");
    assert.ok(late.ms < 3500, `a busy Safari MCP: ${late.ms} ms`);
    busy.deaf = 100;
    const hung = await call("pause 30");
    assert.equal(hung.error, "notRunning");
    assert.ok(hung.ms < 3500, `one that answers nothing any more: ${hung.ms} ms`);
  });

  test("a press that started the app is not lost when its first request is late", async () => {
    const server = await control();
    server.deaf = 2;
    assert.equal((await client([server.port])("answered a3")).error, undefined);
    assert.deepEqual(server.calls, ["ask/a3/done"]);

    // After three looks nobody is expected any more, also when a program sits there that never answers or never ends.
    const silent = await stranger(() => {});
    const dripping = await stranger((_req, res) => { res.writeHead(200); const drip = setInterval(() => res.write(" "), 50); res.on("close", () => clearInterval(drip)); });
    for (const { port } of [silent, dripping]) {
      const answer = await client([port])("status");
      assert.equal(answer.error, "notRunning");
      assert.ok(answer.ms < 4200, `${answer.ms} ms`);
    }
  });

  test("gives Safari the time to wake up before it shows a page", async () => {
    const server = await control();
    server.delay = 2600;
    const call = client([server.port]);
    assert.equal((await call("show a3")).error, undefined);
    assert.deepEqual(server.calls, ["show/a3"], "and asks for it once");
  });

  test("a silent program on one port does not hide Safari MCP on another", async () => {
    const silent = await stranger(() => {});
    const server = await control();
    const call = client([silent.port, server.port]);
    const answer = await call("status");
    assert.equal(answer.state, "resting");
    assert.ok(answer.ms < 2000, `${answer.ms} ms`);
    assert.ok((await call("status")).ms < 300, "and only the first call pays for it");
  });

  test("stops reading a listener that never stops talking", async () => {
    const block = Buffer.alloc(64 * 1024, 32);
    let sent = 0;
    const flood = await stranger((_req, res) => {
      res.writeHead(200);
      const pour = () => { while (!res.destroyed && res.write(block)) sent += block.length; };
      res.on("drain", pour).on("error", () => {});
      pour();
    });
    const answer = await client([flood.port])("status");
    assert.equal(answer.error, "notRunning");
    assert.ok(answer.ms < 600, `it went on reading for ${answer.ms} ms`);
    assert.ok(sent < 16 * 1024 * 1024, `${sent} bytes were taken`);
  });

  test("goes on after Safari MCP restarted, and does each thing once", async () => {
    const first = await startControlServer(BRIDGE);
    const call = client([first.port]);
    assert.equal((await call("pause 30")).rev, 1);
    await first.stop();
    assert.equal((await call("status")).error, "notRunning");
    const second = await control({ port: first.port, status: { ...EMPTY, rev: 7 } });
    assert.equal((await call("resume")).rev, 7);
    assert.deepEqual(second.calls, ["resume"]);

    // Restarted between two calls, without the app noticing that it was gone.
    await second.stop();
    const third = await control({ port: first.port, status: { ...EMPTY, rev: 9 } });
    assert.equal((await call("pause 60")).rev, 9);
    assert.deepEqual(third.calls, ["pause/60"]);
  });

  test("a watch answers when something changes, and the next one waits again", async () => {
    const server = await control();
    const call = client([server.port]);
    assert.equal((await call("watch 0")).rev, 1, "another number is answered at once");
    const waiting = call("watch 1");
    await new Promise((done) => setTimeout(done, 300));
    assert.equal(server.watching.size, 1);
    server.change({ state: "paused", paused: { by: "user", until: 1766412000000, since: 1766408400000 } });
    const answer = await waiting;
    assert.equal(answer.rev, 2);
    assert.deepEqual(answer.paused, { by: "user", until: 1766412000000 });
  });

  test("says why there is no key, and uses the control key alone when that is all it has", async () => {
    const server = await control();
    assert.match((await client([server.port], "none")("status")).error, /^noKey\(.*missing\)$/);
    assert.equal((await client([server.port], `control:${controlKey(BRIDGE)}`)("pause 30")).error, undefined);
    assert.deepEqual(server.calls, ["pause/30"]);
    assert.equal((await client([server.port], randomBytes(32).toString("hex"))("status")).error, "notRunning", "another secret is another program");
  });

  test("passes on a refusal", async () => {
    const server = await control();
    assert.equal((await client([server.port])("pause 45")).error, "refused(404)");
    server.cannot.add("show/a3");
    assert.equal((await client([server.port])("show a3")).error, "refused(409)");
  });
});

describe("the app reads the status", { skip: noSwift }, () => {
  const read = async (status) => {
    const server = await startControlServer(BRIDGE, { status });
    const child = client([server.port]);
    const answer = await child("status");
    await server.stop();
    delete answer.ms;
    return answer;
  };

  test("all of it", async () => {
    const at = 1766408400000;
    const full = {
      v: 1, rev: 42, state: "waiting", agent: "Claude",
      paused: { by: "focus", until: null, since: at }, trouble: { code: "safari_closed", since: at },
      asks: [{ id: "a3", what: "Sign in to LinkedIn", host: "linkedin.com", since: at }],
      jobs: [{ id: "j7", agent: "Claude", host: "github.com", task: "Checking open pull requests", doing: "reading", since: at, at }],
      left: { tabs: 3, hosts: ["example.com"] }, held: 2, done: [{ task: "Booked a table", host: "example.com", at }],
      tabs: { open: 9, idle: 4 }, sessions: 3, notify: "all",
      notices: [{ id: "a3", kind: "ask", agent: "Claude", what: "The code from your phone", host: "clinic.example", since: at }, { id: "d1", kind: "done", agent: "Claude", what: "Booked a table", host: null, since: at, more: 2 }],
    };
    assert.deepEqual(await read(full), {
      rev: 42, state: "waiting", agent: "Claude", paused: { by: "focus", until: null }, trouble: "safari_closed",
      asks: [{ id: "a3", what: "Sign in to LinkedIn", host: "linkedin.com" }],
      jobs: [{ id: "j7", agent: "Claude", host: "github.com", task: "Checking open pull requests", doing: "reading", at }],
      left: { tabs: 3, hosts: ["example.com"] }, held: 2, done: [{ task: "Booked a table", host: "example.com", at }],
      tabs: { open: 9, idle: 4 }, sessions: 3, notify: "all",
      notices: [{ id: "a3", kind: "ask", agent: "Claude", what: "The code from your phone", host: "clinic.example", since: at, more: 0 }, { id: "d1", kind: "done", agent: "Claude", what: "Booked a table", host: null, since: at, more: 2 }],
    });
  });

  test("from before there were notices", async () => {
    const { notify: _notify, notices: _notices, ...before } = EMPTY;
    const answer = await read(before);
    assert.deepEqual([answer.notify, answer.notices], [null, []], "the window can tell, and leaves the switch out");
  });

  test("with words and fields it does not know yet", async () => {
    const answer = await read({
      v: 1, rev: 5, state: "dancing", trouble: { code: "new_reason" }, jobs: [{ id: "j1", doing: "singing", extra: { a: 1 } }, "broken", { host: "no-id.example" }, { id: "j2" }],
      left: null, later: { more: true }, done: [{ task: "no time" }], held: -3, tabs: "none", sessions: "many",
      notify: "loudly", notices: [{ id: "n1", kind: "applause" }, { kind: "ask" }, "broken", { id: "a1", kind: "ask" }],
    });
    assert.equal(answer.state, "resting");
    assert.equal(answer.trouble, "other");
    assert.deepEqual(answer.jobs.map((job) => [job.id, job.doing]), [["j1", null], ["j2", null]]);
    assert.deepEqual([answer.notify, answer.notices.map((notice) => notice.id)], ["needs", ["a1"]]);
    assert.deepEqual([answer.left, answer.held, answer.done, answer.tabs, answer.sessions], [{ tabs: 0, hosts: [] }, 0, [], { open: 0, idle: 0 }, 0]);
  });

  test("without marks that could turn a sentence around, and with single spaces", async () => {
    const answer = await read({ ...EMPTY, jobs: [{ id: "j1", task: "  Pay \u202Eevil\u202C\n\u0007\uE001now", host: `${"a".repeat(400)}.example` }] });
    assert.equal(answer.jobs[0].task, "Pay evil now");
    assert.equal(answer.jobs[0].host.length, 160);
  });
});

test("the app and the server's own channel understand each other", { skip: noSwift || (existsSync(REAL) ? false : "the server has no such channel yet") }, async () => {
  const { createControlRoutes } = await import(REAL.href);
  const done = [], server = createServer();
  await new Promise((ready) => server.listen(0, "127.0.0.1", ready));
  later(() => { server.closeAllConnections(); return new Promise((over) => server.close(over)); });
  const { port } = server.address();
  const answer = createControlRoutes({
    key: controlKey(BRIDGE), port: () => port,
    status: () => EMPTY,
    watch: (known, tell) => { const timer = setTimeout(() => tell({ ...EMPTY, rev: known + 1 }), 20); return () => clearTimeout(timer); },
    // What cannot be done is said with a false, and the page of j9 is gone.
    act: (action, about) => { done.push(about ? `${action}/${about}` : action); return about !== "j9"; },
  });
  server.on("request", (req, res) => { if (!answer(req, res)) res.writeHead(404).end(); });

  const call = client([await closedPort(), port], BRIDGE, "app");
  assert.equal((await call("status")).state, "resting");
  assert.equal((await call("watch 1")).rev, 2);
  for (const line of ["pause 0", "pause 60", "resume", "focus on", "close idle", "close all", "show-tabs", "show j7", "answered a3", "notify all", "reconnect"]) {
    assert.equal((await call(line)).error, undefined, line);
  }
  assert.deepEqual(done, ["pause/0", "pause/60", "resume", "focus/on", "close-tabs/idle", "close-tabs/all", "show-tabs", "show/j7", "ask/a3", "notify/all", "reconnect"]);
  assert.equal((await call("show j9")).error, "refused(409)");
  assert.equal((await client([port], randomBytes(32).toString("hex"))("status")).error, "notRunning", "with another secret");
});

test("the stand-in keeps the rules of the real channel", async () => {
  const server = await startControlServer(BRIDGE);
  const raw = (head) => new Promise((done) => {
    const socket = connect(server.port, "127.0.0.1", () => socket.write(`${head}\r\nConnection: close\r\n\r\n`));
    let text = ""; socket.on("data", (part) => { text += part; }).on("end", () => done(Number(text.split(" ")[1])));
  });
  const host = `Host: 127.0.0.1:${server.port}`;
  assert.equal(await raw(`POST /control/v1/pause/30 HTTP/1.1\r\n${host}\r\nContent-Length: 0`), 401);
  assert.equal(await raw(`GET /control/v1/status HTTP/1.1\r\n${host}\r\nOrigin: https://example.com`), 403);
  assert.equal(await raw("GET /control/v1/status HTTP/1.1\r\nHost: example.com"), 403);
  assert.deepEqual(server.calls, []);
  await server.stop();
});
