#!/usr/bin/env node
/**
 * What the popover and the toolbar button say to the server and to the Mac app. The server here checks every signature
 * with the code of the real one (bridge-challenge.js).
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { createChallengeStore, hmacHex, issueChallenge, verifyRequest } from "../src/bridge-challenge.js";
import { backgroundPage, fakeBrowser, fakeServer, OTHER_TOKEN, settle, TOKEN } from "./face-harness.mjs";

const PAIRED = { mcpPairedBridgeTokenV1: TOKEN };
const CONTROL_KEY = hmacHex(TOKEN, "safari-mcp-control-v1");

/** The two scripts that speak, without the ones that decide when. */
async function client({ server = fakeServer(), browser = fakeBrowser({ local: { ...PAIRED } }), tokens } = {}) {
  const page = await backgroundPage({ server, browser, scripts: ["native.js", "popup/control.js"] });
  const { FaceControl } = page.window;
  return { ...page, control: FaceControl.create({ tokens: tokens || FaceControl.ownTokens }) };
}
/** Whether a promise has settled, and to what, without waiting for it. */
function watched(promise) {
  const seen = { done: false, value: undefined };
  promise.then((value) => Object.assign(seen, { done: true, value }), (error) => Object.assign(seen, { done: true, value: error }));
  return seen;
}

// ---------- the control channel ----------

test("the server's own code accepts what the client signs, for a question and for an order", async () => {
  const { control, server } = await client();
  assert.equal((await control.status()).status.state, "resting");
  assert.equal((await control.act("pause/60")).link, "live");
  server.change({ state: "working" });
  assert.equal((await control.watch(1)).status.state, "working");
  assert.deepEqual(server.control(), ["GET challenge", "GET status", "POST pause/60", "GET watch/1"]);
});

test("neither the bridge token nor the control key is ever sent, and the token signs nothing here", async () => {
  const { control, server } = await client();
  await control.status();
  await control.act("close-tabs/idle");
  const sent = JSON.stringify(server.sent);
  assert.ok(!sent.includes(TOKEN) && !sent.includes(CONTROL_KEY));
  const [, status] = server.sent;
  assert.deepEqual(Object.keys(status.headers).sort(), ["x-safari-mcp-nonce", "x-safari-mcp-proof", "x-safari-mcp-worker"]);
  const signed = {
    nonce: status.headers["x-safari-mcp-nonce"], proof: status.headers["x-safari-mcp-proof"],
    workerId: status.headers["x-safari-mcp-worker"], port: 9224, method: "GET", path: "/control/v1/status",
  };
  assert.equal(verifyRequest(server.nonces, CONTROL_KEY, signed), true);
  assert.equal(verifyRequest(server.nonces, TOKEN, signed), false);
});

test("a program that took the port learns nothing: it cannot prove itself, so it gets no signed request", async () => {
  const { control, server } = await client({ server: fakeServer({ token: OTHER_TOKEN }) });
  assert.deepEqual({ ...await control.act("pause/0") }, { link: "code", status: null });
  assert.deepEqual(server.asked, ["GET /control/v1/challenge"]);
  assert.deepEqual(server.sent.map((one) => one.headers), [{}]);
});

test("a proof made for another port is refused", async () => {
  const store = createChallengeStore();
  const { window } = await client();
  const relay = async (address) => {
    const url = new URL(address);
    if (url.port !== "9224") throw new TypeError("Load failed");
    return Response.json(issueChallenge(store, CONTROL_KEY, url.searchParams.get("c"), 9228)); // passed on from the real one
  };
  const control = window.FaceControl.create({ tokens: () => [async () => TOKEN], fetch: relay });
  assert.equal((await control.status()).link, "code");
});

test("a server from before these routes, and no server at all, are answers and not errors", async () => {
  assert.deepEqual({ ...await (await client({ server: fakeServer({ mode: "old" }) })).control.status() }, { link: "old", status: null });
  assert.deepEqual({ ...await (await client({ server: fakeServer({ mode: "off" }) })).control.status() }, { link: "none", status: null });
});

test("a server on another of the four ports is found, and an address from elsewhere is never asked", async () => {
  const server = fakeServer({ port: 9232 });
  assert.equal((await (await client({ server })).control.status()).link, "live");
  const browser = fakeBrowser({ local: { ...PAIRED, mcpBridgeUrl: "http://192.0.2.7:9224" } });
  const found = await client({ browser, server: fakeServer() });
  await found.control.status();
  assert.ok(found.server.sent.every(({ address }) => address.startsWith("http://127.0.0.1:")));
  assert.deepEqual([...await found.window.FaceControl.savedBases()], [9224, 9228, 9232, 9236].map((port) => `http://127.0.0.1:${port}`));
  browser.storage.local.kept.mcpBridgeUrl = "http://127.0.0.1:9232";
  assert.equal((await found.window.FaceControl.savedBases())[0], "http://127.0.0.1:9232", "the one that worked last comes first");
});

test("the app is asked for the key only when the two places that cost nothing do not have it", async () => {
  let asked = 0;
  const native = async () => { asked += 1; return { ok: true, token: TOKEN }; };
  const known = await client({ browser: fakeBrowser({ local: { ...PAIRED }, native }) });
  assert.equal((await known.control.status()).link, "live");
  assert.equal(asked, 0);
  // A key from an earlier pairing, which this server does not know.
  const stale = await client({ browser: fakeBrowser({ local: { mcpPairedBridgeTokenV1: OTHER_TOKEN }, native }) });
  assert.equal((await stale.control.status()).link, "live");
  assert.equal(asked, 1);
  assert.deepEqual(stale.server.control().filter((one) => one.includes("challenge")).length, 1, "one handshake is enough to try all of them");
});

test("a place that has no key, or fails, is passed over", async () => {
  const tokens = () => [
    async () => { throw new Error("no such file"); }, () => { throw new Error("at once"); }, async () => undefined, async () => "<html>", async () => TOKEN,
  ];
  assert.equal((await (await client({ tokens })).control.status()).link, "live");
  assert.equal((await (await client({ tokens: () => [] })).control.status()).link, "code");
});

test("callers that ask together share one handshake", async () => {
  const { control, server } = await client();
  await Promise.all([control.status(), control.status(), control.act("resume")]);
  assert.equal(server.control().filter((one) => one === "GET challenge").length, 1);
});

test("after the server started again there is one new handshake, and not a second one", async () => {
  const { control, server } = await client();
  await control.status();
  server.restart();
  assert.equal((await control.act("resume")).link, "live");
  assert.deepEqual(server.control().slice(2), ["POST resume", "GET challenge", "POST resume"]);
  server.refuse = true;
  assert.deepEqual({ ...await control.status() }, { link: "code", status: null });
  assert.equal(server.control().filter((one) => one === "GET challenge").length, 3, "it does not go round in circles");
});

test("a server that came back on another port is found within the same order", async () => {
  const before = fakeServer();
  const after = fakeServer({ port: 9228 });
  const { window } = await client({ server: before });
  const control = window.FaceControl.create({
    tokens: () => [async () => TOKEN], fetch: (address, init) => (new URL(address).port === "9228" ? after : before).fetch(address, init),
  });
  after.mode = "off";
  assert.equal((await control.status()).link, "live");
  before.mode = "off";
  after.mode = "new";
  assert.equal((await control.act("pause/0")).link, "live");
  assert.deepEqual(after.control(), ["GET challenge", "POST pause/0"]);
  after.mode = "off";
  assert.equal((await control.act("resume")).link, "none", "and when nobody is there it says so");
});

test("a server that stops answering holds nobody up", async () => {
  const silent = { fetch: (_address, init) => new Promise((_resolve, reject) => init.signal.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { name: "AbortError" })))) };
  const { control, time } = await client({ server: silent });
  const answer = watched(control.status());
  await time.pass(5900);
  assert.equal(answer.done, false);
  await time.pass(200);
  assert.equal(answer.value.link, "none", "a second and a half for each of the four ports");

  // It proves itself and then says nothing more: the reply itself has a limit as well.
  const half = await client();
  await half.control.status();
  const { fetch } = half.server;
  const stuck = half.window.FaceControl.create({ tokens: () => [async () => TOKEN], fetch: (address, init) => (address.includes("challenge") ? fetch(address, init) : silent.fetch(address, init)) });
  for (const [limit, call] of [[5000, () => stuck.status()], [35000, () => stuck.watch(1)], [20000, () => stuck.act("resume")]]) {
    const held = watched(call());
    await half.time.pass(limit - 100);
    assert.equal(held.done, false);
    await half.time.pass(200);
    assert.equal(held.value.link, "none");
  }
});

test("closing the popover ends what it waits for", async () => {
  const { control, window, server } = await client();
  await control.status();
  const closing = new window.AbortController();
  const answer = watched(control.watch(server.status.rev, { signal: closing.signal }));
  await settle();
  assert.equal(server.held(), 1);
  closing.abort();
  await settle();
  assert.deepEqual([answer.done, server.held()], [true, 0]);
  assert.equal((await control.watch(0, { signal: closing.signal })).link, "none", "and nothing starts after it");
});

test("the handshake is renewed long before the server forgets it", async () => {
  const { control, server, time } = await client();
  await control.status();
  await time.pass(4 * 60_000);
  await control.status();
  assert.equal(server.control().filter((one) => one === "GET challenge").length, 1);
  await time.pass(2 * 60_000);
  await control.status();
  assert.equal(server.control().filter((one) => one === "GET challenge").length, 2);
});

test("a reply that is no status is no status", async () => {
  for (const body of ["null", "[]", "{}", "\"working\"", "<html>"]) {
    const { control, server } = await client();
    await control.status();
    const { fetch } = server;
    const { window } = await client();
    const odd = window.FaceControl.create({ tokens: () => [async () => TOKEN], fetch: (address, init) => (address.includes("challenge") ? fetch(address, init) : Promise.resolve(new Response(body))) });
    assert.deepEqual({ ...await odd.status() }, { link: "live", status: null }, body);
  }
});

// ---------- the Mac app ----------

async function native(answer) {
  const said = [];
  const browser = fakeBrowser({ native: answer && (async (app, note) => { said.push({ app, note: structuredClone(note) }); return answer(note); }) });
  const page = await backgroundPage({ browser, scripts: ["native.js"] });
  return { ...page, said, Native: page.window.Native };
}

test("the app hands over the key, asked in the words of the contract", async () => {
  const { Native, said, browser } = await native(() => ({ ok: true, token: TOKEN }));
  assert.equal(await Native.bridgeToken(), TOKEN);
  assert.deepEqual(said.map((one) => one.note), [{ v: 1, type: "bridge-token" }]);
  assert.match(said[0].app, /\S/, "Safari ignores the name and still wants one");
  assert.deepEqual([browser.storage.local.kept, browser.storage.session.kept], [{}, {}], "and it is kept nowhere");
});

test("the status question also tells whether every site is allowed", async () => {
  const { Native, said } = await native(() => ({ ok: true, app: "2.11.0", enabled: true }));
  assert.deepEqual({ ...await Native.status() }, { app: "2.11.0", enabled: true });
  await Native.status({ sites: false });
  await Native.status({ sites: "yes" });
  assert.deepEqual(said.map((one) => one.note), [{ v: 1, type: "status" }, { v: 1, type: "status", sites: false }, { v: 1, type: "status" }]);
});

test("every way it can fail means no answer, quietly", async () => {
  for (const [why, answer] of Object.entries({
    "no key file": () => ({ ok: false, why: "missing" }),
    "an app from before, which sends the question back": (note) => note,
    "half a key": () => ({ ok: true, token: TOKEN.slice(1) }),
    "a key in capitals": () => ({ ok: true, token: TOKEN.toUpperCase() }),
    "a key inside something else": () => ({ ok: true, token: [TOKEN] }),
    "ok in quotes": () => ({ ok: "true", token: TOKEN }),
    "nothing": () => undefined,
    "a refusal": () => { throw new Error("Invalid call to runtime.sendNativeMessage()"); },
  })) {
    const { Native } = await native(answer);
    const got = await Native.bridgeToken();
    assert.equal(got, "", why);
    if (!["half a key", "a key in capitals", "a key inside something else"].includes(why)) assert.equal(await Native.status(), null, why);
  }
  const without = await native();
  assert.deepEqual([await without.Native.bridgeToken(), await without.Native.status()], ["", null], "a Safari without the channel");
  const { Native, browser } = await native(() => ({}));
  browser.runtime.sendNativeMessage = () => { throw new Error("not allowed"); };
  assert.equal(await Native.bridgeToken(), "", "a Safari that refuses at once");
});

test("an app that does not answer is given two seconds, and a late answer changes nothing", async () => {
  let late;
  const { Native, time } = await native(() => new Promise((resolve, reject) => { late = { resolve, reject }; }));
  const first = watched(Native.bridgeToken());
  await time.pass(1900);
  assert.equal(first.done, false);
  await time.pass(100);
  assert.deepEqual([first.done, first.value], [true, ""]);
  late.reject(new Error("the app crashed")); // would fail the run if nobody caught it
  await settle();
  const second = watched(Native.bridgeToken());
  await settle();
  late.resolve({ ok: true, token: TOKEN });
  await settle();
  assert.equal(second.value, TOKEN);
});

test("questions asked together start the app's helper once", async () => {
  const { Native, said } = await native(async () => ({ ok: true, token: TOKEN }));
  assert.deepEqual(await Promise.all([Native.bridgeToken(), Native.bridgeToken()]), [TOKEN, TOKEN]);
  assert.equal(said.length, 1);
  await Native.bridgeToken();
  assert.equal(said.length, 2, "the answer is not remembered");
});
