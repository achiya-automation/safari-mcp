// Safari MCP starts the app when there is something to tell. Here the real app starts that way, from its first
// line on, and nothing of it may show: no window, no icon in the Dock, and the person keeps the focus.
// It also starts as it does for a person who opens it, and even then nothing comes to the screen of whoever runs
// these tests: the app only tells what would.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { readdirSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { after, describe, test } from "node:test";
import { EMPTY, startControlServer } from "./app/control-server.mjs";
import { APP, compileTool, hasScreen, noSwift } from "./app/swift.mjs";

const BRIDGE = randomBytes(32).toString("hex");
const CODE = { id: "a1", kind: "ask", agent: "Claude", what: "The code from your phone", host: "clinic.example", since: 1766408400000 };
let tool;
const cleanup = [];
after(async () => {
  for (const stop of cleanup.reverse()) await stop();
  if (!tool) return;
  // macOS keeps the settings of every app in the person's own folder, those of a test too. It writes them a
  // moment later, so first it has to forget them.
  spawnSync("/usr/bin/defaults", ["delete", "quiet-start"]);
  rmSync(join(homedir(), "Library/Preferences/quiet-start.plist"), { force: true });
});

/** The whole app, except for the two files the test brings itself: its notification center and its server. */
function compiled() {
  const files = (folder) => readdirSync(join(APP, folder)).filter((name) => name.endsWith(".swift")).map((name) => `${folder}/${name}`);
  tool ??= compileTool("quiet-start", [...files("Shared"), ...files("App")].filter((file) => !["App/NotificationBoard.swift", "App/AppConnection.swift"].includes(file)));
  return tool;
}

async function start(notices, ...words) {
  const mcp = await startControlServer(BRIDGE, { status: { ...EMPTY, notices } });
  const child = spawn(compiled(), [String(mcp.port), BRIDGE, ...words], { stdio: ["ignore", "pipe", "pipe"] });
  const complaints = [];
  child.stderr.on("data", (part) => complaints.push(String(part)));
  cleanup.push(() => mcp.stop(), () => child.kill());
  const events = [], started = Date.now();
  createInterface({ input: child.stdout }).on("line", (line) => events.push({ ...JSON.parse(line), ms: Date.now() - started }));
  return {
    mcp, events, complaints: () => complaints.join(""), words: () => events.map(({ ms: _ms, ...event }) => Object.entries(event)[0].filter((word) => word !== true).join(" ")),
    left: new Promise((done) => { child.on("exit", (code) => done({ code, ms: Date.now() - started })); }),
  };
}
const moment = (ms) => new Promise((done) => setTimeout(done, ms));

describe("the real app starts", { skip: noSwift || (hasScreen() ? false : "needs somebody logged in at the screen"), concurrency: true }, () => {
  test("because there could be something to tell: without it, it is gone after a few seconds, and nobody saw it", async () => {
    const app = await start([]);
    const { code, ms } = await app.left;
    assert.equal(code, 0);
    assert.ok(ms > 3500 && ms < 9000, `it left after ${ms} ms`);
    assert.deepEqual(app.words(), ["started", "left"]);
  });

  test("a question is told and taken back without a window", async () => {
    const app = await start([CODE]);
    await moment(6000);
    assert.deepEqual(app.words(), ["started", "posted a1"], "it stays while the question is open");
    app.mcp.change({ notices: [] });
    assert.equal((await app.left).code, 0);
    assert.deepEqual(app.words().slice(2), ["tookBack 1", "left"]);
  });

  test("the button of a notification lets the agent go on, without a window", async () => {
    const app = await start([], "press");
    await app.left;
    assert.deepEqual(app.mcp.calls, ["ask/a1/done"]);
    assert.deepEqual(app.words(), ["started", "left"]);
  });

  test("a person who opens it gets its icon and its window, which comes with something in it", async () => {
    const app = await start([], "open");
    assert.equal((await app.left).code, 0, app.complaints());
    assert.deepEqual(app.events.map((event) => Object.keys(event)[0]), ["icon", "started", "window", "active"]);
    const { says, after } = app.events[2].window;
    // Should Safari not answer, the window comes empty after three seconds, and not never.
    assert.ok(says !== "unknown" || after >= 3, `it came empty after ${after} s`);
  });

  test("the window stands in the middle of the screen from its first moment on", async (t) => {
    const app = await start([], "window");
    assert.equal((await app.left).code, 0);
    const { width, fromTheMiddle } = app.events.find((event) => event.window).window;
    if (width === undefined) return t.skip("this Mac has no screen at the moment");
    assert.ok(width >= 460, `it was ${width} points wide`);
    assert.ok(Math.abs(fromTheMiddle) <= 1, `it stood ${fromTheMiddle} points beside the middle`);
  });

  test("and stays on the screen when it grows, with the largest text too", async (t) => {
    // The open question keeps the app here for as long as the window needs.
    const app = await start([CODE], "window", "-textScale", "6");
    assert.equal((await app.left).code, 0);
    const grown = app.events.find((event) => event.grown)?.grown;
    if (!grown) return t.skip("this Mac has no screen at the moment");
    const { by, below, above } = grown;
    assert.ok(by > 0, "it did not grow");
    assert.ok(below <= 0, `it ended ${below} points below the screen`);
    assert.ok(above <= 0, `it began ${above} points above the screen`);
  });

  test("what the open window does all the time ends in no crash", async () => {
    // Safari answers on threads of its own, and Swift stops an app that takes such an answer for its own thread.
    const app = await start([], "look");
    const { code } = await app.left;
    assert.equal(app.complaints(), "");
    assert.equal(code, 0);
  });
});
