#!/usr/bin/env node
/**
 * safari_setup and /proxy-check in a running server. setup.test.mjs proves every step with stand-ins;
 * this proves the wiring: the real index.js over stdio, and an extension that knocks, pairs and
 * signs in the way the real one does (server-lab.mjs).
 *
 * Run:  node --test test/setup-server.test.mjs
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync, statSync } from "node:fs";
import { createServer } from "node:http";
import { once } from "node:events";
import { join } from "node:path";
import { fakeExtension, fakeMac, freePort, startServer, until } from "./server-lab.mjs";

const version = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version;
const codeIn = (text) => text.match(/\b\d{4}-\d{4}\b/)?.[0];

test("a new Mac gets from nothing to a working connection through safari_setup alone", { timeout: 60_000 }, async (t) => {
  const mac = fakeMac(t);
  const port = await freePort();
  const server = await startServer(t, mac, { port });
  const extension = fakeExtension({ port });
  t.after(() => extension.stop());

  const missing = await server.ask("safari_setup");
  assert.equal(missing.step, "get_app", JSON.stringify(missing));
  assert.deepEqual(Object.keys(missing), ["step", "say", "detail"]);

  // The person installs it while the agent's next call waits.
  setTimeout(() => mac.installApp(), 1500);
  const installed = await server.ask("safari_setup");
  assert.equal(installed.step, "turn_on", JSON.stringify(installed));

  const typing = await server.ask("safari_setup");
  assert.equal(typing.step, "type_code", JSON.stringify(typing));
  const code = codeIn(typing.say);
  assert.ok(code, typing.say);

  assert.equal((await extension.pair("0000-0000" === code ? "1111-1111" : "0000-0000")).status, 401);
  assert.deepEqual(await extension.pair(code), { status: 200, error: "" });
  assert.equal(await extension.connect(), 200);
  assert.deepEqual((await server.ask("safari_setup")).step, "ready");

  // Written down, so that tomorrow's server knows an extension that sleeps from one that was never there.
  const record = join(mac.home, ".safari-mcp", "setup.json");
  assert.equal(JSON.parse(readFileSync(record, "utf8")).connected[""].build, "2.10.38");
  assert.equal(statSync(record).mode & 0o777, 0o600);

  const started = [...new Set(mac.started().map((line) => line.split(" ")[0]))].sort();
  assert.deepEqual(started, ["pgrep", "pluginkit", "plutil"], "looking needs no script, opens nothing and asks macOS for nothing");
  assert.ok(!server.stderr().includes(code), "a code never reaches the log");
});

test("an extension with the key of another Mac is recognised, and the code comes first", { timeout: 60_000 }, async (t) => {
  const mac = fakeMac(t);
  mac.installApp();
  const port = await freePort();
  const server = await startServer(t, mac, { port });
  const extension = fakeExtension({ port, key: "cd".repeat(32) });
  assert.equal(await extension.connect(), 0, "it leaves when the host cannot prove that it holds the same key");

  const next = await server.ask("safari_setup");
  assert.equal(next.step, "type_code", JSON.stringify(next));
  assert.ok(codeIn(next.say));
});

test("a second server answers for the first one, and a page needs no wait after \"ready\"", { timeout: 60_000 }, async (t) => {
  const mac = fakeMac(t);
  mac.installApp();
  const port = await freePort();
  const first = await startServer(t, mac, { port });
  const second = await startServer(t, mac, { port });
  await second.logs(/in use — will proxy/);

  const check = async (token) => fetch(`http://127.0.0.1:${port}/proxy-check?profile=`, { headers: { "x-local-token": token } });
  assert.equal((await check("nonsense")).status, 403);
  const before = await (await check(mac.secret(".safari-mcp-proxy-token"))).json();
  assert.deepEqual(before, {
    extensionConnected: false, profileMatch: true, version, profile: "",
    signs: { needsCode: false, oldCopy: false, otherProfile: false, unproven: false, alsoOn: 0 },
  });

  // It connects only now, long before the second server asks the first one again by itself.
  const commands = [];
  const extension = fakeExtension({
    port, key: mac.secret(".safari-mcp-bridge-token"),
    run: (command) => {
      commands.push(command.type);
      return { result: [] };
    },
  });
  t.after(() => extension.stop());
  assert.equal(await extension.connect(), 200);

  const ready = await second.ask("safari_setup");
  assert.equal(ready.step, "ready", JSON.stringify(ready));
  assert.doesNotMatch(ready.detail, /copy of Safari MCP/, "both have the same version");
  assert.deepEqual(commands.splice(0), ["list_tabs"], "whether Safari lets it work on websites, only the extension can say");
  await second.call("safari_list_tabs");
  assert.deepEqual(commands, ["list_tabs"], "the next call goes through the extension");
  assert.equal((await first.ask("safari_setup")).step, "ready");
  assert.doesNotMatch(second.stderr(), /copy of Safari MCP/);
});

test("a second server says once that the first one is older, and safari_setup says it to the agent", { timeout: 60_000 }, async (t) => {
  const mac = fakeMac(t);
  let asked = 0;
  // A host from before the version was part of the answer.
  const older = createServer((request, response) => {
    if (request.url.startsWith("/proxy-check")) asked++;
    response.writeHead(200, { "Content-Type": "application/json" });
    response.end(JSON.stringify({ extensionConnected: false, profileMatch: true }));
  });
  older.listen(0, "127.0.0.1");
  await once(older, "listening");
  t.after(() => { older.closeAllConnections(); older.close(); });
  const { port } = /** @type {import("node:net").AddressInfo} */ (older.address());

  const server = await startServer(t, mac, { port });
  const note = new RegExp(`An older copy of Safari MCP holds the connection to Safari, and this one is ${version.replaceAll(".", "\\.")}\\.`);
  await server.logs(note);
  await until("a second look at the host", () => asked >= 2);
  const answer = await server.ask("safari_setup");
  assert.match(answer.detail, note);
  assert.equal(server.stderr().match(new RegExp(note, "g")).length, 1, "said once in the log");
});

test("both ways of connecting write the record", () => {
  // With a profile the last step is /extension-verified, and a spawned server with a profile would
  // look for its window in the Safari of whoever runs the tests.
  const index = readFileSync(new URL("../index.js", import.meta.url), "utf8");
  const route = (from, to) => index.slice(index.indexOf(from), index.indexOf(to));
  assert.match(route("// POST /connect", "// POST /heartbeat"), /_setup\.noteConnected\(build\);/);
  assert.match(route("// POST /extension-verified", "// POST /verify-profile"), /_setup\.noteConnected\(connectingWorker\.build\);/);
});
