// A whole server and a scripted worker, for the tests about the line to Safari.
//
// startServer() runs this checkout's index.js on free ports, in a home folder of its own and with
// stand-ins for every program that could reach the Safari of whoever runs the tests. Its time is the
// test's, see makeClock(): a call that waits 50 s is answered in two or three. worker() is the
// extension's side of the bridge, one request at a time: it does only what the test tells it to.
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import * as lane from "../src/lane.js";
import { freePort } from "./free-port.mjs";

export { freePort };

const CHECKOUT = fileURLToPath(new URL("..", import.meta.url));
const STAND_INS = ["osascript", "pgrep", "open", "ps", "ioreg", "screencapture", "pbcopy", "pbpaste", "sqlite3"];
const PROTOCOL = readFileSync(join(CHECKOUT, "index.js"), "utf8").match(/EXTENSION_BRIDGE_PROTOCOL = "([^"]+)"/)[1];
const BUILD = readFileSync(join(CHECKOUT, "src/worker-upgrade.js"), "utf8").match(/EXTENSION_BUILD = "([^"]+)"/)[1];

const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

/** For the tests that run a part of index.js by itself: what it takes from the line. Nobody has paused the agents there. */
export const lineStubs = {
  ...lane, LINE_TICK_MS: 250,
  _endIfPaused() {}, _wakeWorker() {}, _checkPrimaryExtension() {}, _pollAgo: () => 60_000,
};

/** Puts `body` around a function of index.js that another part provides. The function itself is then `name`Itself(). */
function around(source, name, params, body) {
  const head = `\nfunction ${name}(`;
  if (source.split(head).length !== 2) throw new Error(`index.js has no function ${name} for the tests to wrap`);
  return source.replace(head, () => `\nfunction ${name}(${params}) { ${body} }\nfunction ${name}Itself(`);
}

/** One request: { code, headers, body }, the body parsed when it is JSON. `gone` closes the connection from this side. */
function call(port, method, path, headers = {}, body = undefined) {
  let gone;
  const reply = new Promise((resolve, reject) => {
    const req = request({ host: "127.0.0.1", port, method, path, headers, agent: false }, (res) => {
      let text = "";
      res.setEncoding("utf8");
      res.on("data", (chunk) => { text += chunk; });
      res.on("end", () => {
        let parsed = text;
        try { parsed = JSON.parse(text); } catch { /* not JSON */ }
        resolve({ code: res.statusCode, headers: res.headers, body: parsed });
      });
    });
    req.on("error", reject);
    if (body !== undefined) req.write(typeof body === "string" ? body : JSON.stringify(body));
    req.end();
    gone = () => req.destroy();
  });
  return Object.assign(reply, { gone });
}

/** A copy of the server and its stand-ins, made once for all the tests of a file. */
let copied = null;
function copyOfTheServer() {
  if (copied) return copied;
  const root = mkdtempSync(join(tmpdir(), "safari-mcp-line-"));
  process.once("exit", () => rmSync(root, { recursive: true, force: true, maxRetries: 3 }));
  const [bin, app] = ["bin", "app"].map((name) => join(root, name));
  for (const folder of [bin, app]) mkdirSync(folder);
  // Safari runs, as far as the server can tell, and nothing that would reach it works.
  const says = { pgrep: "echo 4242; exit 0", ps: 'echo "Tue Dec 22 12:00:00 2026"; exit 0' };
  for (const name of STAND_INS) writeFileSync(join(bin, name), `#!/bin/sh\n${says[name] || "exit 1"}\n`, { mode: 0o755 });
  mkdirSync(join(app, "src"));
  for (const file of [...readdirSync(CHECKOUT), ...readdirSync(new URL("../src/", import.meta.url)).map((name) => `src/${name}`)]) {
    if (!/\.js$/.test(file) || file === "eslint.config.js") continue;
    let source = readFileSync(join(CHECKOUT, file), "utf8")
      .replace(/"\/(?:usr\/s?bin|bin)\/(\w+)"/g, (path, name) => (STAND_INS.includes(name) ? JSON.stringify(join(bin, name)) : path));
    if (file === "index.js") {
      // The pause is the record that pause() below writes, and every wake-up of the extension is a line in the log.
      source = around(source, "_pauseHold", "", 'try { return JSON.parse(readFileSync(join(homedir(), ".safari-mcp", "control.json"), "utf8")).holds.user; } catch { return _pauseHoldItself(); }');
      source = around(source, "_wakeWorker", "why", "console.error(`[lab] woken: ${why}`); return _wakeWorkerItself(why);");
      source = around(source, "_agentName", "session", "return process.env.LAB_AGENT || _agentNameItself(session);");
    }
    writeFileSync(join(app, file), source);
  }
  copyFileSync(join(CHECKOUT, "package.json"), join(app, "package.json"));
  for (const name of ["extension", "node_modules"]) symlinkSync(join(CHECKOUT, name), join(app, name));
  writeFileSync(join(app, "safari-helper"), "#!/bin/sh\nwhile read -r line; do echo '{\"error\":\"no Safari in this test\"}'; done\n");
  chmodSync(join(app, "safari-helper"), 0o755);
  // Every clock the server reads or sets. Node's own HTTP timeouts stay on the wall's.
  writeFileSync(join(app, "clock.mjs"), `
    const { setTimeout, setInterval, clearTimeout, setImmediate } = globalThis;
    const timers = new Set();
    let now = Number(process.env.LAB_NOW);
    class Timer {
      constructor(run, ms, again) { Object.assign(this, { run, ms, again }).refresh(); }
      refresh() { this.at = now + this.ms; timers.add(this); return this; }
      close() { timers.delete(this); return this; }
      ref() { return this; }
      unref() { return this; }
    }
    Date.now = () => now;
    globalThis.setTimeout = (run, ms, ...rest) => (ms > 1 ? new Timer(() => run(...rest), ms, false) : setTimeout(run, ms, ...rest));
    globalThis.setInterval = (run, ms, ...rest) => (ms > 1 ? new Timer(() => run(...rest), ms, true) : setInterval(run, ms, ...rest));
    globalThis.clearTimeout = globalThis.clearInterval = (timer) => { timer instanceof Timer ? timer.close() : clearTimeout(timer); };
    AbortSignal.timeout = (ms) => {
      const abort = new AbortController();
      globalThis.setTimeout(() => abort.abort(new DOMException("The operation timed out.", "TimeoutError")), ms);
      return abort.signal;
    };
    // One step: what is due by then runs in its order, each at its own time, and what comes of it on the network is let through.
    process.on("message", async (until) => {
      for (;;) {
        const due = [...timers].filter((timer) => timer.at <= until).sort((a, b) => a.at - b.at)[0];
        if (!due) break;
        now = Math.max(now, due.at);
        if (due.again) due.refresh(); else due.close();
        due.run();
        await null;
      }
      now = until;
      setImmediate(() => setImmediate(() => process.send("done")));
    });
    process.on("disconnect", () => process.exit(0));
  `);
  copied = { app, bin };
  return copied;
}

/**
 * The time on the Mac of one test. It goes in steps, at best twenty times as fast as the wall's, and
 * no step begins before every server there has done what was due in the one before. On a busy
 * computer a test therefore takes longer and finds the same. A request takes a few steps.
 */
function makeClock(step) {
  const began = Date.now();
  const servers = new Set();
  const waiting = new Set();
  let now = 0;
  let over = false;
  (async () => {
    while (!over) {
      await sleep(5);
      now += step;
      await Promise.all([...servers].map((go) => go(began + now)));
      for (const one of waiting) if (one.at <= now && waiting.delete(one)) one.go();
    }
  })();
  const clock = {
    stop: () => { over = true; },
    /** Seconds since the test began. */
    now: () => now / 1000,
    secs: (n) => new Promise((go) => { waiting.add({ at: now + n * 1000, go }); }),
    /** Runs it every `n` seconds until the test is over, or until the function this returns is called. */
    every(n, run) {
      let on = true;
      (async () => { while (await clock.secs(n), on && !over) run(); })();
      return () => { on = false; };
    },
    /** What a server needs to start at the time it is now, and from then on to go with it. */
    env: () => ({ LAB_NOW: String(began + now) }),
    drive(child) {
      let done = () => {};
      const go = (time) => new Promise((resolve) => { done = resolve; child.send(time, (error) => { if (error) resolve(); }); });
      servers.add(go);
      child.on("message", () => done());
      child.once("exit", () => { servers.delete(go); done(); });
    },
  };
  return clock;
}

/** A server takes about 100 MB, so the tests of a file that run together have this many Macs at once. */
const ROOM = 16;
const inLine = [];
let macs = 0;
const room = () => new Promise((go) => { if (macs < ROOM) { macs += 1; go(); } else inLine.push(go); });
const leave = () => { const next = inLine.shift(); if (next) next(); else macs -= 1; };

/** A Mac without a Safari: a home folder and a time of its own, in steps of `step` ms, and the copy of the server. */
export function makeMac(t, step = 100) {
  const home = mkdtempSync(join(tmpdir(), "safari-mcp-line-home-"));
  const clock = makeClock(step);
  const servers = [];
  const ready = room();
  t.after(async () => {
    await ready;
    await Promise.all(servers.map((server) => server.stop()));
    clock.stop();
    rmSync(home, { recursive: true, force: true, maxRetries: 3 });
    leave();
  });
  return {
    ...copyOfTheServer(), home, clock, servers, ready,
    /** The person pauses the agents, until a time in ms or until they resume. */
    pause(until = null) {
      mkdirSync(join(home, ".safari-mcp"), { recursive: true });
      writeFileSync(join(home, ".safari-mcp", "control.json"), JSON.stringify({ v: 1, rev: 1, holds: { user: { until, at: Date.now() } } }), { mode: 0o600 });
    },
    secret: (name) => readFileSync(join(home, name), "utf8").trim(),
  };
}

/**
 * Starts index.js as a shared daemon. A second one with the same `mac` and `port` finds the bridge
 * taken and works through the first, as the server of a second client on a Mac does.
 */
export async function startServer(t, { step = 100, mac = makeMac(t, step), port = undefined, profile = "Agents", env = {} } = {}) {
  const { clock } = mac;
  await mac.ready;
  const bridge = port ?? await freePort();
  const httpPort = await freePort();
  const inherited = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("SAFARI_")));
  const child = spawn(process.execPath, ["--import", join(mac.app, "clock.mjs"), join(mac.app, "index.js")], {
    cwd: mac.app, stdio: ["ignore", "ignore", "pipe", "ipc"],
    env: {
      ...inherited, ...clock.env(), HOME: mac.home, PATH: `${mac.bin}:/usr/bin:/bin`, SAFARI_MCP_QUIET: "1",
      SAFARI_MCP_HTTP: "1", SAFARI_MCP_HTTP_PORT: String(httpPort),
      SAFARI_MCP_BRIDGE_PORT: String(bridge), SAFARI_MCP_BRIDGE_WS_PORT: String(await freePort()),
      ...(profile ? { SAFARI_PROFILE: profile } : {}), ...env,
    },
  });
  clock.drive(child);
  let log = "";
  child.stderr.on("data", (chunk) => { log += chunk; });
  const clients = [];
  const until = async (what, ready) => {
    for (const deadline = Date.now() + 60_000; !await ready(); await sleep(5)) {
      if (Date.now() > deadline || child.exitCode !== null) throw new Error(`${what} did not come:\n${log}`);
    }
  };
  const stop = async () => {
    await Promise.all(clients.map((one) => one.close().catch(() => {})));
    if (child.exitCode !== null || child.signalCode !== null) return;
    const gone = new Promise((resolve) => { child.once("exit", resolve); });
    child.kill("SIGKILL");
    await gone;
  };
  mac.servers.push({ stop });
  await until("the bridge", () => log.includes(`listening on port ${bridge} (extension host)`) || log.includes(`HTTP port ${bridge} in use`));
  await until("the MCP port", () => call(httpPort, "GET", "/healthz").then(() => true, () => false));

  return {
    mac, port: bridge, httpPort, until, stop,
    log: () => log,
    now: clock.now, secs: clock.secs, every: clock.every,

    /**
     * A command of an agent's session, straight into the line, the way the server of a second client
     * sends it. Resolves to { result } or { error, code, ran, dispatched }, with `took` in seconds.
     */
    async send(session, type, payload = {}) {
      const started = clock.now();
      const { code, body } = await call(bridge, "POST", "/proxy-command",
        { "Content-Type": "application/json", "x-local-token": mac.secret(".safari-mcp-proxy-token") },
        { type, payload: { ...payload, sessionId: session }, profile });
      return { status: code, ...body, took: clock.now() - started };
    },

    /** A command of a shell, the way cli.js sends it: `body` has its steps. gone() on what this returns hangs up, as Ctrl-C does. */
    shell: (body) => call(bridge, "POST", "/cli",
      { "Content-Type": "application/json", "x-local-token": mac.secret(".safari-mcp-proxy-token") }, { v: 1, caller: "0123456789abcdef", ...body }),

    /**
     * An agent with the MCP tools: tool(name, args) resolves to { text, isError, took }. `signal` takes the call back,
     * `patience` is how long its client waits for an answer. tool.leave() ends the agent's session, and tool.client.close()
     * only hangs up.
     */
    async agent(name = "test-agent") {
      const client = new Client({ name, version: "0.0.0" });
      const transport = new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${httpPort}/mcp`));
      await client.connect(transport);
      clients.push(client);
      const use = async (tool, args = {}, { signal, patience } = {}) => {
        const started = clock.now();
        const reply = /** @type {any} */ (await client.callTool({ name: tool, arguments: args }, undefined, { signal, timeout: patience }));
        return { text: reply.content.map((part) => part.text).join("\n"), isError: Boolean(reply.isError), took: clock.now() - started };
      };
      return Object.assign(use, { client, leave: () => transport.terminateSession() });
    },

    /**
     * The extension's side of the bridge. Every time Safari wakes the background it is a new worker,
     * so a test that puts one to sleep makes another.
     */
    worker({ can = "" } = {}) {
      const headers = {
        Origin: "safari-web-extension://0123ABCD-test",
        "X-Safari-MCP-Token": mac.secret(".safari-mcp-bridge-token"),
        "X-Safari-MCP-Worker": randomBytes(16).toString("hex"),
      };
      const ask = (method, path, body) => call(bridge, method, path, { ...headers, ...(body === undefined ? {} : { "Content-Type": "application/json" }) }, body);
      const it = {
        id: headers["X-Safari-MCP-Worker"],
        /** Resolves to the reply of /connect, with the status of the whole handshake in `code`. */
        async connect() {
          const hello = await ask("POST", `/connect?verifier=existing-tab-v1&protocol=${PROTOCOL}&build=${BUILD}${can ? `&can=${can}` : ""}`);
          if (hello.code !== 200 || !profile) return hello;
          return { ...hello, code: (await ask("POST", "/extension-verified")).code };
        },
        poll: () => ask("GET", "/poll"),
        answer: (command, result = "done") => ask("POST", "/result", { type: "response", id: command.id, ...(result instanceof Error ? { error: result.message } : { result }) }),
        beat: (running) => ask("POST", "/heartbeat", running === undefined ? undefined : { running }),
        /** Asks for work once: the command, or null. As the real worker does, it connects again when it lost its place. */
        async next() {
          let reply = await it.poll();
          if (reply.code === 409) {
            await it.connect();
            reply = await it.poll();
          }
          if (reply.code === 200) return reply.body;
          if (reply.code !== 204) throw new Error(`/poll answered ${reply.code}`);
          return null;
        },
        /** Takes the next command, however long that takes. */
        async take() {
          for (const deadline = clock.now() + 60; clock.now() < deadline;) {
            const command = await it.next();
            if (command) return command;
          }
          throw new Error("no command came for a minute");
        },
      };
      return it;
    },
  };
}
