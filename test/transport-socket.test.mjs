#!/usr/bin/env node
/**
 * Integration tests for the Unix-socket daemon transport (`cli.js daemon --socket <path>`): one
 * process serves many MCP sessions, each client being `/usr/bin/nc -U <socket>` exactly as
 * safari-mcp-attach runs it. Uses real MCP clients against a stub server.
 *
 * Run:  node --test test/transport-socket.test.mjs
 */
import assert from "node:assert";
import { test, after } from "node:test";
import { spawn } from "node:child_process";
import { closeSync, constants as fsConstants, existsSync, linkSync, lstatSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, readlinkSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { once } from "node:events";
import { setTimeout as sleep } from "node:timers/promises";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { currentSessionId } from "../session-context.js";
import { planTransport } from "../transport.js";
import { startSocketTransport } from "../socket-transport.js";

const NC = "/usr/bin/nc";
const text = (res) => res.content[0].text;

// Unix socket paths are limited to 104 bytes on macOS, so keep the directory name short.
const dir = mkdtempSync(join(tmpdir().length > 40 ? "/tmp" : tmpdir(), "smcp-"));
after(() => rmSync(dir, { recursive: true, force: true }));
let n = 0;
const newSocketPath = () => join(dir, `s${n++}.sock`);

function makeStubServer() {
  const server = new McpServer({ name: "safari-mcp-test", version: "0.0.0" });
  const reply = (s) => ({ content: [{ type: "text", text: s }] });
  server.tool("ping", "returns pong", {}, async () => reply("pong"));
  server.tool("whoami", "returns the session id", {}, async () => reply(currentSessionId()));
  server.tool("slow", "waits 500 ms", {}, async () => { await sleep(500); return reply("done"); });
  return server;
}

async function connectClient(socketPath) {
  const client = new Client({ name: "test-client", version: "0.0.0" });
  await client.connect(new StdioClientTransport({ command: NC, args: ["-U", socketPath] }));
  return client;
}

async function startDaemon(options = {}) {
  const socketPath = options.socketPath ?? newSocketPath();
  const handle = await startSocketTransport(makeStubServer, { socketPath, idleExitSec: 0, ...options });
  return { handle, socketPath };
}

// A dead socket at `path`: a listener closed without unlinking. libuv removes the file on close,
// so a hard link keeps it.
async function makeStaleSocket(path) {
  const leftover = createServer();
  await new Promise((r) => leftover.listen(path, r));
  linkSync(path, `${path}.keep`);
  await new Promise((r) => leftover.close(r));
  renameSync(`${path}.keep`, path);
}

async function until(predicate, timeoutMs = 2000) {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    assert.ok(Date.now() < deadline, "timed out waiting for condition");
    await sleep(20);
  }
}

test("planTransport picks socket for \"daemon --socket\"", () => {
  const argv = ["node", "cli.js", "daemon", "--socket", "/t/s.sock"];
  assert.deepEqual(planTransport({}, argv), { kind: "socket", socketPath: "/t/s.sock", idleExitSec: 300 });
  assert.equal(planTransport({ SAFARI_MCP_IDLE_EXIT_SEC: "0" }, argv).idleExitSec, 0);
  assert.equal(planTransport({ SAFARI_MCP_IDLE_EXIT_SEC: "2147483" }, argv).idleExitSec, 2147483);
  // Past setTimeout's 2^31-1 ms the timer would fire at once.
  for (const invalid of ["nope", "", "  ", "-1", "1.5", "2147484"]) {
    assert.equal(planTransport({ SAFARI_MCP_IDLE_EXIT_SEC: invalid }, argv).idleExitSec, 300, `"${invalid}"`);
  }
  assert.equal(planTransport({ SAFARI_MCP_HTTP: "1" }, ["node", "cli.js"]).kind, "http");
  assert.equal(planTransport({}, []).kind, "stdio");
  assert.equal(planTransport({}, ["node", "cli.js", "daemon"]).kind, "stdio");
});

test("two clients get separate sessions on one daemon", async () => {
  const { handle, socketPath } = await startDaemon();
  try {
    const [a, b] = await Promise.all([connectClient(socketPath), connectClient(socketPath)]);
    assert.equal(text(await a.callTool({ name: "ping", arguments: {} })), "pong");
    assert.equal(text(await b.callTool({ name: "ping", arguments: {} })), "pong");
    const idA = text(await a.callTool({ name: "whoami", arguments: {} }));
    const idB = text(await b.callTool({ name: "whoami", arguments: {} }));
    assert.notEqual(idA, idB);
    for (const id of [idA, idB]) assert.match(id, /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
    assert.equal(handle.sessionCount(), 2);
    await Promise.all([a.close(), b.close()]);
  } finally {
    await handle.close();
  }
});

test("closing a client ends its session", async () => {
  const closed = [];
  const { handle, socketPath } = await startDaemon({ onSessionClosed: (id) => closed.push(id) });
  try {
    const client = await connectClient(socketPath);
    const id = text(await client.callTool({ name: "whoami", arguments: {} }));
    await client.close();
    await until(() => closed.length > 0);
    assert.deepEqual(closed, [id]);
    assert.equal(handle.sessionCount(), 0);
  } finally {
    await handle.close();
  }
});

test("a probe is not a session", async () => {
  const closed = [];
  const { handle, socketPath } = await startDaemon({ onSessionClosed: (id) => closed.push(id) });
  try {
    // Async spawn: the daemon runs in this process, so a blocking spawnSync would deadlock it.
    const probe = spawn(NC, ["-U", socketPath], { stdio: "ignore" });
    const [status] = await once(probe, "exit");
    assert.equal(status, 0);
    await sleep(100);
    assert.deepEqual(closed, []);
    assert.equal(handle.sessionCount(), 0);
  } finally {
    await handle.close();
  }
});

test("a client killed mid-call does not hurt the daemon", async () => {
  const uncaught = [];
  const onUncaught = (err) => uncaught.push(err);
  process.on("uncaughtException", onUncaught);
  const { handle, socketPath } = await startDaemon();
  try {
    const nc = spawn(NC, ["-U", socketPath], { stdio: ["pipe", "ignore", "ignore"] });
    const line = (msg) => JSON.stringify({ jsonrpc: "2.0", ...msg }) + "\n";
    nc.stdin.write(line({
      id: 1, method: "initialize",
      params: { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "x", version: "0" } },
    }));
    nc.stdin.write(line({ method: "notifications/initialized" }));
    nc.stdin.write(line({ id: 2, method: "tools/call", params: { name: "slow", arguments: {} } }));
    await sleep(50);
    nc.kill("SIGKILL");
    await sleep(700); // let the slow call finish and try to answer a dead socket

    const client = await connectClient(socketPath);
    assert.equal(text(await client.callTool({ name: "ping", arguments: {} })), "pong");
    await client.close();
    assert.deepEqual(uncaught, []);
  } finally {
    process.off("uncaughtException", onUncaught);
    await handle.close();
  }
});

test("idle exit fires after the last session and is cancelled by a new one", async () => {
  let idle = 0;
  const { handle, socketPath } = await startDaemon({ idleExitSec: 1, onIdle: () => idle++ });
  try {
    const client = await connectClient(socketPath);
    await sleep(1500);
    assert.equal(idle, 0, "must not fire while a session is open");
    await client.close();
    await until(() => idle > 0, 2500);
  } finally {
    await handle.close();
  }
});

test("a daemon nobody connects to goes idle too, and idleExitSec 0 never does", async () => {
  let idle = 0;
  const first = await startDaemon({ idleExitSec: 1, onIdle: () => idle++ });
  await until(() => idle > 0, 2500);
  await first.handle.close();

  let never = 0;
  const second = await startDaemon({ idleExitSec: 0, onIdle: () => never++ });
  await sleep(2000);
  assert.equal(never, 0);
  await second.handle.close();
});

test("a second daemon on the same socket is superseded", async () => {
  const { handle, socketPath } = await startDaemon();
  try {
    const second = await startSocketTransport(makeStubServer, { socketPath, idleExitSec: 0 });
    assert.deepEqual(second, { kind: "socket", superseded: true });
    const client = await connectClient(socketPath);
    assert.equal(text(await client.callTool({ name: "ping", arguments: {} })), "pong");
    await client.close();
  } finally {
    await handle.close();
  }
});

test("five daemons started at once: exactly one serves", async () => {
  const socketPath = newSocketPath();
  const handles = await Promise.all(
    Array.from({ length: 5 }, () => startSocketTransport(makeStubServer, { socketPath, idleExitSec: 0 }))
  );
  const serving = handles.filter((h) => !h.superseded);
  try {
    assert.equal(serving.length, 1);
    const client = await connectClient(socketPath);
    assert.equal(text(await client.callTool({ name: "ping", arguments: {} })), "pong");
    await client.close();
  } finally {
    for (const h of serving) await h.close();
  }
});

test("a stale socket left at the path is replaced", async () => {
  const socketPath = newSocketPath();
  await makeStaleSocket(socketPath);

  const { handle } = await startDaemon({ socketPath });
  try {
    const client = await connectClient(socketPath);
    assert.equal(text(await client.callTool({ name: "ping", arguments: {} })), "pong");
    await client.close();
    assert.equal(statSync(socketPath).mode & 0o777, 0o600);
  } finally {
    await handle.close();
  }
});

test("something that is not a live socket at the path is refused and left alone", async () => {
  const regular = newSocketPath();
  writeFileSync(regular, "mine");
  const dangling = newSocketPath();
  symlinkSync(join(dir, "nowhere"), dangling);
  const deadTarget = newSocketPath();
  await makeStaleSocket(deadTarget);
  const toDead = newSocketPath();
  symlinkSync(deadTarget, toDead);

  for (const path of [regular, dangling, toDead]) {
    const started = Date.now();
    await assert.rejects(startSocketTransport(makeStubServer, { socketPath: path, idleExitSec: 0 }), /not a socket/);
    assert.ok(Date.now() - started < 1000, "must fail fast");
    assert.ok(lstatSync(path), "the file must survive");
  }
  assert.equal(readFileSync(regular, "utf8"), "mine");
  assert.equal(readlinkSync(dangling), join(dir, "nowhere"));
  assert.equal(readlinkSync(toDead), deadTarget);
  assert.ok(lstatSync(deadTarget).isSocket(), "the dead socket behind the symlink must survive");
});

test("close ends open sessions and waits for their onSessionClosed work", async () => {
  const finished = [];
  const onSessionClosed = async (id) => { await sleep(300); finished.push(id); };
  const { handle, socketPath } = await startDaemon({ onSessionClosed });
  const client = await connectClient(socketPath);
  const id = text(await client.callTool({ name: "whoami", arguments: {} }));
  await handle.close();
  assert.deepEqual(finished, [id]);
  assert.ok(!existsSync(socketPath));
  await client.close().catch(() => {});
});

test("idle exit waits for the last session's onSessionClosed work", async () => {
  const events = [];
  const onSessionClosed = async () => { await sleep(1500); events.push("session closed"); };
  const { handle, socketPath } = await startDaemon({ idleExitSec: 1, onSessionClosed, onIdle: () => events.push("idle") });
  try {
    const client = await connectClient(socketPath);
    await client.close();
    await until(() => events.includes("idle"), 4000);
    assert.deepEqual(events, ["session closed", "idle"]);
  } finally {
    await handle.close();
  }
});

test("idle exit waits at most 3 s for a session cleanup that never finishes", async () => {
  let idleAt = 0;
  const { handle, socketPath } = await startDaemon({ idleExitSec: 1, onSessionClosed: () => new Promise(() => {}), onIdle: () => { idleAt = Date.now(); } });
  try {
    const client = await connectClient(socketPath);
    await client.close();
    const closedAt = Date.now();
    await until(() => idleAt > 0, 6000);
    assert.ok(idleAt - closedAt >= 3500, "it waits out the 1 s idle time and then the 3 s cap");
  } finally {
    // close() waits for the stuck cleanup forever (index.js caps it); it frees the path at once.
    await Promise.race([handle.close(), sleep(100)]);
  }
});

test("onIdle never fires after close, even with a session open at close time", async () => {
  let idle = 0;
  const { handle, socketPath } = await startDaemon({ idleExitSec: 1, onIdle: () => idle++ });
  const client = await connectClient(socketPath);
  await handle.close();
  await client.close().catch(() => {});
  await sleep(1500);
  assert.equal(idle, 0);
});

test("a failed bind leaves nothing behind", async () => {
  const socketPath = newSocketPath();
  mkdirSync(socketPath); // a directory in the way
  await assert.rejects(startSocketTransport(makeStubServer, { socketPath, idleExitSec: 1 }));
  // The lock file stays: it is never deleted, and a later daemon reuses it.
  assert.deepEqual(readdirSync(dir).filter((f) => f.startsWith(basename(socketPath))).sort(), [basename(socketPath), `${basename(socketPath)}.lock`]);
  assert.deepEqual(readdirSync(dir).filter((f) => f.startsWith(".")), []);

  await assert.rejects(startSocketTransport(makeStubServer, { socketPath: join(dir, "missing", "s.sock"), idleExitSec: 1 }));
  assert.deepEqual(readdirSync(dir).filter((f) => f.startsWith(".")), []);
});

test("while serving, the socket directory holds only the socket and its lock", async () => {
  const { handle, socketPath } = await startDaemon();
  try {
    assert.deepEqual(readdirSync(dirname(socketPath)).filter((f) => f.startsWith(basename(socketPath)) || f.startsWith(".")).sort(), [basename(socketPath), `${basename(socketPath)}.lock`]);
  } finally {
    await handle.close();
  }
});

test("close removes the socket", async () => {
  const { handle, socketPath } = await startDaemon();
  assert.ok(existsSync(socketPath));
  await handle.close();
  assert.ok(!existsSync(socketPath));
});

// Holds `<socketPath>.lock` the way a daemon does, standing in for one that is still starting.
const holdLock = (socketPath) => openSync(`${socketPath}.lock`, fsConstants.O_RDWR | fsConstants.O_CREAT | fsConstants.O_NONBLOCK | 0x20 /* O_EXLOCK */, 0o600);

test("a daemon that finds the lock taken waits for its holder to serve", async () => {
  const socketPath = newSocketPath();
  const lockFd = holdLock(socketPath);
  const holder = createServer();
  try {
    const second = startSocketTransport(makeStubServer, { socketPath, idleExitSec: 0 });
    await sleep(300);
    await new Promise((r) => holder.listen(socketPath, r));
    assert.deepEqual(await second, { kind: "socket", superseded: true });
  } finally {
    closeSync(lockFd);
    await new Promise((r) => holder.close(r));
  }
});

test("a daemon that finds the lock taken serves once its holder lets go without serving", async () => {
  const socketPath = newSocketPath();
  const lockFd = holdLock(socketPath);
  const second = startSocketTransport(makeStubServer, { socketPath, idleExitSec: 0 });
  await sleep(300);
  closeSync(lockFd);
  const handle = await second;
  try {
    assert.ok(!handle.superseded);
    const client = await connectClient(socketPath);
    assert.equal(text(await client.callTool({ name: "ping", arguments: {} })), "pong");
    await client.close();
  } finally {
    if (!handle.superseded) await handle.close();
  }
});

test("a lock holder that never serves is an error, not a silent exit", async () => {
  const socketPath = newSocketPath();
  const lockFd = holdLock(socketPath);
  try {
    await assert.rejects(startSocketTransport(makeStubServer, { socketPath, idleExitSec: 0 }), /does not answer/);
  } finally {
    closeSync(lockFd);
  }
});

test("a symlink at the lock path is refused and left alone", async () => {
  const socketPath = newSocketPath();
  symlinkSync(join(dir, "elsewhere"), `${socketPath}.lock`);
  await assert.rejects(startSocketTransport(makeStubServer, { socketPath, idleExitSec: 0 }), { code: "ELOOP" });
  assert.equal(readlinkSync(`${socketPath}.lock`), join(dir, "elsewhere"));
  assert.ok(!existsSync(join(dir, "elsewhere")));
});

test("a daemon that starts while another shuts down keeps its socket", async () => {
  const onSessionClosed = () => sleep(500); // a slow tab cleanup keeps the first daemon closing
  const first = await startDaemon({ onSessionClosed });
  const client = await connectClient(first.socketPath);
  const closing = first.handle.close();
  let second;
  try {
    await until(() => !existsSync(first.socketPath));
    second = await startSocketTransport(makeStubServer, { socketPath: first.socketPath, idleExitSec: 0 });
    assert.ok(!second.superseded, "the lock is free once the first daemon has let go of its path");
    await closing;
    const next = await connectClient(first.socketPath);
    assert.equal(text(await next.callTool({ name: "ping", arguments: {} })), "pong");
    await next.close();
  } finally {
    await closing;
    await client.close().catch(() => {});
    if (second && !second.superseded) await second.close();
  }
});

// A daemon in a child process, so the test can kill it. Resolves once it serves; a child that
// exits or answers anything else first fails the test and is killed.
async function startChildDaemon(socketPath) {
  const script = `
    import { McpServer } from ${JSON.stringify(import.meta.resolve("@modelcontextprotocol/sdk/server/mcp.js"))};
    import { startSocketTransport } from ${JSON.stringify(import.meta.resolve("../socket-transport.js"))};
    const handle = await startSocketTransport(() => new McpServer({ name: "child", version: "0" }), { socketPath: process.argv[1], idleExitSec: 0 });
    console.log(handle.superseded ? "superseded" : "serving");`;
  const child = spawn(process.execPath, ["--input-type=module", "-e", script, socketPath], { stdio: ["ignore", "pipe", "inherit"] });
  try {
    const first = await Promise.race([
      once(child.stdout, "data").then(([line]) => String(line).trim()),
      once(child, "exit").then(([code]) => `exited with ${code}`),
    ]);
    assert.equal(first, "serving");
    return child;
  } catch (err) {
    child.kill("SIGKILL");
    throw err;
  }
}

test("the lock dies with its process, even on SIGKILL", async () => {
  const socketPath = newSocketPath();
  const child = await startChildDaemon(socketPath);
  try {
    assert.deepEqual(await startSocketTransport(makeStubServer, { socketPath, idleExitSec: 0 }), { kind: "socket", superseded: true });
  } finally {
    child.kill("SIGKILL");
    await once(child, "exit");
  }
  assert.ok(lstatSync(socketPath).isSocket(), "a killed daemon leaves its socket behind");
  const { handle } = await startDaemon({ socketPath });
  try {
    const client = await connectClient(socketPath);
    assert.equal(text(await client.callTool({ name: "ping", arguments: {} })), "pong");
    await client.close();
  } finally {
    await handle.close();
  }
});

test("a child process of the daemon does not keep the lock", async () => {
  const { handle, socketPath } = await startDaemon();
  const child = spawn("/bin/sleep", ["30"], { stdio: "ignore" });
  try {
    await handle.close();
    const next = await startSocketTransport(makeStubServer, { socketPath, idleExitSec: 0 });
    assert.ok(!next.superseded, "the lock must not outlive the daemon in its children");
    await next.close();
  } finally {
    child.kill();
  }
});
