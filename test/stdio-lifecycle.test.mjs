import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { freePort } from "./free-port.mjs";
import { fakeExtension, fakeMac, serverCopy, startServer, until } from "./server-lab.mjs";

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

// Over HTTP, through a second server, from a shell and in a script it is the same: test/line.test.mjs.
test("a click that waits behind a script does not happen when its client takes it back", { timeout: 60_000 }, async (t) => {
  const mac = fakeMac(t);
  const port = await freePort();
  const server = await startServer(t, mac, { port, cwd: serverCopy(t, mac), env: { SAFARI_MCP_EXTENSION_ONLY: "1" } });
  const ran = [];
  let finish = null;
  const extension = fakeExtension({
    port, key: mac.secret(".safari-mcp-bridge-token"),
    run: ({ type, payload }) => {
      ran.push(`${type} ${payload.selector || ""}`.trim());
      if (type === "evaluate") return new Promise((resolve) => { finish = () => resolve({ result: "1" }); });
      return { result: type === "new_tab" ? { tabIndex: 2, url: payload.url, receipt: "r_00000000000000000000000000000001" } : `${type} done` };
    },
  });
  t.after(() => extension.stop());
  await extension.connect();
  const { receipt } = await server.ask("safari_new_tab", { url: "https://example.com/" });
  const esc = new AbortController();
  const call = (name, input) => server.client.callTool({ name, arguments: { receipt, ...input } }, undefined, { signal: esc.signal }).then(() => "answered", () => "taken back");
  const calls = [call("safari_evaluate", { script: "1" })];
  await until("the script to run", () => finish);
  calls.push(call("safari_click", { selector: "#pay" }), call("safari_click", { selector: "#pay" }));
  await until("both clicks to wait", async () => /line: 2 waiting/.test((await server.call("safari_doctor")).content[0].text));
  esc.abort("Esc");
  assert.deepEqual(await Promise.all(calls), Array(3).fill("taken back"));
  finish();
  await server.call("safari_click", { receipt, selector: "#ok" });
  assert.deepEqual(ran, ["new_tab", "evaluate", "click #ok"]);
});
