#!/usr/bin/env node
/**
 * safari-mcp.mcpb, the file a person opens to connect the Claude app to Safari.
 *
 * It is built once, unpacked into a folder far from this repository and started from there the way
 * Claude starts it, so a module, a package or a setting that is missing inside shows here and not on
 * the Mac of somebody who has no terminal to see the error in. Nothing is installed.
 *
 * Run:  node --test test/mcpb.test.mjs
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { build } from "../scripts/build-mcpb.mjs";
import { fakeExtension, fakeMac, freePort, startServer, until } from "./server-lab.mjs";

const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
const RECEIPT = "receipt-of-the-tab-0123456789";
let folder, unpacked, manifest;

before(() => {
  folder = mkdtempSync(join(tmpdir(), "safari-mcpb-test-"));
  unpacked = join(folder, "unpacked");
  execFileSync("unzip", ["-q", build(folder), "-d", unpacked]);
  manifest = JSON.parse(readFileSync(join(unpacked, "manifest.json"), "utf8"));
});
after(() => rmSync(folder, { recursive: true, force: true }));

/** What the manifest says to start, with the folder Claude unpacked it into. */
const started = (...before) => ({
  command: process.execPath, // Claude brings its own Node for "node"
  args: [...before, ...manifest.server.mcp_config.args.map((arg) => arg.replaceAll("${__dirname}", unpacked))],
  env: manifest.server.mcp_config.env,
  cwd: "/",
});

/** An extension that opens one tab and remembers what else it was asked. */
function extensionOf(t, port, mac) {
  const types = [];
  const extension = fakeExtension({
    port, key: mac.secret(".safari-mcp-bridge-token"),
    run: ({ type, payload }) => {
      types.push(type);
      return { result: type === "new_tab" ? { tabIndex: 2, url: payload.url, receipt: RECEIPT } : `${type} done` };
    },
  });
  t.after(() => extension.stop());
  return Object.assign(extension, { types });
}

test("it says what it is, and holds the server and nothing it has no use for", () => {
  assert.equal(manifest.version, pkg.version);
  assert.equal(manifest.server.mcp_config.command, "node");
  assert.equal(existsSync(join(unpacked, manifest.server.entry_point)), true);
  assert.deepEqual(manifest.compatibility.platforms, ["darwin"]);
  assert.equal(manifest.user_config, undefined, "Install would show a form");

  // The size is in the first bytes of a PNG. Claude asks for 512 by 512.
  const icon = readFileSync(join(unpacked, manifest.icon));
  assert.deepEqual([icon.toString("latin1", 1, 4), icon.readUInt32BE(16), icon.readUInt32BE(20)], ["PNG", 512, 512]);

  const inside = readdirSync(unpacked);
  assert.ok(inside.includes("LICENSE"));
  assert.deepEqual(inside.filter((name) => /^(safari-helper.*|scripts|skills|test|(cli|client|control-client)\.js|README\.md)$/.test(name)), []);
  assert.deepEqual(readdirSync(join(unpacked, "extension")), ["hand.js"]);
  const packages = readdirSync(join(unpacked, "node_modules"));
  assert.ok(packages.includes("zod"));
  assert.deepEqual(packages.filter((name) => Object.hasOwn(pkg.devDependencies, name)), []);
});

test("npm does not carry it, and git does not see it", () => {
  assert.deepEqual(pkg.files.filter((name) => /mcpb|^build|^scripts\/?$/.test(name)), []);
  assert.match(readFileSync(new URL("../.gitignore", import.meta.url), "utf8"), /^build\/$/m);
});

test("started from its own folder it answers, says the next step, and reaches the extension", { timeout: 60_000 }, async (t) => {
  const mac = fakeMac(t);
  const port = await freePort();
  const server = await startServer(t, mac, { port, ...started() });
  assert.equal(server.client.getServerVersion().version, pkg.version);

  const tools = (await server.client.listTools()).tools.map(({ name }) => name);
  assert.ok(tools.length < 40, `${tools.length} tools: Claude reads every one of them in every conversation`);
  assert.deepEqual(manifest.tools.map(({ name }) => name).filter((name) => !tools.includes(name)), []);

  assert.equal((await server.ask("safari_setup")).step, "get_app");
  const extension = extensionOf(t, port, mac);
  assert.equal(await extension.connect(), 200);
  assert.equal((await server.ask("safari_new_tab", { url: "https://example.com/" })).receipt, RECEIPT);
  await server.stop();
  assert.deepEqual(mac.started().filter((line) => /^(osascript|screencapture|sqlite3)\b/.test(line)), []);
});

test("Claude's own listeners neither end it at a failed promise nor before its tab is closed", { timeout: 60_000 }, async (t) => {
  // The part of Claude's program that matters: it listens before the server starts, and it exits.
  const program = join(folder, "claude.mjs");
  writeFileSync(program, `
    import { pathToFileURL } from "node:url";
    process.on("unhandledRejection", () => process.exit(1));
    for (const signal of ["SIGTERM", "SIGINT"]) process.on(signal, () => process.exit(0));
    await import(pathToFileURL(process.argv[2]));
    Promise.reject(new Error("a promise that nobody reads"));
  `);
  const mac = fakeMac(t);
  const port = await freePort();
  const server = await startServer(t, mac, { port, ...started(program) });
  await server.logs(/a promise that nobody reads/);

  const extension = extensionOf(t, port, mac);
  assert.equal(await extension.connect(), 200);
  await server.ask("safari_new_tab", { url: "https://example.com/" });
  process.kill(server.client.transport.pid, "SIGTERM");
  await until("the tab was closed", () => extension.types.includes("close_tab"));
});
