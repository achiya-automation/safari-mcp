#!/usr/bin/env node
/**
 * Pairing hands a downloaded Safari extension the bridge token without building it in.
 * safari_setup and `safari-mcp pair` show a one-time code; the extension's popup trades it at POST /pair.
 * Covered here: the code itself, the daemon route, the worker's token and pairing code,
 * the popup, the build script, and one round trip through the real CLI, daemon and worker
 * code in a temporary HOME, on free ports (never the production bridge ports).
 *
 * Run:  node --test test/pairing.test.mjs
 */
import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, readFileSync, statSync, existsSync, writeFileSync, rmSync, chmodSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { Worker } from "node:worker_threads";
import {
  createPairingCode, currentPairingCode, consumePairingCode, normalizePairingCode, pairingLockedUntil, pairingReply,
  PAIRING_TTL_MS,
} from "../pairing.js";
import { fakeBrowser, fakeServer, popover } from "./face-harness.mjs";
import "./ask-once.mjs";

const tempFile = () => join(mkdtempSync(join(tmpdir(), "safari-mcp-pairing-")), "pairing");
const KEY = "a".repeat(64);
/** A code of the right shape that is not `code`. */
const wrongFor = (code) => (code.startsWith("0") ? "1111-1111" : "0000-0000");

test("a pairing code is eight digits, stored only as a private hash", () => {
  for (const key of ["", KEY]) {
    const file = tempFile();
    const code = createPairingCode({ file, key });
    assert.match(code, /^[0-9]{4}-[0-9]{4}$/);
    assert.equal(statSync(file).mode & 0o777, 0o600);
    const stored = readFileSync(file, "utf8");
    assert.ok(!stored.includes(code.replace("-", "")) && !stored.includes(code), "the file must not hold the code itself");
    assert.ok(!stored.includes(KEY), "nor the key it was made from");
    assert.match(JSON.parse(stored).sha256, /^[0-9a-f]{64}$/, "an older bridge judges the code by this hash");
  }
});

test("codes differ, and use every digit in the first place", () => {
  const codes = Array.from({ length: 300 }, () => createPairingCode({ file: tempFile(), key: KEY }));
  assert.equal(new Set(codes).size, codes.length);
  assert.equal(new Set(codes.map((code) => code[0])).size, 10, "a leading zero is a digit like any other");
});

test("the same code is shown to every session while it has time left", () => {
  const file = tempFile();
  const now = Date.now();
  const first = currentPairingCode({ file, now, key: KEY });
  assert.match(first.code, /^[0-9]{4}-[0-9]{4}$/);
  assert.equal(first.expiresAt, now + PAIRING_TTL_MS);
  // A second session must not make the code in the first one's window useless.
  assert.deepEqual(currentPairingCode({ file, now: now + 60_000, key: KEY }), first);
  assert.equal(consumePairingCode(first.code, { file, now: now + 61_000 }), "ok");

  const second = currentPairingCode({ file, now: now + 62_000, key: KEY });
  assert.notEqual(second.code, first.code, "a used code is never shown again");
  const late = currentPairingCode({ file, now: second.expiresAt - 30_000, key: KEY });
  assert.notEqual(late.code, second.code, "nobody can type a code that has half a minute left");
  assert.equal(late.expiresAt, second.expiresAt - 30_000 + PAIRING_TTL_MS);
});

test("a code from another key, or a damaged file, is replaced and not shown", () => {
  const file = tempFile();
  const first = currentPairingCode({ file, key: KEY });
  const other = currentPairingCode({ file, key: "b".repeat(64) });
  assert.notEqual(other.code, first.code);
  assert.equal(consumePairingCode(other.code, { file }), "ok");
  for (const content of ["", "{", "null", "[]", JSON.stringify({ expiresAt: Date.now() + 600_000, salt: "x" })]) {
    writeFileSync(file, content);
    const code = currentPairingCode({ file, key: KEY }).code;
    assert.equal(consumePairingCode(code, { file }), "ok", `after ${content || "an empty file"}`);
  }
});

test("a code works once, however it is typed", () => {
  const file = tempFile();
  const code = createPairingCode({ file });
  const typed = ` ${code.toLowerCase().replace("-", " ")} `;
  assert.equal(normalizePairingCode(typed), code.replace("-", ""));
  assert.equal(consumePairingCode(typed, { file }), "ok");
  assert.equal(existsSync(file), false);
  assert.equal(consumePairingCode(code, { file }), "missing");
});

test("a bridge that cannot remove the code file hands out no token", { skip: process.getuid?.() === 0 && "root can remove it anyway" }, () => {
  // Bridges on several ports share the file. When two match the same code at once, the one
  // that finds it already gone must not pair too. A read-only folder fails the removal the same way.
  const file = tempFile();
  const code = createPairingCode({ file });
  assert.equal(consumePairingCode(wrongFor(code), { file }), "invalid", "this leaves the list of tries, which can still be written");
  chmodSync(dirname(file), 0o500);
  try {
    assert.equal(consumePairingCode(code, { file }), "missing");
  } finally {
    chmodSync(dirname(file), 0o700);
  }
});

test("a guess that cannot be counted is not judged", { skip: process.getuid?.() === 0 && "root can write anyway" }, () => {
  // Eight digits are safe only while every try is counted. The count used to be written with its
  // errors ignored, so a full or read-only disk allowed any number of tries.
  const file = tempFile();
  const code = createPairingCode({ file });
  chmodSync(dirname(file), 0o500);
  try {
    assert.equal(consumePairingCode(wrongFor(code), { file }), "missing");
    assert.equal(consumePairingCode(code, { file }), "missing", "not even the right one");
  } finally {
    chmodSync(dirname(file), 0o700);
  }
  assert.equal(consumePairingCode(code, { file }), "ok", "and the code is still good once the disk is");
});

test("letters that look like digits read as those digits", () => {
  assert.equal(normalizePairingCode("o1il-OOLI"), "0111" + "0011");
});

test("an expired code is refused and removed", () => {
  const file = tempFile();
  const now = Date.now();
  const code = createPairingCode({ file, now });
  assert.equal(consumePairingCode(code, { file, now: now + PAIRING_TTL_MS }), "expired");
  assert.equal(existsSync(file), false);
});

test("five wrong guesses burn the code", () => {
  const file = tempFile();
  const code = createPairingCode({ file });
  const wrong = wrongFor(code);
  for (let i = 0; i < 4; i++) assert.equal(consumePairingCode(wrong, { file }), "invalid");
  assert.equal(existsSync(file), true);
  assert.equal(consumePairingCode("", { file }), "invalid");
  assert.equal(existsSync(file), false);
  assert.equal(consumePairingCode(code, { file }), "missing");
});

test("a guess judged by a second bridge is counted, even when the two write at once", () => {
  // The count lived in the code file, read and written back. A second bridge that had read the
  // file a moment earlier put its older count back, and those tries were free.
  const file = tempFile();
  const code = createPairingCode({ file });
  const asCreated = readFileSync(file, "utf8");
  for (let i = 0; i < 4; i++) assert.equal(consumePairingCode(wrongFor(code), { file }), "invalid");
  writeFileSync(file, asCreated);
  assert.equal(consumePairingCode(wrongFor(code), { file }), "invalid", "the fifth");
  assert.equal(existsSync(file), false);
  writeFileSync(file, asCreated);
  assert.equal(consumePairingCode(code, { file }), "missing", "a code that had its five tries stays burned");
});

test("many bridges guessing at the same moment get five tries between them", { timeout: 20_000 }, async () => {
  const file = tempFile();
  const code = createPairingCode({ file });
  const start = new Int32Array(new SharedArrayBuffer(4));
  const guess = `
    const { parentPort, workerData } = require("node:worker_threads");
    import(workerData.module).then(({ consumePairingCode }) => {
      parentPort.postMessage("ready");
      Atomics.wait(workerData.start, 0, 0);
      let judged = 0;
      for (let i = 0; i < 40; i++) if (consumePairingCode(workerData.wrong, { file: workerData.file }) === "invalid") judged++;
      parentPort.postMessage(judged);
    });`;
  const workers = Array.from({ length: 6 }, () => new Worker(guess, {
    eval: true,
    workerData: { module: new URL("../pairing.js", import.meta.url).href, wrong: wrongFor(code), file, start },
  }));
  await Promise.all(workers.map((worker) => once(worker, "message")));
  const results = workers.map((worker) => once(worker, "message"));
  Atomics.store(start, 0, 1);
  Atomics.notify(start, 0);
  const judged = (await Promise.all(results)).reduce((sum, [count]) => sum + count, 0);
  assert.equal(judged, 5);
  assert.equal(consumePairingCode(code, { file }), "missing");
});

test("twenty wrong codes in an hour stop every further guess, whatever new codes are made", () => {
  const file = tempFile();
  const start = Date.now();
  let now = start;
  for (let round = 0; round < 4; round++) {
    const code = createPairingCode({ file, now });
    for (let i = 0; i < 5; i++) assert.equal(consumePairingCode(wrongFor(code), { file, now: now += 1000 }), "invalid");
  }
  assert.equal(pairingLockedUntil({ file, now }), start + 1000 + 60 * 60_000, "until the first of the twenty is an hour old");
  const code = createPairingCode({ file, now });
  assert.equal(consumePairingCode(code, { file, now }), "locked", "not even the right one");
  const size = statSync(`${file}-tries`).size;
  for (let i = 0; i < 50; i++) assert.equal(consumePairingCode("0000-0000", { file, now }), "locked");
  assert.equal(statSync(`${file}-tries`).size, size, "a refused guess leaves nothing behind, so the list cannot grow");

  const later = start + 1000 + 60 * 60_000;
  assert.equal(pairingLockedUntil({ file, now: later }), 0);
  const next = createPairingCode({ file, now: later });
  assert.equal(consumePairingCode(next, { file, now: later }), "ok");
  assert.equal(existsSync(`${file}-tries`), false, "a person who got in leaves no list behind");
  assert.equal(pairingLockedUntil({ file, now: later }), 0);
});

test("the list of tries is private, and an old one is dropped with the next code", () => {
  const file = tempFile();
  const now = Date.now();
  consumePairingCode(wrongFor(createPairingCode({ file, now })), { file, now });
  assert.equal(statSync(`${file}-tries`).mode & 0o777, 0o600);
  createPairingCode({ file, now: now + 30 * 60_000 });
  assert.equal(existsSync(`${file}-tries`), true, "half an hour later it still counts");
  createPairingCode({ file, now: now + 61 * 60_000 });
  assert.equal(existsSync(`${file}-tries`), false);
});

test("a damaged pairing file never pairs", () => {
  const file = tempFile();
  for (const content of ["", "{", "null", JSON.stringify({ expiresAt: Date.now() + 60000 })]) {
    writeFileSync(file, content);
    assert.notEqual(consumePairingCode("0000-0000", { file }), "ok");
  }
});

test("every answer tells a person what to do next, in words they know", () => {
  const file = tempFile();
  const now = new Date(2026, 0, 5, 14, 5).getTime();
  for (const [verdict, status] of [["invalid", 401], ["missing", 401], ["expired", 410]]) {
    const [code, body] = pairingReply(verdict, KEY, { file, now });
    assert.equal(code, status);
    assert.match(body.error, /^That code .*\. .*ask for a new one\.$/i);
    // The words a person never meets: what they see is Safari, a code and the app they talk to.
    assert.doesNotMatch(body.error, /mcp|server|bridge|daemon|port|token|session|worker|pair|npx/i);
    assert.equal(JSON.stringify(body).includes(KEY), false);
  }
  writeFileSync(`${file}-tries`, Array.from({ length: 20 }, (_, i) => `${now - i} 1 m${i}\n`).reverse().join(""));
  const [code, body] = pairingReply("locked", KEY, { file, now });
  assert.equal(code, 429);
  assert.equal(body.error, "Too many wrong codes were tried. Wait until 15:04, then ask for a new one.");
  assert.deepEqual(pairingReply("ok", KEY), [200, { token: KEY }]);
});

const worker = readFileSync(new URL("../extension/background.js", import.meta.url), "utf8");
const embedScript = new URL("../scripts/embed-bridge-token.sh", import.meta.url).pathname;

const TOKEN = "c".repeat(64);
const BUILT_IN = "d".repeat(64);

/** The worker's token and pairing functions, run against fakes. */
function pairingHarness({ fetch, store = {}, ports = [9224, 9228] }) {
  const block = worker.slice(
    worker.indexOf("const _PAIRED_BRIDGE_TOKEN_KEY"),
    worker.indexOf("async function _bridgeFetch(")
  );
  const calls = { connect: 0, badges: [], wake: 0 };
  const browser = {
    storage: { local: {
      get: async (key) => (key in store ? { [key]: store[key] } : {}),
      set: async (values) => { Object.assign(store, values); },
    } },
    runtime: { getURL: (path) => `safari-web-extension://test/${path}` },
    action: { setBadgeText: ({ text }) => calls.badges.push(text), setBadgeBackgroundColor: () => {} },
  };
  const api = Function(
    "BRIDGE_PORTS", "browser", "fetch", "connect", "updateBadge", "_publishContentWakeToken",
    `let _bridgeAuthTokenPromise = null; let isConnected = false; let _reconnectTimer = null; let _reconnectDelay = 60000;
     const _publishStatus = (mcpStatus) => browser.storage.local.set({ mcpStatus });
     ${block}
     return { _bridgeAuthToken, _pairWithBridge, _showPairingNeeded, problem: () => _bridgeAuthProblem };`
  )(
    ports, browser, fetch,
    () => { calls.connect++; },
    (text) => calls.badges.push(text),
    async () => { calls.wake++; }
  );
  return { ...api, store, calls };
}

const builtInFetch = (body, ok = true) => async (url) => {
  assert.equal(url, "safari-web-extension://test/bridge-auth-token");
  if (!ok) throw new TypeError("resource missing");
  return new Response(body);
};

test("a paired token wins over a built-in one", async () => {
  const h = pairingHarness({ fetch: builtInFetch(BUILT_IN), store: { mcpPairedBridgeTokenV1: TOKEN } });
  assert.equal(await h._bridgeAuthToken(), TOKEN);
});

test("a locally built app still uses its built-in token", async () => {
  assert.equal(await pairingHarness({ fetch: builtInFetch(BUILT_IN) })._bridgeAuthToken(), BUILT_IN);
  const garbage = pairingHarness({ fetch: builtInFetch(BUILT_IN), store: { mcpPairedBridgeTokenV1: "not-a-token" } });
  assert.equal(await garbage._bridgeAuthToken(), BUILT_IN, "a malformed stored value is ignored");
});

test("a downloaded app before pairing has no token, and asks again next time", async () => {
  const h = pairingHarness({ fetch: builtInFetch("", false) });
  await assert.rejects(h._bridgeAuthToken());
  h.store.mcpPairedBridgeTokenV1 = TOKEN;
  assert.equal(await h._bridgeAuthToken(), TOKEN, "a failed read is not cached");
});

test("pairing stores the token the bridge returns and reconnects", async () => {
  const requests = [];
  const h = pairingHarness({
    store: { mcpBridgeUrl: "http://127.0.0.1:9228" },
    fetch: async (url, init) => {
      requests.push({ url, init });
      if (url.startsWith("http://127.0.0.1:9228")) throw new TypeError("connection refused");
      return Response.json({ token: TOKEN });
    },
  });
  assert.deepEqual(await h._pairWithBridge("k7qf-3mzd"), { ok: true });
  assert.deepEqual(requests.map((r) => r.url), ["http://127.0.0.1:9228/pair", "http://127.0.0.1:9224/pair"]);
  assert.equal(requests[1].init.method, "POST");
  assert.deepEqual(JSON.parse(requests[1].init.body), { code: "k7qf-3mzd" });
  assert.ok(!requests.some((r) => r.url.includes("k7qf")), "the code never goes in a URL");
  assert.equal(h.store.mcpPairedBridgeTokenV1, TOKEN);
  assert.equal(await h._bridgeAuthToken(), TOKEN);
  assert.equal(h.calls.connect, 1);
  assert.equal(h.calls.wake, 1, "the derived wake token is republished from the new token");
});

test("a refused code is reported and stores nothing", async () => {
  const error = "That pairing code is not valid.";
  const h = pairingHarness({ fetch: async () => Response.json({ error }, { status: 401 }) });
  assert.deepEqual(await h._pairWithBridge("0000-0000"), { ok: false, error });
  assert.equal(h.store.mcpPairedBridgeTokenV1, undefined);
  assert.equal(h.calls.connect, 0);
});

test("a bridge without /pair is named as too old; no bridge at all is named too", async () => {
  const old = pairingHarness({ fetch: async () => new Response("Not found", { status: 404 }) });
  assert.match((await old._pairWithBridge("0000-0000")).error, /too old to pair/);
  // An old daemon on one port must not hide a newer one on the next.
  const mixed = pairingHarness({
    fetch: async (url) => (url.includes(":9224/") ? new Response("Not found", { status: 404 }) : Response.json({ token: TOKEN })),
  });
  assert.deepEqual(await mixed._pairWithBridge("0000-0000"), { ok: true });
  assert.equal(mixed.store.mcpPairedBridgeTokenV1, TOKEN);
  const none = pairingHarness({ fetch: async () => { throw new TypeError("refused"); } });
  assert.match((await none._pairWithBridge("0000-0000")).error, /No Safari MCP server is running/);
});

test("a malformed token in a 200 reply is never stored", async () => {
  const h = pairingHarness({ fetch: async () => Response.json({ token: "short" }) });
  assert.equal((await h._pairWithBridge("0000-0000")).ok, false);
  assert.equal(h.store.mcpPairedBridgeTokenV1, undefined);
});

test("pairing is offered with a badge, and the popup can read why", async () => {
  const h = pairingHarness({ fetch: builtInFetch("", false) });
  h._showPairingNeeded("rejected");
  assert.equal(h.problem(), "rejected");
  assert.equal(h.store.mcpStatus, "rejected");
  assert.deepEqual(h.calls.badges, ["PAIR"]);
});

// connect()'s unpaired and rejected paths run in test/reconnect-drops-command.test.mjs.
test("a connected worker clears the pairing problem, and only the popup may pair", () => {
  assert.match(worker, /isConnected = true;\s*_bridgeAuthProblem = "";/);
  assert.match(worker, /if \(msg\.action === "pairBridge"\) \{\s*if \(sender\?\.tab\) return false;/);
  assert.match(worker, /auth: _bridgeAuthProblem/);
});

/**
 * The popup on a background that says `status`, beside a server from before the control channel: everything it shows
 * then comes from the background. `sent` holds what the person asked for, not what the popup asks by itself.
 */
function openPopup({ status, pair = async () => ({ ok: true }) }) {
  const sent = [];
  const opening = popover({
    server: fakeServer({ mode: "old" }),
    browser: fakeBrowser({
      background: (message) => {
        if (message.action === "getStatus") return status;
        if (message.action) sent.push(message);
        return message.action === "pairBridge" ? pair(message.code) : undefined;
      },
    }),
  });
  const parts = { pairCode: "#code", pairForm: "form.code", pairMessage: ".answer" };
  const popup = {
    sent, dom: null, page: null,
    $: (id) => popup.page.document.querySelector(parts[id]),
    async settle() {
      popup.page ??= await opening;
      popup.dom ??= { window: popup.page.window };
      await popup.page.time.pass(20);
    },
  };
  return popup;
}

test("the popup asks for a code only when the extension is unpaired or rejected", async () => {
  for (const [status, text, form] of [
    [{ connected: false, enabled: true, auth: "unpaired" }, "Claude is almost connected.", true],
    [{ connected: false, enabled: true, auth: "rejected" }, "Claude isn\u2019t connected any more.", true],
    [{ connected: true, enabled: true, auth: "" }, "Claude is connected to Safari.", false],
    [{ connected: false, enabled: false, auth: "" }, "You stopped it. Safari is yours.", false],
  ]) {
    const popup = openPopup({ status });
    await popup.settle();
    assert.equal(popup.page.sentence().replace(/\u2060/g, ""), text);
    assert.equal(popup.page.buttons().includes("I have a code"), form, `form for ${text}`);
  }
});

test("the popup takes the code as it is shown, digits and all", async () => {
  // The popup of an installed extension cannot be changed from here: whatever is shown has to fit it.
  const popup = openPopup({ status: { connected: false, enabled: true, auth: "unpaired" } });
  await popup.settle();
  const input = popup.$("pairCode");
  const { code } = currentPairingCode({ file: tempFile(), key: KEY });
  for (const typed of [code, code.replace("-", ""), code.replace("-", " ")]) {
    input.value = typed;
    input.dispatchEvent(new popup.dom.window.Event("input"));
    assert.equal(input.value, code);
    assert.ok(code.length <= input.maxLength);
    popup.$("pairForm").dispatchEvent(new popup.dom.window.Event("submit", { cancelable: true }));
    await popup.settle();
    assert.deepEqual({ ...popup.sent.at(-1) }, { action: "pairBridge", code });
  }
});

test("the popup formats the code, pairs through the worker, and shows its answer", async () => {
  let answer = { ok: false, error: "That pairing code has expired." };
  const popup = openPopup({ status: { connected: false, enabled: true, auth: "unpaired" }, pair: async () => answer });
  await popup.settle();
  await popup.page.press("I have a code");
  const input = popup.$("pairCode");
  input.value = " k7qf 3mzd ";
  input.dispatchEvent(new popup.dom.window.Event("input"));
  assert.equal(input.value, "K7QF-3MZD");

  popup.$("pairForm").dispatchEvent(new popup.dom.window.Event("submit", { cancelable: true }));
  await popup.settle();
  assert.deepEqual({ ...popup.sent.at(-1) }, { action: "pairBridge", code: "K7QF-3MZD" });
  assert.equal(popup.$("pairMessage").textContent, "That code no longer works. Ask for a new one.");

  answer = { ok: true };
  popup.$("pairForm").dispatchEvent(new popup.dom.window.Event("submit", { cancelable: true }));
  await popup.settle();
  assert.equal(popup.sent.length, 2, "it can be tried again at once");
});

function runEmbed(env) {
  const home = mkdtempSync(join(tmpdir(), "safari-mcp-embed-"));
  const build = join(home, "build");
  const output = execFileSync("/bin/sh", [embedScript], {
    env: { PATH: process.env.PATH, HOME: home, TARGET_BUILD_DIR: build, UNLOCALIZED_RESOURCES_FOLDER_PATH: "Resources", ...env },
    encoding: "utf8",
  });
  return { home, resource: join(build, "Resources", "bridge-auth-token"), output };
}

test("a local build embeds this Mac's token; a release build embeds none", () => {
  const local = runEmbed({});
  const token = readFileSync(join(local.home, ".safari-mcp-bridge-token"), "utf8").trim();
  assert.match(token, /^[0-9a-f]{64}$/);
  assert.equal(readFileSync(local.resource, "utf8").trim(), token);
  assert.equal(statSync(local.resource).mode & 0o777, 0o600);

  const release = runEmbed({ SAFARI_MCP_EMBED_BRIDGE_TOKEN: "NO" });
  assert.equal(existsSync(release.resource), false);
  assert.equal(existsSync(join(release.home, ".safari-mcp-bridge-token")), false, "a release build must not even create one");
  assert.match(release.output, /will ask to pair/);

  // An existing token is reused, not replaced.
  writeFileSync(join(local.home, ".safari-mcp-bridge-token"), "e".repeat(64));
  const again = execFileSync("/bin/sh", [embedScript], {
    env: { PATH: process.env.PATH, HOME: local.home, TARGET_BUILD_DIR: join(local.home, "build"), UNLOCALIZED_RESOURCES_FOLDER_PATH: "Resources" },
    encoding: "utf8",
  });
  assert.equal(again, "");
  assert.equal(readFileSync(local.resource, "utf8").trim(), "e".repeat(64));

  // A release build into a folder that a local build used removes the token left there.
  execFileSync("/bin/sh", [embedScript], {
    env: { PATH: process.env.PATH, HOME: local.home, TARGET_BUILD_DIR: join(local.home, "build"), UNLOCALIZED_RESOURCES_FOLDER_PATH: "Resources", SAFARI_MCP_EMBED_BRIDGE_TOKEN: "NO" },
    encoding: "utf8",
  });
  assert.equal(existsSync(local.resource), false);
});

async function freePort() {
  const server = createServer();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = /** @type {import("node:net").AddressInfo} */ (server.address());
  server.close();
  await once(server, "close");
  return port;
}

test("the CLI's code buys the bridge token once, and only from an extension origin", { timeout: 45_000 }, async () => {
  const home = mkdtempSync(join(tmpdir(), "safari-mcp-pair-home-"));
  const { SAFARI_PROFILE: _profile, SAFARI_MCP_HTTP: _http, ...parentEnv } = process.env;
  const bridgePort = await freePort();
  const env = {
    ...parentEnv,
    HOME: home,
    SAFARI_MCP_QUIET: "1",
    SAFARI_MCP_BRIDGE_PORT: String(bridgePort),
    SAFARI_MCP_BRIDGE_WS_PORT: String(await freePort()),
  };

  const printed = execFileSync(process.execPath, ["cli.js", "pair"], { cwd: process.cwd(), env, encoding: "utf8" });
  const code = printed.match(/code: ([0-9]{4}-[0-9]{4})\n/)?.[1];
  assert.ok(code, `no code in:\n${printed}`);
  assert.equal(statSync(join(home, ".safari-mcp-pairing")).mode & 0o777, 0o600);

  const child = spawn(process.execPath, ["index.js"], { cwd: process.cwd(), env, stdio: ["pipe", "pipe", "pipe"] });
  let stderr = "";
  child.stderr.on("data", (chunk) => { stderr += chunk.toString(); });
  try {
    const deadline = Date.now() + 15_000;
    while (!new RegExp(`listening on port ${bridgePort} \\(extension host\\)`).test(stderr)) {
      if (Date.now() > deadline || child.exitCode !== null) throw new Error(`daemon did not start:\n${stderr}`);
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    const token = readFileSync(join(home, ".safari-mcp-bridge-token"), "utf8").trim();
    assert.match(token, /^[0-9a-f]{64}$/);

    const extension = "safari-web-extension://0123ABCD-test";
    // node's fetch omits Origin; set it the way Safari does for each caller.
    const pair = (body, origin) => fetch(`http://127.0.0.1:${bridgePort}/pair`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...(origin ? { Origin: origin } : {}) },
      body: JSON.stringify(body),
    });

    // A web page (its own origin) or a caller with no Origin never reaches the code check.
    assert.equal((await pair({ code }, "https://evil.example")).status, 403);
    assert.equal((await pair({ code }, "")).status, 403);
    assert.equal((await pair({ code }, "null")).status, 403);

    const wrong = await pair({ code: wrongFor(code) }, extension);
    assert.equal(wrong.status, 401);
    assert.doesNotMatch(await wrong.text(), /[0-9a-f]{64}/);

    // The worker's own pairing code, as the popup triggers it, against this daemon. Safari
    // adds the extension origin to every extension-page request; node's fetch has to be told.
    let paired = null;
    const worker = pairingHarness({
      ports: [bridgePort],
      fetch: async (url, init) => {
        const response = await fetch(url, { ...init, headers: { ...init.headers, Origin: extension } });
        paired = response;
        return response;
      },
    });
    assert.deepEqual(await worker._pairWithBridge(code.toLowerCase()), { ok: true });
    assert.equal(worker.store.mcpPairedBridgeTokenV1, token);
    assert.equal(await worker._bridgeAuthToken(), token);
    assert.equal(paired.headers.get("cache-control"), "no-store");
    assert.equal(paired.headers.get("access-control-allow-origin"), extension);

    const again = await pair({ code }, extension);
    assert.equal(again.status, 401, "a code pairs once");

    // The paired token is the one every command endpoint checks.
    const connect = (headerToken) => fetch(`http://127.0.0.1:${bridgePort}/heartbeat`, {
      method: "POST",
      headers: { Origin: extension, "X-Safari-MCP-Token": headerToken, "X-Safari-MCP-Worker": "a".repeat(32) },
    });
    assert.equal((await connect("b".repeat(64))).status, 401);
    assert.notEqual((await connect(token)).status, 401);

    assert.ok(!stderr.includes(token), "the daemon must never log the bridge token");
    assert.ok(!stderr.includes(code) && !stderr.includes(code.replace("-", "")), "the daemon must never log the code");
    assert.match(stderr, /A Safari extension paired with this bridge/);
  } finally {
    if (child.exitCode === null) {
      const exited = once(child, "exit");
      child.kill("SIGTERM");
      await exited;
    }
    rmSync(home, { recursive: true, force: true });
  }
});
