import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { createServer } from "node:net";
import { test } from "node:test";
import { fakeMac, serverCopy, startServer } from "./server-lab.mjs";

async function freePort() {
  const server = createServer();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = /** @type {import("node:net").AddressInfo} */ (server.address());
  server.close();
  await once(server, "close");
  return port;
}

function withTimeout(promise, timeoutMs, message) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(message)), timeoutMs);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

test("stdio server exits when the client closes stdin", { timeout: 15_000 }, async () => {
  const child = spawn(process.execPath, ["index.js"], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      SAFARI_MCP_QUIET: "1",
      // Never the production bridge ports: a run during a daemon restart took 9224 and
      // left the LaunchAgent daemon a secondary with no primary (15.9.26).
      SAFARI_MCP_BRIDGE_PORT: String(await freePort()),
      SAFARI_MCP_BRIDGE_WS_PORT: String(await freePort()),
    },
    stdio: ["pipe", "pipe", "pipe"],
  });
  const exit = once(child, "exit");
  const stderr = [];
  child.stderr.on("data", (chunk) => stderr.push(chunk.toString()));

  try {
    const response = once(child.stdout, "data");
    child.stdin.write(
      `${JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2025-06-18",
          capabilities: {},
          clientInfo: { name: "stdio-lifecycle-test", version: "1.0.0" },
        },
      })}\n`
    );

    await withTimeout(response, 10_000, `server did not initialize\n${stderr.join("")}`);
    child.stdin.end();

    const [code, signal] = await withTimeout(
      exit,
      5_000,
      `server remained alive after stdin closed\n${stderr.join("")}`
    );
    assert.equal(code, 0);
    assert.equal(signal, null);
  } finally {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill("SIGTERM");
      await withTimeout(exit, 5_000, "server did not stop during test cleanup").catch(() => {
        child.kill("SIGKILL");
      });
    }
  }
});

// A log is read by somebody who looks for a fault. The greeting took four lines of it, two of them
// empty, with a lion, a boast and a request for a star.
test("once a day the log says in one plain line which version runs", { timeout: 60_000 }, async (t) => {
  const { version } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  const mac = fakeMac(t);
  const cwd = serverCopy(t, mac);
  const start = async (SAFARI_MCP_QUIET) => {
    const server = await startServer(t, mac, { port: await freePort(), cwd, env: { SAFARI_MCP_QUIET } });
    const { tools } = await server.client.listTools();
    await server.stop();
    const greeting = server.stderr().split("\n").slice(0, -1).filter((line) => !line || line.includes(version) || /ready|star:|https:/i.test(line));
    return { greeting, tools: tools.length };
  };
  assert.deepEqual((await start("1")).greeting, [], "SAFARI_MCP_QUIET=1 leaves it out");
  const { greeting, tools } = await start("0");
  assert.deepEqual(greeting, [`[Safari MCP] v${version} is ready with ${tools} tools.`]);
  assert.deepEqual((await start("0")).greeting, [], "once a day");
});
