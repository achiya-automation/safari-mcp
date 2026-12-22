// A whole server and a scripted worker, for the tests about the line to Safari.
//
// startServer() runs this checkout's index.js on free ports, in a home folder of its own and with
// stand-ins for every program that could reach the Safari of whoever runs the tests. Its clock can
// run faster than the wall's, so that a call that waits 50 s is answered in 2.5. worker() is the
// extension's side of the bridge, one request at a time: it does only what the test tells it to.
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

const CHECKOUT = fileURLToPath(new URL("..", import.meta.url));
const STAND_INS = ["osascript", "pgrep", "open", "ps", "ioreg", "screencapture", "pbcopy", "pbpaste", "sqlite3"];
const PROTOCOL = readFileSync(join(CHECKOUT, "index.js"), "utf8").match(/EXTENSION_BRIDGE_PROTOCOL = "([^"]+)"/)[1];
const BUILD = readFileSync(join(CHECKOUT, "worker-upgrade.js"), "utf8").match(/EXTENSION_BUILD = "([^"]+)"/)[1];
const PAUSE_STUB = "function _pauseHold() { return null; } // provided by polish/control\n";

export const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

/** One request: { code, headers, body }, the body parsed when it is JSON. `gone` closes the connection from this side. */
function call(port, method, path, headers = {}, body = undefined) {
  let gone;
  const reply = new Promise((resolve, reject) => {
    const req = request({ host: "127.0.0.1", port, method, path, headers, agent: false }, (res) => {
      let text = "";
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

export async function freePort() {
  const probe = createServer();
  await new Promise((resolve) => { probe.listen(0, "127.0.0.1", resolve); });
  const { port } = /** @type {import("node:net").AddressInfo} */ (probe.address());
  await new Promise((resolve) => { probe.close(resolve); });
  return port;
}

/** A Mac without a Safari: a home folder, a copy of the server, and stand-ins that only fail. */
export function makeMac(t) {
  const root = mkdtempSync(join(tmpdir(), "safari-mcp-line-"));
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 3 }));
  const [bin, app, home] = ["bin", "app", "home"].map((name) => join(root, name));
  for (const folder of [bin, app, home]) mkdirSync(folder);
  for (const name of STAND_INS) writeFileSync(join(bin, name), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
  const pauseFile = join(root, "pause.json");
  for (const file of readdirSync(CHECKOUT)) {
    if (!/\.js$/.test(file) || file === "eslint.config.js") continue;
    let source = readFileSync(join(CHECKOUT, file), "utf8")
      .replace(/"\/usr\/s?bin\/(\w+)"/g, (path, name) => (STAND_INS.includes(name) ? JSON.stringify(join(bin, name)) : path));
    if (file === "index.js") {
      // The pause itself belongs to another part. Here it is a file, which pause() below writes.
      if (!source.includes(PAUSE_STUB)) throw new Error("the _pauseHold stub is gone from index.js: let pause() ask for the real pause");
      source = source.replace(PAUSE_STUB, `function _pauseHold() { try { return JSON.parse(readFileSync(${JSON.stringify(pauseFile)}, "utf8")); } catch { return null; } }\n`);
    }
    writeFileSync(join(app, file), source);
  }
  copyFileSync(join(CHECKOUT, "package.json"), join(app, "package.json"));
  for (const name of ["extension", "node_modules"]) symlinkSync(join(CHECKOUT, name), join(app, name));
  writeFileSync(join(app, "safari-helper"), "#!/bin/sh\nwhile read -r line; do echo '{\"error\":\"no Safari in this test\"}'; done\n");
  chmodSync(join(app, "safari-helper"), 0o755);
  // Every clock the server reads or sets, `SPEED` times as fast. Node's own HTTP timeouts stay as they are.
  writeFileSync(join(app, "fast-clock.mjs"), `
    const speed = Number(process.env.SPEED);
    const started = Date.now();
    const now = Date.now;
    Date.now = () => Math.round(started + (now() - started) * speed);
    for (const name of ["setTimeout", "setInterval"]) {
      const real = globalThis[name];
      globalThis[name] = (run, ms = 0, ...rest) => real(run, ms / speed, ...rest);
    }
    const timeout = AbortSignal.timeout;
    AbortSignal.timeout = (ms) => timeout.call(AbortSignal, Math.ceil(ms / speed));
  `);
  return {
    app, bin, home,
    pause: (hold = { by: "user", until: null }) => writeFileSync(pauseFile, JSON.stringify(hold)),
    secret: (name) => readFileSync(join(home, name), "utf8").trim(),
  };
}

/**
 * Starts index.js as a shared daemon. A second one with the same `mac` and `port` finds the bridge
 * taken and works through the first, as the server of a second client on a Mac does.
 */
export async function startServer(t, { mac = makeMac(t), port = undefined, profile = "Agents", speed = 20, env = {} } = {}) {
  const bridge = port ?? await freePort();
  const httpPort = await freePort();
  const inherited = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("SAFARI_")));
  const child = spawn(process.execPath, ["--import", join(mac.app, "fast-clock.mjs"), join(mac.app, "index.js")], {
    cwd: mac.app, stdio: ["ignore", "ignore", "pipe"],
    env: {
      ...inherited, HOME: mac.home, PATH: `${mac.bin}:/usr/bin:/bin`, SPEED: String(speed), SAFARI_MCP_QUIET: "1",
      SAFARI_MCP_HTTP: "1", SAFARI_MCP_HTTP_PORT: String(httpPort),
      SAFARI_MCP_BRIDGE_PORT: String(bridge), SAFARI_MCP_BRIDGE_WS_PORT: String(await freePort()),
      ...(profile ? { SAFARI_PROFILE: profile } : {}), ...env,
    },
  });
  let log = "";
  child.stderr.on("data", (chunk) => { log += chunk; });
  const clients = [];
  const until = async (what, ready) => {
    for (const deadline = Date.now() + 15_000; !await ready(); await sleep(5)) {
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
  t.after(stop);
  await until("the bridge", () => log.includes(`listening on port ${bridge} (extension host)`) || log.includes(`HTTP port ${bridge} in use`));
  await until("the MCP port", () => call(httpPort, "GET", "/healthz").then(() => true, () => false));

  return {
    mac, port: bridge, httpPort, until, stop,
    log: () => log,
    /** Seconds of the server's clock. */
    secs: (n) => sleep(n * 1000 / speed),

    /**
     * A command of an agent's session, straight into the line, the way the server of a second client
     * sends it. Resolves to { result } or { error, code, ran, dispatched }, with `took` in seconds of
     * the server's clock.
     */
    async send(session, type, payload = {}) {
      const started = performance.now();
      const { code, body } = await call(bridge, "POST", "/proxy-command",
        { "Content-Type": "application/json", "x-local-token": mac.secret(".safari-mcp-proxy-token") },
        { type, payload: { ...payload, sessionId: session }, profile });
      return { status: code, ...body, took: (performance.now() - started) * speed / 1000 };
    },

    /** An agent with the MCP tools: tool(name, args) resolves to { text, isError, took }. */
    async agent(name = "test-agent") {
      const client = new Client({ name, version: "0.0.0" });
      await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${httpPort}/mcp`)));
      clients.push(client);
      return async (tool, args = {}) => {
        const started = performance.now();
        const reply = /** @type {any} */ (await client.callTool({ name: tool, arguments: args }));
        return { text: reply.content.map((part) => part.text).join("\n"), isError: Boolean(reply.isError), took: (performance.now() - started) * speed / 1000 };
      };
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
        /** Takes the next command; empty polls are asked again, as the real worker does. */
        async take() {
          for (const deadline = Date.now() + 60_000 / speed; Date.now() < deadline;) {
            const reply = await it.poll();
            if (reply.code === 200) return reply.body;
            if (reply.code !== 204) throw new Error(`/poll answered ${reply.code}`);
          }
          throw new Error("no command came for a minute");
        },
      };
      return it;
    },
  };
}
