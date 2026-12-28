// One switch in Control Center for all agents. Here its real words and calls meet a small server; how macOS
// draws it can only be seen in a finished app.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { createInterface } from "node:readline";
import { after, describe, test } from "node:test";
import { startControlServer } from "./app/control-server.mjs";
import { addWords, compileTool, noWords } from "./app/swift.mjs";

const BRIDGE = randomBytes(32).toString("hex");
const UNTIL = new Date(2026, 11, 22, 16, 4).getTime();
const cleanup = [];
after(async () => { for (const stop of cleanup.reverse()) await stop(); });
const control = async (options) => { const server = await startControlServer(BRIDGE, options); cleanup.push(() => server.stop()); return server; };

let tool;
/** Starts what macOS would start. It gets one line and answers with one. */
function start(port, { secret = BRIDGE, language = "en" } = {}) {
  tool ??= addWords(compileTool("agents-switch", [
    "Shared/TokenFile.swift", "Shared/ControlStatus.swift", "Shared/ControlClient.swift", "Shared/SharedStore.swift", "Shared/AgentsSwitch.swift",
    "Controls/SwitchWords.swift", "App/ControlFeed.swift", "App/SwitchInStep.swift",
  ]), "Controls/Localizable.xcstrings");
  const child = spawn(tool, [String(port), secret, "-AppleLanguages", `(${language})`, "-AppleLocale", language === "he" ? "he_IL" : "en_US"], { stdio: ["pipe", "pipe", "inherit"] });
  cleanup.push(() => child.kill());
  const heard = [], waiting = [];
  createInterface({ input: child.stdout }).on("line", (line) => { heard.push(JSON.parse(line)); waiting.shift()?.(); });
  const next = async (from) => { while (heard.length <= from) await new Promise((done) => waiting.push(done)); return heard[from]; };
  return { heard, next, ask: (line) => { const from = heard.length; child.stdin.write(`${line}\n`); return next(from); } };
}
const moment = (ms) => new Promise((done) => setTimeout(done, ms));
/** Times are written with a space that does not break, and stand between marks that keep their direction. */
const plain = (event) => JSON.parse(JSON.stringify(event).replace(/[\u00a0\u202f]/g, " ").replace(/[\u2066-\u2069]/g, ""));

const ON = { on: true, shows: "On", pressed: "Stopped" };

describe("the switch for all agents", { skip: noWords, concurrency: true }, () => {
  test("it is off when the agents were stopped, and only then", async () => {
    const mcp = await control(), it = start(mcp.port);
    assert.deepEqual(await it.ask("look"), ON);
    for (const state of ["working", "waiting", "trouble", "left", "resting"]) {
      mcp.change({ state, trouble: state === "trouble" ? { code: "asleep" } : null });
      assert.deepEqual(await it.ask("look"), ON, state);
    }
    mcp.change({ state: "paused", paused: { by: "user", until: null } });
    assert.deepEqual(await it.ask("look"), { on: false, shows: "Stopped", pressed: "On" });
    mcp.change({ state: "waiting", paused: { by: "focus", until: null } });
    assert.equal((await it.ask("look")).on, false, "a question is still open, and the agents are stopped all the same");
  });

  test("it says when the agents come back by themselves", async () => {
    const mcp = await control({ status: { rev: 1, state: "paused", paused: { by: "user", until: UNTIL } } });
    assert.deepEqual(plain(await start(mcp.port).ask("look")), { on: false, shows: "Back at 4:04 PM", pressed: "On" });
    assert.deepEqual(plain(await start(mcp.port, { language: "he" }).ask("look")), { on: false, shows: "חוזרים ב‑16:04", pressed: "פעילים" });
  });

  test("a press stops all of them until somebody lets them go on", async () => {
    const mcp = await control(), it = start(mcp.port);
    assert.deepEqual(await it.ask("off"), { done: true });
    assert.deepEqual(await it.ask("on"), { done: true });
    assert.deepEqual(mcp.calls, ["pause/0", "resume"]);
    // Safari MCP can tell it from the app, and from a person who looks at what the agents do.
    assert.deepEqual([...new Set(mcp.seen.filter(({ url }) => !url.includes("challenge")).map(({ headers }) => headers["x-safari-mcp-control-as"]))], ["switch"]);
  });

  test("with no agent there it stays on, and says why to somebody who has just pressed it", async () => {
    const mcp = await control();
    await mcp.stop();
    const all = [start(mcp.port), start(mcp.port, { secret: "none" })];
    for (const it of all) {
      assert.deepEqual(await it.ask("look"), ON);
      assert.deepEqual(await it.ask("off"), { failed: "No agent is connected to Safari right now." });
      assert.deepEqual(await it.ask("look"), { on: true, shows: "Not Connected", pressed: "Stopped" });
    }
    const hebrew = start(mcp.port, { language: "he" });
    assert.deepEqual(await hebrew.ask("off"), { failed: "אין עכשיו סוכן שמחובר לספארי." });
    assert.equal((await hebrew.ask("look")).shows, "לא מחוברים");
    // An agent may have come since, and nobody told the switch.
    await moment(5100);
    for (const it of all) assert.deepEqual(await it.ask("look"), ON);
  });

  test("a Safari MCP it cannot talk to is not called absent, and the way that works is named", async () => {
    const old = await control({ as: "older" }), current = await control();
    current.cannot.add("pause/0");
    for (const it of [start(old.port), start(current.port, { secret: "closed" }), start(current.port)]) {
      assert.deepEqual(await it.ask("off"), { failed: "That didn’t work. Use the Safari MCP button in Safari’s toolbar." });
      assert.deepEqual(await it.ask("look"), ON);
    }
  });

  test("the app has it drawn anew when it would look different, and not with every page", async () => {
    const mcp = await control(), it = start(mcp.port);
    assert.deepEqual(await it.ask("follow"), { redraw: true });
    // It has heard a change as soon as it listens again.
    const news = async (change) => {
      const from = it.heard.length;
      mcp.change(change);
      while (!mcp.watching.size) await moment(10);
      await moment(50);
      return it.heard.length - from;
    };
    assert.equal(await news({ state: "working", sessions: 1 }), 0);
    assert.equal(await news({ state: "working", jobs: [{ id: "j1", agent: "Claude", host: "clinic.example" }] }), 0);
    assert.equal(await news({ state: "paused", paused: { by: "user", until: null } }), 1);
    assert.equal(await news({ held: 1 }), 0);
    assert.equal(await news({ state: "resting", paused: null }), 1);
    assert.equal(await news({ state: "paused", paused: { by: "user", until: UNTIL } }), 1);
    // A Safari MCP that ends takes the stop with it.
    const from = it.heard.length;
    await mcp.stop();
    assert.deepEqual(await it.next(from), { redraw: true });
    assert.equal((await it.ask("look")).on, true);
  });
});
