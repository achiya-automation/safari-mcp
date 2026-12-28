// The person's buttons in a terminal (control-client.js), against the real signed routes, against what else can listen
// on such a port, and against none at all.
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createChallengeStore, issueChallenge } from "../src/bridge-challenge.js";
import { controlCommand, statusLine } from "../src/control-client.js";
import { clock, controlKey, createControlRoutes } from "../src/control.js";
import { freePort } from "./control-harness.mjs";

const TOKEN = "ab".repeat(32);
const NOW = 1_766_400_000_000;
const RESTING = {
  v: 1, rev: 1, state: "resting", agent: null, paused: null, trouble: null, asks: [], jobs: [], left: { tabs: 0, hosts: [] },
  held: 0, done: [], tabs: { open: 0, idle: 0 }, sessions: 0,
};
const status = (changes) => ({ ...RESTING, ...changes });
const job = (agent, host, at = NOW) => ({ id: "j1", agent, host, task: null, doing: "reading", since: NOW, at });

/** A home folder and what the terminal shows. Safari is never touched: `front` counts how often it was asked for. */
function terminal(t, { ports = undefined, port = 0, token = TOKEN, inTerminal = true } = {}) {
  const home = mkdtempSync(join(tmpdir(), "safari-mcp-cli-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  if (token) writeFileSync(join(home, ".safari-mcp-bridge-token"), `${token}\n`, { mode: 0o600 });
  const it = {
    home, front: 0, file: join(home, ".safari-mcp", "control.json"),
    holds: () => JSON.parse(readFileSync(it.file, "utf8")).holds,
    /** Resolves to [exit code, what was printed, what was complained]. */
    async run(line) {
      const [print, complain] = [[], []];
      const code = await controlCommand(line.split(" "), {
        ports: ports || [port], home, inTerminal, bringSafari: async () => { it.front += 1; },
        print: (text) => print.push(text), complain: (text) => complain.push(text),
      });
      return [code, print.join("\n"), complain.join("\n")];
    },
  };
  return it;
}

/** Listens with `routes`, or with whatever `answer` makes of a request. `asked` is every request that came. */
async function listen(t, { token = TOKEN, state = RESTING, act = () => true, routes = true, answer = undefined } = {}) {
  const port = await freePort();
  const it = { port, asked: [], state };
  const real = createControlRoutes({
    key: controlKey(token), port: () => port, status: () => it.state, watch: () => () => {}, act: (action, argument) => act(action, argument, it),
  });
  const server = createServer((req, res) => {
    it.asked.push(`${req.method} ${req.url.split("?")[0]}`);
    if (routes && real(req, res)) return;
    if (answer?.(req, res, port)) return;
    res.writeHead(404).end();
  });
  await new Promise((resolve) => { server.listen(port, "127.0.0.1", () => resolve()); });
  t.after(() => { server.closeAllConnections(); server.close(); });
  return it;
}

test("what the agents are doing, in one plain line", () => {
  const until = NOW + 30 * 60_000;
  const lines = [
    [{}, "No agent is working in Safari."],
    [{ state: "working", agent: "Claude", jobs: [job("Claude", "github.com"), job("Claude", "google.com"), job("Claude", "old.example", NOW - 61_000)] },
      "Claude is working in github.com and google.com."],
    [{ state: "working", jobs: [job("Claude", "github.com"), job("Cursor", "github.com"), job(null, null)] }, "Claude, Cursor and an agent are working in github.com."],
    [{ state: "working", jobs: [job(null, "github.com"), job("Claude", "github.com")] }, "An agent and Claude are working in github.com."],
    [{ state: "working", agent: "Claude", jobs: [1, 2, 3, 4, 5].map((n) => job("Claude", `${n}.example`)) }, "Claude is working in 1.example, 2.example, 3.example and 2 more sites."],
    [{ state: "working", agent: "Claude" }, "Claude is working in Safari."],
    [{ state: "waiting", agent: "Claude", asks: [{ id: "a1", what: "Sign in to LinkedIn", host: "linkedin.com", since: NOW }] },
      "Claude needs you on linkedin.com: Sign in to LinkedIn."],
    [{ state: "waiting", asks: [{ id: "a1", what: "Is this the right order?", host: null, since: NOW }, { id: "a2", what: "Pay", host: null, since: NOW }] },
      "An agent needs you: Is this the right order? One more thing is waiting for you."],
    [{ state: "trouble", agent: "Claude", trouble: { code: "safari_closed", since: NOW } }, "Claude can't reach Safari, because it is closed."],
    [{ state: "trouble", trouble: { code: "not_paired", since: NOW } }, "An agent can't reach Safari. To see what is missing: npx safari-mcp setup"],
    [{ state: "paused", paused: { by: "user", until, since: NOW } }, `The agents are paused until ${clock(until)}. To let them go on: npx safari-mcp resume`],
    [{ state: "paused", held: 1, paused: { by: "user", until: null, since: NOW } }, "The agents are paused, and one of them waits to go on. To let them go on: npx safari-mcp resume"],
    [{ state: "paused", held: 2, paused: { by: "focus", until: null, since: NOW } }, "A Focus of this Mac has stopped the agents, and 2 of them wait to go on."],
    [{ state: "left", left: { tabs: 3, hosts: ["example.com"] } }, "No agent is working in Safari. 3 pages were left open. To close them: npx safari-mcp close-tabs"],
    [{ state: "left", left: { tabs: 1, hosts: [] } }, "No agent is working in Safari. One page was left open. To close it: npx safari-mcp close-tabs"],
  ];
  for (const [changes, line] of lines) assert.equal(statusLine(status(changes), NOW), line);
});

test("with none running, a pause is written down for the next one that starts", async (t) => {
  const mac = terminal(t, { port: await freePort() });
  assert.deepEqual(await mac.run("status"), [0, "No agent is connected to Safari.", ""]);
  const before = Date.now();
  const [code, line] = await mac.run("pause 30");
  const { until } = mac.holds().user;
  assert.ok(until >= before + 30 * 60_000 && until <= Date.now() + 30 * 60_000);
  assert.deepEqual([code, line], [0, `The agents are paused until ${clock(until)}. To let them go on: npx safari-mcp resume`]);
  assert.deepEqual(await mac.run("status"), [0, line, ""]);
  assert.deepEqual((await mac.run("pause")).slice(0, 2), [0, "The agents are paused. To let them go on: npx safari-mcp resume"]);
  assert.equal(mac.holds().user.until, null);
  assert.deepEqual(await mac.run("resume"), [0, "The agents can use Safari again.", ""]);
  assert.deepEqual(mac.holds(), {});
  assert.deepEqual((await mac.run("close-tabs"))[0], 0, "nothing to close is no failure");
  assert.deepEqual(await mac.run("show-tabs"), [1, "", "The agents have no page open."]);
  assert.equal(mac.front, 0);
});

test("a pause that cannot be saved is not called a pause", async (t) => {
  const mac = terminal(t, { port: await freePort() });
  writeFileSync(join(mac.home, ".safari-mcp"), "a file where the folder should be");
  const [code, print, complaint] = await mac.run("pause");
  assert.deepEqual([code, print], [1, ""]);
  assert.match(complaint, /^The pause could not be saved, so the agents are not paused/);
});

test("an agent's shell cannot end the pause, and it can start one", async (t) => {
  const mac = terminal(t, { port: await freePort(), inTerminal: false });
  assert.equal((await mac.run("pause 60"))[0], 0);
  const [code, , complaint] = await mac.run("resume");
  assert.equal(code, 1);
  assert.match(complaint, /^Only the person at this Mac lets the agents go on/);
  assert.ok(mac.holds().user, "the pause stands");
});

test("the one that runs is asked over the signed channel, and its answer decides", async (t) => {
  const did = [];
  const paused = { by: "user", until: null, since: NOW };
  const server = await listen(t, {
    act: (action, argument, it) => {
      did.push([action, argument]);
      if (action === "pause") it.state = status({ state: "paused", paused });
      if (action === "resume") it.state = RESTING;
      if (action === "close-tabs") it.state = status({ tabs: { open: argument === "all" ? 0 : 1, idle: 0 } });
      return true;
    },
  });
  const mac = terminal(t, server);
  assert.deepEqual(await mac.run("pause 120"), [0, "The agents are paused. To let them go on: npx safari-mcp resume", ""]);
  assert.deepEqual(await mac.run("status"), [0, "The agents are paused. To let them go on: npx safari-mcp resume", ""]);
  assert.equal(existsSync(mac.file), false, "the one that runs writes the record, and nobody else");
  assert.deepEqual(await mac.run("resume"), [0, "The agents can use Safari again.", ""]);
  server.state = status({ state: "left", left: { tabs: 2, hosts: [] }, tabs: { open: 3, idle: 2 } });
  assert.deepEqual(await mac.run("close-tabs"), [0, "Closed 2 pages.", ""]);
  assert.deepEqual(await mac.run("close-tabs --all"), [0, "Closed one page.", ""]);
  assert.deepEqual(await mac.run("show-tabs"), [0, "The page is in front of you in Safari.", ""]);
  assert.equal(mac.front, 1);
  assert.deepEqual(did, [["pause", "120"], ["resume", ""], ["close-tabs", "idle"], ["close-tabs", "all"], ["show-tabs", ""]]);
});

test("what could not be done is said, with an exit code a script can read", async (t) => {
  const server = await listen(t, { act: () => false, state: status({ state: "left", left: { tabs: 2, hosts: [] }, tabs: { open: 2, idle: 2 } }) });
  const mac = terminal(t, server);
  assert.deepEqual(await mac.run("close-tabs"), [1, "", "Closed 0 of 2 pages. The rest did not answer. Try again in a moment, with Safari open."]);
  assert.deepEqual(await mac.run("show-tabs"), [1, "", "The page could not be brought to the front. Is Safari open, and is the Safari MCP app up to date?"]);
  assert.equal(mac.front, 0, "Safari stays where it is when it has nothing to show");
  // The switch of an older extension stays off, whatever is resumed here.
  server.state = status({ state: "paused", paused: { by: "user", until: null, since: NOW } });
  assert.deepEqual(await mac.run("resume"), [1, "", "Still paused: the switch of Safari MCP in Safari's toolbar is off. Turn it on there."]);
});

test("one from before the pause existed is named, and never called paused", async (t) => {
  const store = createChallengeStore();
  const old = await listen(t, {
    routes: false,
    answer(req, res, port) {
      const [path, query] = req.url.split("?");
      if (path !== "/challenge") return false;
      res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(issueChallenge(store, TOKEN, new URLSearchParams(query).get("c"), port)));
      return true;
    },
  });
  const mac = terminal(t, old);
  for (const line of ["pause", "status", "close-tabs", "show-tabs"]) {
    const [code, print, complaint] = await mac.run(line);
    assert.deepEqual([code, print], [1, ""], line);
    assert.match(complaint, /^A Safari MCP from before the last update is still running, and it .+ Quit the app that uses it, such as Claude, and open it again\.$/, line);
  }
  assert.ok(mac.holds().user, "the pause is written down all the same, for every other one");
});

test("what cannot prove the key is sent nothing that is signed", async (t) => {
  for (const other of [
    await listen(t, { token: "cd".repeat(32) }), // another Safari MCP, with a key of its own
    await listen(t, { routes: false, answer: (_req, res) => { res.end(JSON.stringify({ nonce: "00".repeat(24), proof: "00".repeat(32) })); return true; } }),
    await listen(t, { routes: false, answer: (_req, res) => { res.end("<html>"); return true; } }),
  ]) {
    const mac = terminal(t, other);
    assert.equal((await mac.run("pause 30"))[0], 0);
    assert.ok(mac.holds().user, "as if nobody ran");
    assert.deepEqual([...new Set(other.asked)], ["GET /control/v1/challenge", "GET /challenge"]);
  }
  // Without a key on this Mac there is nothing to prove, and an empty key proves nothing.
  const silent = await listen(t, { routes: false });
  assert.equal((await terminal(t, { port: silent.port, token: "" }).run("status"))[1], "No agent is connected to Safari.");
  assert.deepEqual(silent.asked, []);
});

test("a wrong word does nothing but say what there is", async (t) => {
  const server = await listen(t);
  const mac = terminal(t, server);
  for (const line of ["pause 45", "pause 30 60", "resume now", "close-tabs all", "status --json", "stop", ""]) {
    assert.deepEqual(await mac.run(line), [2, "", "Use one of: safari-mcp status | pause [30|60|120] | resume | close-tabs [--all] | show-tabs"], line);
  }
  assert.deepEqual([server.asked, existsSync(mac.file)], [[], false]);
});

test("with several that run, each is asked, and the most urgent is told first", async (t) => {
  const closing = (action, _argument, it) => { if (action === "close-tabs") it.state = RESTING; return action !== "show-tabs" || it === asking; };
  const resting = await listen(t, { act: closing });
  const working = await listen(t, { act: closing, state: status({ state: "working", agent: "Claude", jobs: [job("Claude", "github.com", Date.now())], tabs: { open: 2, idle: 0 } }) });
  const asking = await listen(t, { act: closing, state: status({ state: "waiting", agent: "Cursor", asks: [{ id: "a1", what: "Sign in", host: "bank.example", since: NOW }], tabs: { open: 1, idle: 0 } }) });
  const mac = terminal(t, { ports: [resting.port, working.port, await freePort(), asking.port] });
  assert.deepEqual(await mac.run("status"), [0, "Cursor needs you on bank.example: Sign in.\nClaude is working in github.com.", ""]);
  const before = working.state;
  working.state = status({ state: "paused", paused: { by: "user", until: null, since: NOW } });
  assert.match((await mac.run("status"))[1], /^The agents are paused\. .+\nCursor needs you/, "that they are stopped comes before everything else");
  working.state = before;
  assert.deepEqual(await mac.run("show-tabs"), [0, "The page is in front of you in Safari.", ""]);
  assert.deepEqual(await mac.run("close-tabs --all"), [0, "Closed 3 pages.", ""]);
  assert.deepEqual(await mac.run("status"), [0, "No agent is working in Safari.", ""], "said once, not once for each");
});

test("SAFARI_MCP_BRIDGE_PORT names the one to ask", async (t) => {
  const server = await listen(t, { state: status({ state: "working", agent: "Claude" }) });
  const { home } = terminal(t);
  const lines = [];
  assert.equal(await controlCommand(["status"], { env: { SAFARI_MCP_BRIDGE_PORT: String(server.port) }, home, print: (line) => lines.push(line) }), 0);
  assert.deepEqual(lines, ["Claude is working in Safari."]);
});
