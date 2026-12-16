// Unix-socket transport: `cli.js daemon --socket <path>` serves many MCP sessions from one
// on-demand process, like ssh's ControlMaster. A client is `nc -U <path>` (safari-mcp-attach), so
// the daemon is started by the launching app and its macOS permission grants stay with that app,
// and the socket's file permissions (0600 in a private directory) take the place of the HTTP
// token. See docs/socket-daemon-design.md.
//
// Exactly one daemon serves a path: it holds a kernel lock on `<path>.lock` for as long as it
// serves, and only the holder ever changes the path. The kernel drops the lock when the process
// dies, even on SIGKILL, so the lock file never goes stale and is never deleted.

import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { connect, createServer } from "node:net";
import { randomUUID } from "node:crypto";
import { chmodSync, closeSync, constants as fsConstants, lstatSync, openSync, unlinkSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { sessionCtx } from "./session-context.js";

// open(2)'s O_EXLOCK takes an exclusive flock() as part of the open; with O_NONBLOCK a held lock
// fails with EAGAIN instead of waiting. macOS and the BSDs define it as 0x20; Node does not export
// it, and Linux has no such flag (an unknown bit there would silently take no lock).
const O_EXLOCK = 0x20;

// Takes the lock that makes this process the only one allowed to change `socketPath`. Returns the
// lock's file descriptor, or null when another daemon holds it. The descriptor is close-on-exec
// (libuv opens every file that way), so children such as safari-helper never keep the lock alive.
function takeLock(socketPath) {
  if (process.platform !== "darwin") throw new Error("The socket daemon needs macOS (it locks with O_EXLOCK)");
  const { O_RDWR, O_CREAT, O_NONBLOCK, O_NOFOLLOW } = fsConstants;
  try {
    return openSync(`${socketPath}.lock`, O_RDWR | O_CREAT | O_NONBLOCK | O_NOFOLLOW | O_EXLOCK, 0o600);
  } catch (err) {
    if (err.code === "EAGAIN") return null;
    throw err;
  }
}

const SESSION_END_WAIT_MS = 3000; // how long idle exit waits for ended sessions' tab cleanup, like shutdown's cap
const OWNER_WAIT_MS = 2000; // how long a daemon that finds the lock taken waits for its holder to serve
const OWNER_POLL_MS = 50;
const PROBE_TIMEOUT_MS = 1000;

// Whether a daemon accepts connections on `socketPath`. A probe sends nothing, so it never
// becomes a session.
function answers(socketPath) {
  return new Promise((resolve) => {
    const probe = connect(socketPath);
    probe.setTimeout(PROBE_TIMEOUT_MS, () => { probe.destroy(); resolve(false); });
    probe.once("connect", () => { probe.destroy(); resolve(true); });
    probe.once("error", () => resolve(false));
  });
}

// Returns the lock, or null once another daemon serves the path. A holder that is still starting
// has the lock but no socket yet, and safari-mcp-attach counts a daemon that exits before anyone
// answers as a failed start, so this waits for the holder to answer, or takes the lock if the
// holder lets go of it (a failed start, or a shutdown).
async function takeLockOrAwaitOwner(socketPath) {
  const deadline = Date.now() + OWNER_WAIT_MS;
  while (true) {
    const lockFd = takeLock(socketPath);
    if (lockFd !== null) return lockFd;
    if (await answers(socketPath)) return null;
    if (Date.now() > deadline) throw new Error(`Cannot serve on ${socketPath}: another daemon holds ${socketPath}.lock but does not answer`);
    await sleep(OWNER_POLL_MS);
  }
}

// Clears the path for this daemon, which holds the lock. A socket there is a dead daemon's
// leftover and is removed; anything else (a file, a directory, a symlink) is never touched: it is
// an error.
function removeLeftoverSocket(socketPath) {
  let existing;
  try {
    existing = lstatSync(socketPath);
  } catch (err) {
    if (err.code === "ENOENT") return;
    throw err;
  }
  if (!existing.isSocket()) throw new Error(`Cannot serve on ${socketPath}: it exists and is not a socket`);
  unlinkSync(socketPath);
}

function listen(server, socketPath) {
  return new Promise((resolve, reject) => {
    const fail = (err) => reject(err.code === "EINVAL" || err.code === "ENAMETOOLONG"
      ? new Error(`Cannot bind ${socketPath} (${socketPath.length} characters; the OS limit is about 100): ${err.message}`, { cause: err })
      : err);
    server.once("error", fail);
    server.listen(socketPath, () => {
      server.off("error", fail);
      resolve();
    });
  });
}

// Binds a server to `socketPath` exclusively, or returns null when another daemon serves it.
// Nothing but the lock file is left behind on failure, and `release()` frees the path and then
// the lock, so a successor can start at once.
async function bindExclusive(socketPath, onConnection) {
  let lockFd = await takeLockOrAwaitOwner(socketPath);
  if (lockFd === null) return null;
  const server = createServer(onConnection);
  let serving = false;
  const quietly = (fn) => { try { fn(); } catch {} };
  // Sync only, so it can run in an exit handler. The path is removed before the lock is let go,
  // and while the lock is held no other daemon can have replaced it.
  const cleanup = () => {
    if (serving) quietly(() => unlinkSync(socketPath));
    if (lockFd !== null) quietly(() => closeSync(lockFd));
    serving = false;
    lockFd = null;
  };
  process.on("exit", cleanup);
  // Stops accepting and frees the path and the lock at once; only then waits for the server to
  // finish closing, so a slow close or an early process.exit() never holds up a successor.
  // server.close() also unlinks the path (libuv does so for the path it bound), synchronously and
  // so still under the lock.
  let released = null;
  const release = () => {
    released ??= (async () => {
      const closed = server.listening ? new Promise((resolve) => server.close(resolve)) : null;
      cleanup();
      process.off("exit", cleanup);
      await closed;
    })();
    return released;
  };
  try {
    removeLeftoverSocket(socketPath);
    await listen(server, socketPath);
    serving = true;
    chmodSync(socketPath, 0o600);
    server.on("error", (err) => console.error(`[Safari MCP] socket server error: ${err.message}`));
  } catch (err) {
    await release();
    throw err;
  }
  return { release };
}

// Calls `onIdle` once `idleExitSec` seconds pass after `arm()`; `stop()` cancels. The caller arms
// it at startup (a daemon nobody connects to must exit too) and whenever the last session ends.
// 0 never fires, and nothing fires after `dispose()`.
function idleWatch(idleExitSec, onIdle) {
  const fireIdle = () => Promise.resolve().then(onIdle).catch(() => {});
  let timer = null;
  let disposed = false;
  const stop = () => clearTimeout(timer);
  const arm = () => {
    stop();
    if (!disposed && idleExitSec > 0) timer = setTimeout(fireIdle, idleExitSec * 1000).unref();
  };
  const dispose = () => { disposed = true; stop(); }; // sessions closing later must not re-arm
  return { arm, stop, dispose };
}

/**
 * @param {() => import("@modelcontextprotocol/sdk/server/mcp.js").McpServer} createMcpServer
 * @param {{ socketPath: string, idleExitSec: number, onSessionClosed?: (id: string) => unknown, onIdle?: () => unknown }} options
 * `onSessionClosed` may return a promise; `close()` waits for it and idle exit waits up to 3 s, and its errors are ignored.
 */
export async function startSocketTransport(createMcpServer, { socketPath, idleExitSec, onSessionClosed, onIdle }) {
  const sockets = new Set();
  const sessions = new Set();
  const ending = new Set(); // onSessionClosed work still running
  const sessionsEnded = () => Promise.all(ending);
  let closed = false;
  // A session that just ended may still be closing its tabs; idle exit waits for that, up to
  // SESSION_END_WAIT_MS so a wedged tab close cannot keep the daemon alive, and stands down if a
  // new session arrived meanwhile (its end re-arms the timer).
  const idle = idleWatch(idleExitSec, async () => {
    await Promise.race([sessionsEnded(), sleep(SESSION_END_WAIT_MS, undefined, { ref: false })]);
    if (!closed && sessions.size === 0) await onIdle?.();
  });

  // The session starts on the connection's first byte, so a bare probe creates nothing.
  async function startSession(socket, firstChunk) {
    const sessionId = randomUUID();
    const server = createMcpServer(); // fresh server per session (McpServer is single-connection)
    const transport = new StdioServerTransport(socket, socket);
    sessions.add(sessionId);
    idle.stop();
    socket.once("close", () => {
      sessions.delete(sessionId);
      const work = Promise.resolve().then(() => onSessionClosed?.(sessionId)).catch(() => {});
      ending.add(work);
      work.then(() => ending.delete(work));
      server.close().catch(() => {});
      if (sessions.size === 0) idle.arm();
    });
    socket.pause();
    socket.unshift(firstChunk); // the transport has not listened yet; hand the chunk back to it
    await server.connect(transport);
    // Socket data callbacks do not inherit this connection's context, so each message sets it.
    const onmessage = transport.onmessage;
    transport.onmessage = (message, extra) => sessionCtx.run({ sessionId }, () => onmessage?.(message, extra));
    socket.resume(); // an explicit pause() stays in force until resumed
  }

  const onConnection = (socket) => {
    sockets.add(socket);
    socket.once("close", () => sockets.delete(socket));
    socket.on("error", () => {}); // a client that dies mid-call must not take the daemon down
    socket.once("data", (chunk) => startSession(socket, chunk).catch((err) => {
      console.error(`[Safari MCP] A socket session failed to start: ${err.message}`);
      socket.destroy();
    }));
  };

  const bound = await bindExclusive(socketPath, onConnection);
  if (!bound) return { kind: "socket", superseded: true };
  idle.arm();

  return {
    kind: "socket",
    socketPath,
    sessionCount: () => sessions.size,
    // Frees the path first, then ends every session and waits for its onSessionClosed work.
    async close() {
      closed = true;
      idle.dispose();
      const released = bound.release();
      const disconnected = [...sockets].map((socket) => new Promise((resolve) => socket.once("close", resolve)));
      for (const socket of sockets) socket.destroy();
      await Promise.all(disconnected);
      await sessionsEnded();
      await released;
    },
  };
}
