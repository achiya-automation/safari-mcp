// A whole server, a scripted Safari and a scripted extension, for the tests about waking.
//
// startServer() runs this checkout's index.js on free ports, in a home folder of its own and with
// stand-ins for every program that could reach the Safari of whoever runs the tests. "Safari" is a
// process that only waits: quitting it ends that process, and `open` starts another. What was asked of
// it is written down in order, for mac.done(). extension() is one context of the extension, and load()
// is Safari loading its background script, which is a new worker every time.
import { spawn } from "node:child_process";
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import {
  copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync,
} from "node:fs";
import { request } from "node:http";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

const CHECKOUT = fileURLToPath(new URL("..", import.meta.url));
const PROTOCOL = readFileSync(join(CHECKOUT, "index.js"), "utf8").match(/EXTENSION_BRIDGE_PROTOCOL = "([^"]+)"/)[1];
const BUILD = readFileSync(join(CHECKOUT, "worker-upgrade.js"), "utf8").match(/EXTENSION_BUILD = "([^"]+)"/)[1];

export const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

// Safari takes a moment to load a script. Without one the new script would meet the server in the very millisecond
// in which the old one was last heard of, and nobody could say which of the two came first.
const LOADS_IN_MS = 5;

// What the server starts instead of the Mac's own programs. They run in the Mac's folder, where:
//   safari   the process id of the Safari that runs     front    the app in front
//   locked   the screen is locked: no window says its name, so only a script that knows the window by
//            its id finds it                            closed   the profile has no window
//   jumps    Safari comes to the front with every tab that opens
const STAND_INS = {
  pgrep: `case "$*" in *Safari) pid=$(cat safari 2>/dev/null) && kill -0 "$pid" 2>/dev/null && echo "$pid" && exit 0 ;; esac
exit 1`,
  open: `echo "open $*" >> done
sleep 600 > /dev/null 2>&1 &
echo $! > safari
echo $! >> safaris`,
  osascript: `[ "$1" = -e ] || exit 1
window=77
why=nowindow
[ -e locked ] && case "$2" in *"if id of w is 77 "*) ;; *) window=""; why=unreadable ;; esac
[ -e closed ] && window=""
case "$2" in
*"make new tab at end of tabs"*)
  [ "$window" ] || { echo $why; exit 0; }
  echo "page opened $(echo "$2" | sed -n 's/.*make new tab.*URL:"\\([^"]*\\)".*/\\1/p')" >> done
  [ -e jumps ] && printf com.apple.Safari > front
  echo "opened $window" ;;
*"close tab i of target"*) echo "page closed" >> done; echo 1 ;;
*'return "0|"'*) echo "\${window:-0}|" ;;
*"name of t contains"*) [ "$window" ] && echo match || echo wrong:Safari ;;
*) exit 1 ;;
esac`,
};
for (const name of ["ioreg", "screencapture", "pbcopy", "pbpaste", "sqlite3"]) STAND_INS[name] = "exit 1";

const HELPER = `while read -r line; do
  case "$line" in
  *getFrontApp*) echo "{\\"bundleId\\":\\"$(cat front)\\"}" ;;
  *activateApp*) app=$(echo "$line" | sed 's/.*"activateApp":"\\([^"]*\\)".*/\\1/'); printf %s "$app" > front; echo "front $app" >> done; echo '{"ok":true}' ;;
  *) echo '{"error":"no Safari in this test"}' ;;
  esac
done`;

// Runs before index.js: its clock, and a count of what the server does. Node's own HTTP timeouts stay
// as they are and are not counted.
const PRELOAD = `
import { ChildProcess } from "node:child_process";
import { createRequire, syncBuiltinESMExports } from "node:module";

const now = Date.now;
let speed = Number(process.env.SPEED);
let since = now(); // when the clock last changed: on the Mac's clock,
let at = since; // and on the server's
Date.now = () => Math.round(at + (now() - since) * speed);

let processes = [];
let timers = [];
const armed = new Map(); // what setTimeout gave the server → how to start that timer, and the one that runs
for (const name of ["setTimeout", "setInterval"]) {
  const real = globalThis[name];
  globalThis[name] = (run, ms = 0, ...rest) => {
    const from = new Error().stack.split("\\n")[2]?.trim();
    const start = () => real((...args) => {
      timers.push(from);
      if (name === "setTimeout") armed.delete(given);
      run(...args);
    }, ms / speed, ...rest);
    const given = start();
    armed.set(given, { start, timer: given });
    return given;
  };
}
const end = globalThis.clearTimeout; // it ends an interval too
globalThis.clearTimeout = globalThis.clearInterval = (given) => {
  end(armed.get(given)?.timer ?? given);
  armed.delete(given);
};
const timeout = AbortSignal.timeout;
AbortSignal.timeout = (ms) => timeout.call(AbortSignal, Math.ceil(ms / speed));

const start = ChildProcess.prototype.spawn;
ChildProcess.prototype.spawn = function (options) {
  processes.push(options.file);
  return start.call(this, options);
};
const children = createRequire(import.meta.url)("node:child_process");
for (const name of ["execSync", "execFileSync", "spawnSync"]) {
  const real = children[name];
  children[name] = (file, ...rest) => { processes.push(file); return real(file, ...rest); };
}
syncBuiltinESMExports();

process.on("message", ({ skip = 0, hurry = speed }) => {
  at = Date.now() + skip;
  since = now();
  if (hurry !== speed) {
    speed = hurry;
    for (const one of armed.values()) { end(one.timer); one.timer = one.start(); }
  }
  process.send({ processes, timers });
  processes = [];
  timers = [];
});
process.channel.unref();
`;

/** One request: { code, headers, body }, the body parsed when it is JSON. gone() closes it from this side. */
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

async function freePort() {
  const probe = createServer();
  await new Promise((resolve) => { probe.listen(0, "127.0.0.1", resolve); });
  const { port } = /** @type {import("node:net").AddressInfo} */ (probe.address());
  await new Promise((resolve) => { probe.close(resolve); });
  return port;
}

function runs(pid) {
  try { return process.kill(pid, 0); } catch { return false; }
}

async function until(what, ready, more = () => "") {
  for (const deadline = Date.now() + 15_000; !await ready(); await sleep(5)) {
    if (Date.now() > deadline) throw new Error(`${what} did not come\n${more()}`);
  }
}

/** A Mac with a Safari of its own: a home folder, a copy of the server, and the stand-ins. */
export function makeMac(t, { safari = true } = {}) {
  const root = mkdtempSync(join(tmpdir(), "safari-mcp-wake-"));
  const at = (name) => join(root, name);
  const read = (name) => (existsSync(at(name)) ? readFileSync(at(name), "utf8") : "");
  t.after(() => {
    for (const pid of read("safaris").split("\n").filter(Boolean)) if (runs(Number(pid))) process.kill(Number(pid), "SIGKILL");
    rmSync(root, { recursive: true, force: true, maxRetries: 3 });
  });
  for (const folder of ["bin", "app", "home"]) mkdirSync(at(folder));
  const script = (path, text) => writeFileSync(path, `#!/bin/sh\ncd '${root}' || exit 1\n${text}\n`, { mode: 0o755 });
  for (const [name, text] of Object.entries(STAND_INS)) script(join(at("bin"), name), text);
  for (const file of readdirSync(CHECKOUT)) {
    if (!/\.js$/.test(file) || file === "eslint.config.js") continue;
    writeFileSync(join(at("app"), file), readFileSync(join(CHECKOUT, file), "utf8")
      .replace(/"\/usr\/s?bin\/(\w+)"/g, (path, name) => (STAND_INS[name] ? JSON.stringify(join(at("bin"), name)) : path)));
  }
  copyFileSync(join(CHECKOUT, "package.json"), join(at("app"), "package.json"));
  for (const name of ["extension", "node_modules"]) symlinkSync(join(CHECKOUT, name), join(at("app"), name));
  script(join(at("app"), "safari-helper"), HELPER);
  writeFileSync(join(at("app"), "preload.mjs"), PRELOAD);
  writeFileSync(at("front"), "com.example.Editor");

  const mac = {
    at,
    secret: (name) => readFileSync(join(at("home"), name), "utf8").trim(),
    /** What was asked of Safari so far, in order. */
    done: () => read("done").split("\n").filter(Boolean),
    front: () => read("front"),
    /** Something is so ("locked", "closed", "jumps"), or no longer. */
    set: (what, so = true) => (so ? writeFileSync(at(what), "") : rmSync(at(what), { force: true })),
    /** A program of the user's own, for a setting that names one. */
    program(name, text) {
      script(at(name), text);
      return at(name);
    },
    openSafari() {
      const child = spawn("sleep", ["600"], { stdio: "ignore" });
      writeFileSync(at("safari"), String(child.pid));
      writeFileSync(at("safaris"), `${read("safaris")}${child.pid}\n`);
    },
    async quitSafari() {
      const pid = Number(read("safari"));
      process.kill(pid, "SIGKILL");
      await until("the end of Safari", () => !runs(pid));
    },
  };
  if (safari) mac.openSafari();
  return mac;
}

/**
 * Starts index.js as a shared daemon. A second one with the same `mac` and `port` finds the bridge
 * taken and works through the first, as the server of a second client on a Mac does.
 */
export async function startServer(t, { mac = makeMac(t), port = undefined, profile = "Agents", speed = 1, env = {} } = {}) {
  const bridge = port ?? await freePort();
  const httpPort = await freePort();
  const inherited = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("SAFARI_")));
  const child = spawn(process.execPath, ["--import", join(mac.at("app"), "preload.mjs"), join(mac.at("app"), "index.js")], {
    cwd: mac.at("app"), stdio: ["ignore", "ignore", "pipe", "ipc"],
    env: {
      ...inherited, HOME: mac.at("home"), PATH: `${mac.at("bin")}:/usr/bin:/bin`, SPEED: String(speed), SAFARI_MCP_QUIET: "1",
      SAFARI_MCP_HTTP: "1", SAFARI_MCP_HTTP_PORT: String(httpPort),
      SAFARI_MCP_BRIDGE_PORT: String(bridge), SAFARI_MCP_BRIDGE_WS_PORT: String(await freePort()),
      ...(profile ? { SAFARI_PROFILE: profile } : {}), ...env,
    },
  });
  let log = "";
  child.stderr.on("data", (chunk) => { log += chunk; });
  const clients = [];
  const stop = async () => {
    await Promise.all(clients.map((one) => one.close().catch(() => {})));
    if (child.exitCode !== null || child.signalCode !== null) return;
    const gone = new Promise((resolve) => { child.once("exit", resolve); });
    child.kill("SIGKILL");
    await gone;
  };
  t.after(stop);
  const wait = (what, ready) => until(what, () => {
    if (child.exitCode !== null) throw new Error(`the server ended\n${log}`);
    return ready();
  }, () => `${log}\n${mac.done().join("\n")}`);
  await wait("the bridge", () => log.includes(`listening on port ${bridge} (extension host)`) || log.includes(`HTTP port ${bridge} in use`));
  await wait("the MCP port", () => call(httpPort, "GET", "/healthz").then(() => true, () => false));
  // It looks for the profile's window beside everything else.
  if (profile) await wait("the look at the windows", () => /Startup: Profile|NOT found at startup/.test(log));

  const tell = (message) => new Promise((resolve) => { child.once("message", resolve); child.send(message); });
  const json = { "Content-Type": "application/json" };

  return {
    mac, port: bridge, httpPort, until: wait, stop,
    log: () => log,
    get: (path) => call(bridge, "GET", path),
    /** Seconds go by on the server's clock, as when it was left alone: at once, and no timer runs for them. */
    skip: (seconds) => tell({ skip: seconds * 1000 }),
    /**
     * From now on its clock and its timers, also those that are set already, run this many times as fast.
     * For when it is left alone: a busy Mac takes longer to answer than a command may wait on such a clock.
     */
    hurry(times) {
      speed = times;
      return tell({ hurry: times });
    },
    /** What the server did since the last time this was asked: { processes, timers }. */
    did: () => tell({}),
    /** Waits for seconds of the server's clock. */
    secs: (n) => sleep(n * 1000 / speed),

    /**
     * A command, the way the server of a second client sends it. Resolves to { result } or
     * { error, dispatched, code, ran }, whatever else the reply says.
     */
    async send(type, payload = {}) {
      const headers = { ...json, "x-local-token": mac.secret(".safari-mcp-proxy-token") };
      const reply = await call(bridge, "POST", "/proxy-command", headers, { type, payload, profile });
      if (reply.code !== 200) return { status: reply.code, ...reply.body };
      const { result, error, dispatched, code, ran } = reply.body;
      return error ? { error, dispatched, code, ran } : { result };
    },

    /** An agent with the tools: agent(name, args) resolves to { text, isError }. */
    async agent() {
      const client = new Client({ name: "test-agent", version: "0.0.0" });
      await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${httpPort}/mcp`)));
      clients.push(client);
      return async (tool, args = {}) => {
        const reply = /** @type {any} */ (await client.callTool({ name: tool, arguments: args }));
        return { text: reply.content.map((part) => part.text).join("\n"), isError: Boolean(reply.isError) };
      };
    },

    /**
     * One context of the extension. `can` is what it tells /connect; an extension from before the bell
     * says nothing. Only a POST names where it comes from: Safari puts no Origin on an extension's GET.
     */
    extension({ can = undefined } = {}) {
      const token = mac.secret(".safari-mcp-bridge-token");
      const ctx = randomBytes(16).toString("hex");
      const cap = createHmac("sha256", token).update(`safari-mcp-bell-v1|${ctx}|${bridge}`).digest("hex");
      const Origin = `safari-web-extension://${randomUUID()}`;
      const signed = (id) => ({ "X-Safari-MCP-Token": token, "X-Safari-MCP-Worker": id });
      const post = (id, path, body = undefined) => call(bridge, "POST", path, { ...signed(id), Origin, ...json }, body);
      const connect = (id) => post(id, `/connect?verifier=existing-tab-v1&protocol=${PROTOCOL}&build=${BUILD}${can ? `&can=${can}` : ""}`);
      return {
        /**
         * What the server answers a background script that never proved its profile, and has written a
         * number into the title of a page to do so: { match, inconclusive }.
         */
        async prove(expectedProfile = profile) {
          const id = randomBytes(16).toString("hex");
          await connect(id);
          return (await post(id, "/verify-profile", { nonce: "123456789", expectedProfile })).body;
        },
        /** Its page asks for the bell. The promise is the answer; gone() closes the page. */
        bell(on = "automation") {
          const asked = call(bridge, "GET", `/bell?ctx=${ctx}&cap=${cap}&on=${on}`);
          asked.catch(() => {}); // a test may end with the page still waiting
          return asked;
        },
        /**
         * Safari loads its background script, which connects. `code` is the end of the handshake. With the
         * id of a script that was there before, that one connects again.
         */
        async load(id = randomBytes(16).toString("hex")) {
          await sleep(LOADS_IN_MS);
          const hello = await connect(id);
          const { code } = hello.code === 200 && profile ? await post(id, "/extension-verified") : hello;
          const worker = {
            id, code, wake: hello.body.wake,
            poll: () => call(bridge, "GET", "/poll", signed(id)),
            beat: () => post(id, "/heartbeat"),
            answer: (command, result = "done") => post(id, "/result", { type: "response", id: command.id, ...(result instanceof Error ? { error: result.message } : { result }) }),
            /** Takes the next command; empty polls are asked again, as the real worker does. */
            async take() {
              const since = Date.now();
              for (;;) {
                const reply = await worker.poll();
                if (reply.code === 200) return reply.body;
                if (reply.code !== 204) throw new Error(`/poll answered ${reply.code}\n${log}`);
                if (Date.now() - since > 40_000) throw new Error(`no command came\n${log}`);
              }
            },
            /** Takes the next command and answers it. */
            async serve(result = "done") {
              const command = await worker.take();
              await worker.answer(command, result);
              return command;
            },
          };
          return worker;
        },
      };
    },
  };
}
