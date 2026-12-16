#!/usr/bin/env node
/**
 * Tests for safari-mcp-attach, the sh script an MCP client runs as its stdio server. Each test
 * builds a fake package (the real script, a package.json and a stub cli.js that runs the real
 * socket transport around a one-tool server) so the daemon semantics are real but nothing needs
 * Safari.
 *
 * Run:  node --test test/attach.test.mjs
 */
import assert from "node:assert/strict";
import { test, after } from "node:test";
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { once } from "node:events";
import { setTimeout as sleep } from "node:timers/promises";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const repo = join(dirname(fileURLToPath(import.meta.url)), "..");
const attachScript = join(repo, "safari-mcp-attach");
const mcpServerModule = pathToFileURL(join(repo, "node_modules/@modelcontextprotocol/sdk/dist/esm/server/mcp.js")).href;
const socketTransportModule = pathToFileURL(join(repo, "socket-transport.js")).href;

// The stub daemon: records its pid, arguments and SAFARI_MCP_HTTP, serves "ping" over the real socket
// transport, and exits 0 when idle or when another daemon already serves the socket.
const stubCli = `#!/usr/bin/env node
import { appendFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { McpServer } from "${mcpServerModule}";
import { startSocketTransport } from "${socketTransportModule}";

const here = dirname(fileURLToPath(import.meta.url));
appendFileSync(join(here, "starts.log"), process.pid + "\\n");
writeFileSync(join(here, "args.txt"), process.argv.slice(2).join(" "));
writeFileSync(join(here, "http.txt"), process.env.SAFARI_MCP_HTTP ?? "unset");

const createMcpServer = () => {
  const server = new McpServer({ name: "stub", version: "0.0.0" });
  server.tool("ping", "returns pong", {}, async () => ({ content: [{ type: "text", text: "pong" }] }));
  return server;
};
const handle = await startSocketTransport(createMcpServer, {
  socketPath: process.argv[process.argv.indexOf("--socket") + 1],
  idleExitSec: Number(process.env.SAFARI_MCP_IDLE_EXIT_SEC),
  onIdle: async () => { await handle.close(); process.exit(0); },
});
if (handle.superseded) process.exit(0);
`;

const roots = [];
after(() => {
  for (const root of roots) {
    for (const pid of readPids(root)) {
      try { process.kill(pid, "SIGKILL"); } catch { /* already gone */ }
    }
    rmSync(root, { recursive: true, force: true });
  }
});

function readPids(root) {
  try {
    return readFileSync(join(root, "pkg/starts.log"), "utf8").split("\n").filter(Boolean).map(Number);
  } catch {
    return [];
  }
}

const isAlive = (pid) => {
  try { process.kill(pid, 0); return true; } catch { return false; }
};

// A fake installed package plus a private socket directory. Under /tmp, as TMPDIR paths are long
// and a socket path may not exceed 104 bytes.
function setup({ cli = stubCli } = {}) {
  const root = mkdtempSync("/tmp/smcp-att-");
  roots.push(root);
  const pkg = join(root, "pkg");
  const sockDir = join(root, "s");
  mkdirSync(pkg);
  mkdirSync(sockDir, { mode: 0o700 });
  copyFileSync(attachScript, join(pkg, "safari-mcp-attach"));
  chmodSync(join(pkg, "safari-mcp-attach"), 0o755);
  writeFileSync(join(pkg, "package.json"), '{\n  "name": "fake",\n  "version": "9.9.9",\n  "type": "module"\n}\n');
  writeFileSync(join(pkg, "cli.js"), cli, { mode: 0o755 });
  const attach = join(pkg, "safari-mcp-attach");
  const env = { SAFARI_MCP_SOCKET_DIR: sockDir, SAFARI_MCP_IDLE_EXIT_SEC: "30" };
  return { root, pkg, sockDir, attach, env, sockets: () => readdirSync(sockDir).filter((f) => f.endsWith(".sock")) };
}

// Connects a client and runs ping; the client is always closed.
async function ping({ attach, env }, extraEnv = {}) {
  const client = new Client({ name: "test", version: "0.0.0" });
  try {
    await client.connect(new StdioClientTransport({ command: attach, env: { ...env, ...extraEnv } }));
    const res = await client.callTool({ name: "ping", arguments: {} });
    return res.content[0].text;
  } finally {
    await client.close();
  }
}

function runAttach({ attach, env }, timeout = 20000) {
  const started = Date.now();
  const res = spawnSync(attach, [], { env: { PATH: process.env.PATH, ...env }, input: "", timeout, encoding: "utf8" });
  return { status: res.status, stderr: res.stderr, ms: Date.now() - started };
}

test("first client starts a daemon, second reuses it", async () => {
  const t = setup();
  assert.equal(await ping(t), "pong");
  assert.equal(await ping(t), "pong");
  assert.equal(readPids(t.root).length, 1);
});

test("concurrent first clients start one daemon", async () => {
  const t = setup();
  const answers = await Promise.all([ping(t), ping(t), ping(t)]);
  assert.deepEqual(answers, ["pong", "pong", "pong"]);
  const deadline = Date.now() + 5000;
  let alive;
  do {
    alive = readPids(t.root).filter(isAlive);
    if (alive.length <= 1) break;
    await sleep(100);
  } while (Date.now() < deadline);
  assert.equal(alive.length, 1, `daemons alive: ${alive}`);
  assert.equal(t.sockets().length, 1);
});

test("different settings get different daemons", async () => {
  const t = setup();
  await ping(t);
  await ping(t, { MCP_MAX_TABS: "3" });
  assert.equal(t.sockets().length, 2);
});

test("HTTP settings do not change the socket", async () => {
  const t = setup();
  await ping(t, { SAFARI_MCP_HTTP: "1", SAFARI_MCP_HTTP_PORT: "9999" });
  assert.equal(readFileSync(join(t.pkg, "http.txt"), "utf8"), "unset");
  await ping(t);
  assert.equal(t.sockets().length, 1);
  assert.equal(readPids(t.root).length, 1);
});

test("the daemon survives a kill of the client's process group", async () => {
  const t = setup();
  const child = spawn(t.attach, [], { env: { PATH: process.env.PATH, ...t.env }, detached: true, stdio: ["pipe", "pipe", "ignore"] });
  try {
    child.stdin.write('{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-03-26","capabilities":{},"clientInfo":{"name":"t","version":"0"}}}\n');
    const timeout = new AbortController();
    try {
      await Promise.race([once(child.stdout, "data"), sleep(10000, null, { signal: timeout.signal }).then(() => assert.fail("no reply from the daemon"))]);
    } finally {
      timeout.abort();
    }
    const [daemon] = readPids(t.root);
    process.kill(-child.pid, "SIGTERM");
    await once(child, "exit");
    await sleep(300);
    assert.ok(isAlive(daemon), "the daemon died with the client's process group");
  } finally {
    child.kill("SIGKILL");
  }
});

test("a GUI client's minimal PATH still finds the node next to the script", async () => {
  const t = setup();
  const bin = join(t.root, "bin");
  mkdirSync(bin);
  symlinkSync(process.execPath, join(bin, "node"));
  symlinkSync(t.attach, join(bin, "safari-mcp-attach"));
  const gui = { ...t, attach: join(bin, "safari-mcp-attach") };
  assert.equal(await ping(gui, { PATH: "/usr/bin:/bin:/usr/sbin:/sbin" }), "pong");
  assert.equal(readPids(t.root).length, 1);
});

test("refuses an unsafe directory", () => {
  const t = setup();
  chmodSync(t.sockDir, 0o755);
  const loose = runAttach(t);
  assert.equal(loose.status, 1);
  assert.ok(loose.stderr.includes(t.sockDir), loose.stderr);

  chmodSync(t.sockDir, 0o700);
  const link = join(t.root, "link");
  symlinkSync(t.sockDir, link);
  const linked = runAttach({ ...t, env: { ...t.env, SAFARI_MCP_SOCKET_DIR: link } });
  assert.equal(linked.status, 1);
  const slashed = runAttach({ ...t, env: { ...t.env, SAFARI_MCP_SOCKET_DIR: `${link}/` } });
  assert.equal(slashed.status, 1);
  assert.ok(slashed.stderr.includes(link), slashed.stderr);
  assert.ok(linked.stderr.includes(link), linked.stderr);
  const dangling = join(t.root, "dangling");
  symlinkSync(join(t.root, "nowhere"), dangling);
  const broken = runAttach({ ...t, env: { ...t.env, SAFARI_MCP_SOCKET_DIR: dangling } });
  assert.equal(broken.status, 1);
  assert.match(broken.stderr, /not a symlink/);
  assert.doesNotMatch(broken.stderr, /mkdir/);
  assert.equal(readPids(t.root).length, 0);
});

test("a TMPDIR ending in a slash gives a socket path without //", async () => {
  const t = setup();
  const tmp = join(t.root, "tmp");
  mkdirSync(tmp);
  const { SAFARI_MCP_SOCKET_DIR: _unused, ...env } = t.env;
  await ping({ ...t, env }, { TMPDIR: `${tmp}/` });
  const args = readFileSync(join(t.pkg, "args.txt"), "utf8");
  assert.ok(args.includes(`${tmp}/safari-mcp/`), args);
  assert.ok(!args.includes("//"), args);
});

test("refuses a relative socket directory", () => {
  const t = setup();
  const res = runAttach({ ...t, env: { ...t.env, SAFARI_MCP_SOCKET_DIR: "rel/dir" } });
  assert.equal(res.status, 1);
  assert.match(res.stderr, /absolute/);
});

test("refuses a socket path over 104 bytes", () => {
  const t = setup();
  const long = runAttach({ ...t, env: { ...t.env, SAFARI_MCP_SOCKET_DIR: join(t.root, "d".repeat(100)) } });
  assert.equal(long.status, 1);
  assert.match(long.stderr, /104/);
  assert.equal(readPids(t.root).length, 0);
});

test("fails fast when the daemon dies", () => {
  const t = setup({ cli: "#!/bin/sh\necho boom >&2\nexit 1\n" });
  const res = runAttach(t);
  assert.equal(res.status, 1);
  assert.ok(res.ms < 5000, `took ${res.ms} ms`);
  assert.match(res.stderr, /[0-9a-f]{16}\.log/);
  const log = readdirSync(t.sockDir).find((f) => f.endsWith(".log"));
  assert.match(readFileSync(join(t.sockDir, log), "utf8"), /boom/);
});

test("script is POSIX sh", () => {
  assert.equal(spawnSync("sh", ["-n", attachScript]).status, 0);
  if (spawnSync("shellcheck", ["--version"]).status === 0) {
    assert.equal(spawnSync("shellcheck", ["-s", "sh", attachScript]).status, 0);
  }
});
