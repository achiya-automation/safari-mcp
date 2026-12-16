#!/usr/bin/env node
/**
 * Smoke tests for `cli.js daemon --socket <path>` running the real server: it boots, serves the
 * full tool list over the socket, exits 0 once idle (removing the socket), and a second daemon on
 * the same socket yields to the first.
 *
 * Run:  node --test test/socket-daemon-smoke.test.mjs
 */
import assert from "node:assert/strict";
import { test, after } from "node:test";
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { once } from "node:events";
import { setTimeout as sleep } from "node:timers/promises";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

// Unix socket paths are limited to 104 bytes on macOS, so keep the directory name short.
const dir = mkdtempSync(join(tmpdir().length > 40 ? "/tmp" : tmpdir(), "smcp-"));
const children = new Set();
after(() => {
  for (const child of children) child.kill("SIGKILL");
  rmSync(dir, { recursive: true, force: true });
});

// Same source as tests/smoke.test.js: the number of tools index.js registers.
const expectedToolCount = readFileSync("index.js", "utf8").match(/server\.tool\(/g).length;

async function freePort() {
  const server = createServer();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = /** @type {import("node:net").AddressInfo} */ (server.address());
  server.close();
  await once(server, "close");
  return port;
}

// The settings of the environment the tests run in must not reach the daemon: a tool subset
// would change the tool count, and a profile or HTTP mode would change what it serves.
function daemonEnv() {
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (key === "SAFARI_MCP_TOOLS" || key === "SAFARI_PROFILE" || key.startsWith("SAFARI_MCP_HTTP")) delete env[key];
  }
  return env;
}

async function spawnDaemon(socketPath, idleExitSec = 2) {
  const child = spawn(process.execPath, ["cli.js", "daemon", "--socket", socketPath], {
    env: {
      ...daemonEnv(),
      SAFARI_MCP_QUIET: "1",
      SAFARI_MCP_IDLE_EXIT_SEC: String(idleExitSec),
      // Never the production bridge ports: see test/bridge-port-takeover.test.mjs.
      SAFARI_MCP_BRIDGE_PORT: String(await freePort()),
      SAFARI_MCP_BRIDGE_WS_PORT: String(await freePort()),
    },
    stdio: ["ignore", "ignore", "pipe"],
  });
  children.add(child);
  let stderr = "";
  child.stderr.on("data", (chunk) => { stderr += chunk; });
  // "close", not "exit": only then has all of stderr been read.
  const exited = once(child, "close").then(([code]) => code);
  return { child, exited, stderr: () => stderr };
}

// Rejects after `ms`; the timer is cleared as soon as the race settles so it cannot hold the runner open.
async function withTimeout(promise, ms, what) {
  let timer;
  try {
    return await Promise.race([
      promise,
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`timed out waiting for ${what}`)), ms); }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

// Fails at once, with the daemon's stderr, if it exits before creating its socket.
async function waitForSocket(daemon, socketPath) {
  let settled = false;
  const earlyExit = daemon.exited.then((code) => {
    if (!settled) assert.fail(`the daemon exited with ${code} before creating its socket:\n${daemon.stderr()}`);
  });
  const appears = (async () => {
    while (!settled && !existsSync(socketPath)) await sleep(50);
  })();
  try {
    await withTimeout(Promise.race([appears, earlyExit]), 10_000, "the daemon's socket");
  } finally {
    settled = true; // stops the polling loop however the race ended
  }
}

async function listTools(socketPath) {
  const client = new Client({ name: "socket-daemon-smoke", version: "0.0.0" });
  const transport = new StdioClientTransport({ command: "/usr/bin/nc", args: ["-U", socketPath] });
  try {
    await client.connect(transport, { timeout: 10_000 });
    return (await client.listTools(undefined, { timeout: 10_000 })).tools;
  } finally {
    await client.close().catch(() => {});
    await transport.close().catch(() => {});
  }
}

test("socket daemon boots, serves tools, and exits when idle", async () => {
  const socketPath = join(dir, "d.sock");
  const daemon = await spawnDaemon(socketPath);
  try {
    await waitForSocket(daemon, socketPath);
    assert.equal((await listTools(socketPath)).length, expectedToolCount);
    assert.equal(await withTimeout(daemon.exited, 6000, "the idle daemon to exit"), 0);
    assert.ok(!existsSync(socketPath), "the socket should be removed on exit");
  } finally {
    daemon.child.kill("SIGKILL");
  }
});

test("a second daemon on the same socket exits 0 and leaves the first serving", async () => {
  const socketPath = join(dir, "e.sock");
  const first = await spawnDaemon(socketPath, 60);
  let second;
  try {
    await waitForSocket(first, socketPath);
    second = await spawnDaemon(socketPath);
    assert.equal(await withTimeout(second.exited, 5000, "the second daemon to exit"), 0);
    assert.equal(second.stderr(), "", "a superseded daemon must stay silent when quiet");
    assert.equal((await listTools(socketPath)).length, expectedToolCount);
  } finally {
    first.child.kill("SIGKILL");
    second?.child.kill("SIGKILL");
  }
});
