#!/usr/bin/env node
/**
 * A second connect() a few seconds after a successful one dropped whatever command the
 * worker had just been handed. Seen live 15.9.26 with diagnostic logging on the host:
 *
 *   10:25:39 verified worker a65e8e
 *   10:25:43 verified worker a65e8e (pending 1)
 *   10:26:12 list_tabs timed out: delivered 30s ago to worker a65e8e; last poll 4s ago,
 *            last heartbeat never
 *
 * The host sends its keepalive list_tabs 3s after a verification, and the command
 * reached the worker just before the duplicate connect: that connect invalidated the
 * poll loop holding it, the loop returned without running it, and the host waited out
 * 30s. The same window took any first command after an idle wake, which is how
 * safari_reload_extension kept timing out. The duplicate came from a reconnect timer
 * that a success never cancelled — the minute alarm schedules one when it finds the
 * worker not yet connected, even while the startup connect is still in flight.
 *
 * Run:  node --test test/reconnect-drops-command.test.mjs
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import "./ask-once.mjs";

const background = readFileSync(new URL("../extension/background.js", import.meta.url), "utf8");

function sourceBetween(startNeedle, endNeedle) {
  const start = background.indexOf(startNeedle);
  const end = background.indexOf(endNeedle, start + startNeedle.length);
  assert.ok(start >= 0 && end > start, `could not extract ${startNeedle}`);
  return background.slice(start, end);
}

const flush = async () => {
  for (let turn = 0; turn < 50; turn += 1) await new Promise((resolve) => setImmediate(resolve));
};

function fakeTimers() {
  const timers = new Map();
  let nextId = 0;
  return {
    setTimeout: (fire) => { nextId += 1; timers.set(nextId, fire); return nextId; },
    clearTimeout: (id) => { timers.delete(id); },
    elapse: () => { for (const [id, fire] of [...timers]) { timers.delete(id); fire(); } },
  };
}

test("a reconnect scheduled before a successful connect never runs after it", async () => {
  const timers = fakeTimers();
  let handshakes = 0;
  const polls = [];
  const harness = Function(
    "_bridgeFetch", "browser", "_storedReloadHandoffToken", "_verifyProfileMatch",
    "_discoverProfileWindow", "updateBadge", "_startHeartbeat", "_stopHeartbeat",
    "pollForCommands", "AbortSignal", "setTimeout", "clearTimeout",
    `const BRIDGE_PORTS = [9224];
     const _EXTENSION_BUILD = "test-build";
     let HTTP_URL = "http://127.0.0.1:9224";
     let _enabled = true;
     let _bridgeWorkerSuperseded = false;
     let _bridgeWorkerRetiring = false;
     let pollAbort = null;
     let _pollLoopGeneration = 0;
     let isConnected = false;
     let _targetProfile = null;
     let _reconnectDelay = 3000;
     let _reconnectTimer = null;
     const _RECONNECT_MAX = 60000;
     const _BRIDGE_RELOAD_HANDOFF_KEY = "reload";
     let _commandExecutionTail = Promise.resolve();
     let _bridgeAuthProblem = "";
     const _bridgeAuthToken = async () => "0".repeat(64);
     const _showPairingNeeded = (problem) => { _bridgeAuthProblem = problem; };
     const _running = new Set();
     const _oneRuns = false;
     const _WEDGED_COMMAND_MS = 330000;
     let _bridgeAuthTokenPromise = null;
     const _lanesFrom = () => 1;
     const _bellPossible = () => false;
     const _settle = () => {};
     const _mayRest = async () => {};
     const _waitForThePlace = async () => {};
     let _role = "";
     ${sourceBetween("let _connecting = false", "async function pollForCommands(")}
     return { connect, scheduleReconnect, state: () => ({ isConnected, generation: _pollLoopGeneration }) };`
  )(
    async (url) => {
      if (String(url).includes("/connect")) handshakes += 1;
      return { ok: true, status: 200, json: async () => ({ profile: null }) };
    },
    {
      storage: { local: { get: async () => ({}), remove: async () => {}, set: async () => {} } },
      alarms: { create: () => {} },
    },
    async () => "",
    async () => true,
    async () => {},
    () => {},
    () => {},
    () => {},
    (generation) => polls.push(generation),
    AbortSignal,
    timers.setTimeout,
    timers.clearTimeout
  );

  // The worker wakes: the alarm finds it not connected and schedules a retry, while the
  // startup connect is already on its way to a successful verification.
  harness.scheduleReconnect(3000);
  await harness.connect();
  assert.equal(harness.state().isConnected, true);

  timers.elapse(); // three seconds later
  await flush();
  assert.equal(handshakes, 1, "a connected worker must not hand-shake again");
  assert.deepEqual(polls, [1], "the healthy poll loop must stay the only generation");
});

// Seen live 24.10.26: the bridge a worker remembered was now another profile's daemon, whose
// lease that profile's worker held. Every attempt stopped at its 423 and retried it, and the
// worker never reached its own daemon on the next port.
function connectHarness(answers, { token = "0".repeat(64) } = {}) {
  const delays = [];
  const stored = [];
  let requests = 0;
  const harness = Function(
    "_bridgeFetch", "browser", "_storedReloadHandoffToken", "_verifyProfileMatch",
    "_discoverProfileWindow", "updateBadge", "_startHeartbeat", "_stopHeartbeat",
    "pollForCommands", "AbortSignal", "setTimeout", "clearTimeout", "_bridgeAuthToken",
    `const BRIDGE_PORTS = [9224, 9228];
     const _EXTENSION_BUILD = "test-build";
     let HTTP_URL = "http://127.0.0.1:9224";
     let _enabled = true;
     let _bridgeWorkerSuperseded = false;
     let _bridgeWorkerRetiring = false;
     let pollAbort = null;
     let _pollLoopGeneration = 0;
     let isConnected = false;
     let _targetProfile = null;
     let _reconnectDelay = 3000;
     let _reconnectTimer = null;
     const _RECONNECT_MAX = 60000;
     const _BRIDGE_RELOAD_HANDOFF_KEY = "reload";
     let _commandExecutionTail = Promise.resolve();
     let _bridgeAuthProblem = "";
     const _showPairingNeeded = (problem) => { _bridgeAuthProblem = problem; };
     const _running = new Set();
     const _oneRuns = false;
     const _WEDGED_COMMAND_MS = 330000;
     let _bridgeAuthTokenPromise = null;
     const _lanesFrom = () => 1;
     const _bellPossible = () => false;
     const _settle = () => {};
     const _mayRest = async () => {};
     const _waitForThePlace = async () => {};
     let _role = "";
     ${sourceBetween("let _connecting = false", "async function pollForCommands(")}
     return { connect, state: () => ({ isConnected, auth: _bridgeAuthProblem }) };`
  )(
    async (url) => {
      requests += 1;
      const port = Number(String(url).match(/:(\d+)\//)[1]);
      const status = String(url).includes("/connect") ? answers[port] : 200;
      return { ok: status === 200, status, json: async () => ({ profile: "אוטומציות" }) };
    },
    {
      storage: {
        local: {
          get: async () => ({ mcpBridgeUrl: "http://127.0.0.1:9224" }),
          remove: async () => {},
          set: async (value) => { stored.push(value.mcpBridgeUrl); },
        },
      },
      alarms: { create: () => {} },
    },
    async () => "",
    async () => true,
    async () => {},
    () => {},
    () => {},
    () => {},
    () => {},
    AbortSignal,
    (fire, delay) => { delays.push(delay); return delays.length; },
    () => {},
    async () => {
      if (!token) throw new Error("no bridge token");
      return token;
    }
  );
  return { harness, delays, stored, requests: () => requests };
}

test("a worker with no token asks to be paired and sends no bridge request", async () => {
  const { harness, delays, requests } = connectHarness({ 9224: 200, 9228: 200 }, { token: "" });
  await harness.connect();
  assert.equal(requests(), 0, "a request without a token only earns a 401");
  assert.equal(harness.state().auth, "unpaired");
  assert.equal(harness.state().isConnected, false);
  assert.equal(delays.length, 1, "a built-in token whose read failed once gets another try");
});

test("a token every bridge refuses asks for pairing again, unless one bridge took it", async () => {
  const refused = connectHarness({ 9224: 401, 9228: 401 });
  await refused.harness.connect();
  assert.equal(refused.harness.state().auth, "rejected");

  // The bridge checks the token before the lease, so a 423 means that daemon accepted it.
  const leased = connectHarness({ 9224: 401, 9228: 423 });
  await leased.harness.connect();
  assert.equal(leased.harness.state().auth, "", "a worker whose token works must not be sent to pair");
});

test("a 423 from a remembered bridge does not stop the scan for this profile's daemon", async () => {
  const { harness, delays, stored } = connectHarness({ 9224: 423, 9228: 200 });
  await harness.connect();
  assert.equal(harness.state().isConnected, true, "the worker must reach its own daemon on the next port");
  assert.deepEqual(stored, ["http://127.0.0.1:9228"], "the bridge that took the worker replaces the remembered one");
  assert.deepEqual(delays, [], "a connected worker schedules no retry");
});

test("a lease held on every bridge still retries soon instead of backing off", async () => {
  const { harness, delays } = connectHarness({ 9224: 423, 9228: 423 });
  await harness.connect();
  assert.equal(harness.state().isConnected, false);
  assert.deepEqual(delays, [3000], "a possible successor retries on the short lease interval");
});

test("the minute alarm leaves a connect that is already in flight alone", async () => {
  const alarmSource = sourceBetween("browser.alarms.onAlarm.addListener(", "// ========== STARTUP");
  const lockSource = sourceBetween("function _isConnecting()", "// The last resort:");
  const run = async (connecting, stoodStillMs = 0) => {
    let listener = null;
    let scheduled = 0;
    Function(
      "browser", "scheduleReconnect", "_startHeartbeat",
      `let isConnected = false;
       let _enabled = true;
       let _bridgeWorkerSuperseded = false;
       let _bridgeWorkerRetiring = false;
       let _reconnectTimer = null;
       let _reconnectDueAt = 0;
       let _heartbeatTimer = 1;
       let _role = "automation";
       const _started = async () => {};
       const _pollLost = () => false;
       const _stuckAfter = 12000;
       const _attemptMovedAt = Date.now() - ${stoodStillMs};
       let _connecting = ${connecting};
       ${lockSource}
       ${alarmSource}`
    )(
      { alarms: { create: () => {}, onAlarm: { addListener: (fn) => { listener = fn; } } } },
      () => { scheduled += 1; },
      () => {}
    );
    await listener({ name: "keepalive" });
    return scheduled;
  };
  assert.equal(await run(true), 0, "a retry queued behind an in-flight connect becomes a duplicate connect");
  assert.equal(await run(false), 1, "a worker that is really disconnected still gets a retry");
  assert.equal(await run(true, 60000), 1, "an attempt that stands still is not in flight");
});

test("a command handed to a poll that a reconnect invalidated still runs", async () => {
  const timers = fakeTimers();
  const executed = [];
  let fetches = 0;
  let invalidate = null;
  const harness = Function(
    "_bridgeFetch", "setTimeout", "clearTimeout", "setInterval", "clearInterval",
    "updateBadge", "_stopHeartbeat", "scheduleReconnect", "executeAndReply", "console",
    "_disconnectContentKeepalivePort", "AbortSignal",
    `let HTTP_URL = "http://127.0.0.1:9224";
     let isConnected = true;
     let _enabled = true;
     let _bridgeWorkerSuperseded = false;
     let _bridgeWorkerRetiring = false;
     let pollAbort = null;
     let _pollLoopGeneration = 1;
     let _commandExecutionTail = Promise.resolve();
     ${sourceBetween("async function pollForCommands(", "async function executeAndReply(")}
     return { run: pollForCommands, invalidate: () => { _pollLoopGeneration += 1; } };`
  )(
    async () => {
      fetches += 1;
      // The host has already marked this command dispatched to the worker when the
      // duplicate connect bumps the generation.
      invalidate();
      return { status: 200, json: async () => ({ id: "keepalive-list", type: "list_tabs", payload: {} }) };
    },
    timers.setTimeout,
    timers.clearTimeout,
    () => 1,
    () => {},
    () => {},
    () => {},
    () => {},
    async (msg) => { executed.push(msg.id); },
    { log: () => {} },
    () => {},
    AbortSignal
  );
  invalidate = harness.invalidate;

  await harness.run(1);
  assert.deepEqual(executed, ["keepalive-list"], "nobody else will ever run a command the host handed to this worker");
  assert.equal(fetches, 1, "an invalidated loop stops polling once that command is done");
});
