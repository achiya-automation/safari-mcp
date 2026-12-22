// What the control tests share. signedClient() speaks the control channel the way the popup, the app and the
// command line do: it takes a challenge, checks that the server holds the key, and signs the one request it makes.
// wholeServer() runs this checkout's index.js, called by a real MCP client, with a Safari that is not there.
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { hmacHex, requestProofMessage, serverProofMessage } from "../bridge-challenge.js";
import { controlKey } from "../control.js";

const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

/** One HTTP request: { code, headers, body }, with the body parsed when it is JSON. */
export function call(port, method, path, headers = {}, body = undefined) {
  return new Promise((resolve, reject) => {
    const req = request({ host: "127.0.0.1", port, method, path, headers }, (res) => {
      let text = "";
      res.on("data", (chunk) => { text += chunk; });
      res.on("end", () => {
        let parsed = null;
        try { parsed = JSON.parse(text); } catch {}
        resolve({ code: res.statusCode, headers: res.headers, body: parsed });
      });
    });
    req.on("error", reject);
    if (body) req.write(body);
    req.end();
  });
}

/**
 * Returns send("POST /control/v1/pause/30"), which signs with `key`. Per request, `key`, `signPath` and
 * `headers` can be made wrong; `signedPort` is the port the server believes it listens on.
 */
export function signedClient(port, key, { signedPort = port, prefix = "/control/v1" } = {}) {
  return async (line, { key: signWith = key, signPath, headers = {}, body, workerId = `app-${randomBytes(4).toString("hex")}` } = {}) => {
    const [method, path] = line.split(" ");
    const mine = randomBytes(24).toString("hex");
    const { body: challenge } = await call(port, "GET", `${prefix}/challenge?c=${mine}`);
    if (challenge?.proof !== hmacHex(key, serverProofMessage(mine, challenge?.nonce, signedPort))) throw new Error("this server does not hold the key");
    const proof = hmacHex(signWith, requestProofMessage({ nonce: challenge.nonce, workerId, port: signedPort, method, path: signPath || path }));
    return call(port, method, path, {
      "x-safari-mcp-nonce": challenge.nonce, "x-safari-mcp-worker": workerId, "x-safari-mcp-proof": proof, ...headers,
    }, body);
  };
}

// ---------- a whole server ----------

const CHECKOUT = fileURLToPath(new URL("..", import.meta.url));
// Every program through which the server could reach this Mac. Its stand-in notes the call and fails, so that to
// the server only the extension answers. Safari is closed until safariRuns() says otherwise, so a test with an
// extension says so first: one that answers without a Safari is something no server has to understand.
const STAND_INS = ["osascript", "pgrep", "open", "ps", "ioreg", "screencapture", "pbcopy", "pbpaste", "codesign"];

/** A Mac of its own for the servers of one test: a home folder, a copy of this checkout, and the stand-ins. */
export function makeMac() {
  const root = mkdtempSync(join(tmpdir(), "safari-mcp-control-server-"));
  const [bin, app, home] = ["bin", "app", "home"].map((name) => join(root, name));
  for (const folder of [bin, app, home]) mkdirSync(folder);
  for (const name of STAND_INS) {
    const says = {
      pgrep: `[ -e "${root}/running" ] && echo 4242 && exit 0\n`,
      ps: `[ -e "${root}/running" ] && echo "Tue Dec 22 12:00:00 2026" && exit 0\n`,
      ioreg: "exit 0\n", // names no locked screen
    }[name] || "";
    writeFileSync(join(bin, name), `#!/bin/sh\nprintf '%s\\036' "${name} $*" >> "${root}/called"\n${says}exit 1\n`);
    chmodSync(join(bin, name), 0o755);
  }
  for (const file of readdirSync(CHECKOUT)) {
    if (!/\.js$/.test(file) || file === "eslint.config.js") continue;
    writeFileSync(join(app, file), readFileSync(join(CHECKOUT, file), "utf8")
      .replace(/"\/(?:usr\/s?bin|bin)\/(\w+)"/g, (path, name) => (STAND_INS.includes(name) ? JSON.stringify(join(bin, name)) : path)));
  }
  copyFileSync(join(CHECKOUT, "package.json"), join(app, "package.json"));
  for (const name of ["extension", "node_modules"]) symlinkSync(join(CHECKOUT, name), join(app, name));
  writeFileSync(join(app, "safari-helper"),
    `#!/bin/sh\nwhile read -r line; do printf '%s\\036' "safari-helper $line" >> "${root}/called"; echo '{"error":"there is no Safari in this test"}'; done\n`);
  chmodSync(join(app, "safari-helper"), 0o755);
  return {
    root, bin, app, home,
    safariRuns: () => writeFileSync(join(root, "running"), ""),
    /** The programs that were called, each with what it was given. A script of many lines is one of them. */
    called: () => (existsSync(join(root, "called")) ? readFileSync(join(root, "called"), "utf8").split("\x1e").slice(0, -1) : []),
    remove: () => rmSync(root, { recursive: true, force: true, maxRetries: 3 }),
  };
}

export async function freePort() {
  const probe = createServer();
  await new Promise((resolve) => { probe.listen(0, "127.0.0.1", resolve); });
  const { port } = /** @type {import("node:net").AddressInfo} */ (probe.address());
  await new Promise((resolve) => { probe.close(resolve); });
  return port;
}

/**
 * Starts index.js as the shared daemon. A second one with the same `mac` and `port` finds the bridge taken and
 * works through the first, as the server of a second client on a Mac does. `env` adds to its environment.
 */
export async function wholeServer({ mac, port, profile = "Agents", env = {} }) {
  const httpPort = await freePort();
  const inherited = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("SAFARI_")));
  const child = spawn(process.execPath, [join(mac.app, "index.js")], {
    cwd: mac.app, stdio: ["ignore", "ignore", "pipe"],
    env: {
      ...inherited, HOME: mac.home, PATH: `${mac.bin}:/usr/bin:/bin`, SAFARI_MCP_QUIET: "1", SAFARI_MCP_HTTP: "1",
      SAFARI_MCP_HTTP_PORT: String(httpPort), SAFARI_MCP_BRIDGE_PORT: String(port), SAFARI_MCP_BRIDGE_WS_PORT: String(await freePort()),
      SAFARI_MCP_WAKE: "legacy", // waking the extension asks for programs too, and wake-bridge.test.mjs is about that
      ...(profile ? { SAFARI_PROFILE: profile } : {}), ...env,
    },
  });
  let log = "";
  child.stderr.on("data", (chunk) => { log += chunk; });
  const clients = [];
  const until = async (what, ready) => {
    for (const deadline = Date.now() + 60_000; !await ready(); await sleep(20)) {
      if (Date.now() > deadline || child.exitCode !== null) throw new Error(`${what} did not come:\n${log}`);
    }
  };
  const stop = async () => {
    await Promise.all(clients.map((one) => one.close().catch(() => {})));
    if (child.exitCode !== null) return;
    const gone = new Promise((resolve) => { child.once("exit", resolve); });
    child.kill("SIGTERM");
    await Promise.race([gone, sleep(3000).then(() => child.kill("SIGKILL"))]);
  };
  try {
    await until("the bridge", () => log.includes(`listening on port ${port} (extension host)`) || log.includes(`HTTP port ${port} in use`));
    await until("the MCP port", () => call(httpPort, "GET", "/healthz").then(() => true, () => false));
  } catch (error) {
    await stop();
    throw error;
  }
  const token = readFileSync(join(mac.home, ".safari-mcp-bridge-token"), "utf8").trim();
  const ask = signedClient(port, controlKey(token));
  return {
    port, httpPort, token, ask, until, stop, log: () => log,
    status: async () => (await ask("GET /control/v1/status")).body,
    /** An agent: tool(name, args) resolves to { text, isError, ms }, and tool.ping() to the ms that a request takes which asks for nothing. */
    agent: async (name = "claude-code") => {
      const client = new Client({ name, version: "0.0.0" });
      await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${httpPort}/mcp`)));
      clients.push(client);
      const tool = async (tool, args = {}, options = undefined) => {
        const started = performance.now();
        const reply = /** @type {any} */ (await client.callTool({ name: tool, arguments: args }, undefined, options));
        return { text: reply.content.map((part) => part.text).join("\n"), isError: Boolean(reply.isError), ms: performance.now() - started };
      };
      const ping = async () => {
        const started = performance.now();
        await client.ping();
        return performance.now() - started;
      };
      return Object.assign(tool, { client, ping });
    },
  };
}

/**
 * The extension's side of the bridge. It connects as the real one does, takes one command after the other, and
 * answers each with what `answers[type]` returns, or with a plausible reply. `commands` is what reached it, and
 * `revisions` the revision each poll reply carried. `asleep` holds its polls back, as Safari does with a worker it suspended.
 */
export async function fakeExtension({ port, token, answers = {}, can = "" }) {
  const headers = {
    Origin: "safari-web-extension://0123ABCD-test", "X-Safari-MCP-Token": token, "X-Safari-MCP-Worker": randomBytes(16).toString("hex"),
  };
  const send = (method, path, body = undefined) => call(port, method, path,
    { ...headers, ...(body ? { "Content-Type": "application/json" } : {}) }, body && JSON.stringify(body));
  const build = readFileSync(join(CHECKOUT, "worker-upgrade.js"), "utf8").match(/EXTENSION_BUILD = "([^"]+)"/)[1];
  const it = { commands: [], revisions: [], answers, asleep: false, stop: () => { stopped = true; }, sent: (type) => it.commands.filter((one) => one.type === type) };
  let stopped = false;
  const connect = async () => {
    const hello = await send("POST", `/connect?verifier=existing-tab-v1&protocol=popup-opener-lease-v2&build=${build}${can ? `&can=${can}` : ""}`);
    if (hello.code !== 200) throw new Error(`the bridge refused the extension: ${hello.code}`);
    await send("POST", "/extension-verified");
  };
  const usual = {
    new_tab: ({ url = "" }) => ({ title: "", safeUrl: url, receipt: randomBytes(24).toString("base64url"), tabIndex: 1 }),
    close_tab: () => "Tab closed",
    read_page: () => JSON.stringify({ title: "A page", url: "https://example.com/", text: "Some text" }),
  };
  await connect();
  void (async () => {
    while (!stopped) {
      if (it.asleep) { await sleep(10); continue; }
      const reply = await send("GET", "/poll").catch(() => null);
      if (!reply) { await sleep(20); continue; }
      it.revisions.push(Number(reply.headers["x-safari-mcp-control-rev"]));
      if (reply.code === 409) { await connect().catch(() => {}); continue; }
      if (reply.code !== 200) continue;
      const command = reply.body;
      it.commands.push(command);
      let result = null;
      let error;
      try { result = await (it.answers[command.type] || usual[command.type] || (() => "done"))(command.payload, command); } catch (err) { error = String(err.message); }
      await send("POST", "/result", { type: "response", id: command.id, ...(error ? { error } : { result }) }).catch(() => {});
    }
  })();
  return it;
}
