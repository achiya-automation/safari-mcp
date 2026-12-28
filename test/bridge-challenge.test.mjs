#!/usr/bin/env node
/**
 * The extension used to send the bridge token itself on every request, so whatever held a
 * bridge port (a local process that took 9224 before the daemon did) received the secret
 * that drives every Safari profile. Now both sides prove the token with HMACs and the token
 * never crosses the socket. Runs the extension's own handshake code against a real host and
 * against a host that does not hold the token.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { randomBytes } from "node:crypto";
import {
  CHALLENGE_TTL_MS, CHALLENGE_MAX, createChallengeStore, issueChallenge, nonceIsCurrent, verifyRequest, hmacHex, requestProofMessage,
} from "../src/bridge-challenge.js";

const TOKEN = randomBytes(32).toString("hex");
const server = readFileSync(new URL("../index.js", import.meta.url), "utf8");
const worker = readFileSync(new URL("../extension/background.js", import.meta.url), "utf8");

function signed(store, overrides = {}) {
  const { nonce } = issueChallenge(store, TOKEN, "a".repeat(32), 9224, 1000);
  const req = { nonce, workerId: "w1", port: 9224, method: "POST", path: "/connect", ...overrides };
  return { ...req, proof: hmacHex(TOKEN, requestProofMessage(req)) };
}

test("a signed request verifies; the same proof for another port, path, worker or token does not", () => {
  const store = createChallengeStore();
  const ok = signed(store);
  assert.equal(verifyRequest(store, TOKEN, ok, 2000), true);
  assert.equal(verifyRequest(store, TOKEN, { ...ok, port: 9228 }, 2000), false, "a proof made for a squatter's port");
  assert.equal(verifyRequest(store, TOKEN, { ...ok, path: "/poll" }, 2000), false);
  assert.equal(verifyRequest(store, TOKEN, { ...ok, workerId: "w2" }, 2000), false, "a nonce belongs to its first worker");
  assert.equal(verifyRequest(store, randomBytes(32).toString("hex"), ok, 2000), false);
  assert.equal(verifyRequest(store, TOKEN, ok, 1000 + CHALLENGE_TTL_MS + 1), false, "nonces expire");
  assert.equal(verifyRequest(createChallengeStore(), TOKEN, ok, 2000), false, "only nonces this host issued");
});

// After a server restart every worker's first request carries a nonce an earlier process
// issued. That refusal is no fault (the worker takes a new challenge), and on 15.12.26 the log
// named it a token mismatch and advised pairing again or relaunching Safari.
test("a nonce from before a restart, or an expired one, is told apart from a wrong token", () => {
  const store = createChallengeStore();
  const ok = signed(store);
  assert.equal(nonceIsCurrent(store, ok.nonce, 2000), true);
  assert.equal(nonceIsCurrent(createChallengeStore(), ok.nonce, 2000), false, "a restarted host did not issue it");
  assert.equal(nonceIsCurrent(store, ok.nonce, 1000 + CHALLENGE_TTL_MS + 1), false, "expired");
  assert.equal(nonceIsCurrent(store, "zz", 2000), false);
  assert.equal(nonceIsCurrent(store, undefined, 2000), false);
  const wrongToken = { ...ok, proof: hmacHex(randomBytes(32).toString("hex"), requestProofMessage(ok)) };
  assert.equal(verifyRequest(store, TOKEN, wrongToken, 2000), false);
  assert.equal(nonceIsCurrent(store, wrongToken.nonce, 2000), true, "a current nonce with a bad proof is a token problem");

  const from = server.indexOf("extensionBridgeEndpoint && !_bridgeRequestAuthentic(req, HTTP_PORT)");
  const block = server.slice(from, server.indexOf('res.end("Unauthorized");', from));
  assert.match(block, /const staleNonce = typeof nonce === "string" && !nonceIsCurrent\(_bridgeChallenges, nonce\);/);
  const stale = block.indexOf("? `[Safari MCP] Extension worker");
  const advice = block.indexOf("Pair again (npx safari-mcp pair)");
  assert.ok(stale > 0 && advice > stale, "the pairing advice is only in the token branch");
  assert.doesNotMatch(block.slice(stale, block.indexOf(": `[Safari MCP] ⚠️")), /Pair again|relaunch Safari|does not match/);
});

test("a malformed client nonce or a missing token issues nothing", () => {
  assert.equal(issueChallenge(createChallengeStore(), TOKEN, "zz", 9224), null);
  assert.equal(issueChallenge(createChallengeStore(), "", "a".repeat(32), 9224), null);
});

// The extension's handshake functions, lifted from background.js and run in node.
function extensionBridge(token) {
  const begin = worker.indexOf("const _BRIDGE_PROOF_LABEL");
  const end = worker.indexOf("const _CONTENT_WAKE_TOKEN_STORAGE_KEY");
  assert.ok(begin > 0 && end > begin);
  return Function(
    "_bridgeAuthToken", "_bridgeWorkerId", "_noteBrowserEpochHint",
    `${worker.slice(begin, end)}; return { _bridgeFetch, _bridgeSession };`
  )(async () => token, "worker-1", async () => {});
}

async function listen(handler) {
  const srv = createServer(handler);
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  return { srv, origin: `http://127.0.0.1:${srv.address().port}` };
}

test("the extension signs every request to a real host and never sends the token", async () => {
  const store = createChallengeStore();
  const seen = [];
  const { srv, origin } = await listen((req, res) => {
    seen.push(JSON.stringify(req.headers) + req.url);
    const port = srv.address().port;
    if (req.url.startsWith("/challenge")) {
      const c = new URL(req.url, origin).searchParams.get("c");
      res.writeHead(200, { "Content-Type": "application/json" });
      return res.end(JSON.stringify(issueChallenge(store, TOKEN, c, port)));
    }
    const ok = verifyRequest(store, TOKEN, {
      nonce: req.headers["x-safari-mcp-nonce"], proof: req.headers["x-safari-mcp-proof"],
      workerId: req.headers["x-safari-mcp-worker"], port, method: req.method, path: req.url.split("?")[0],
    });
    res.writeHead(ok ? 200 : 401);
    res.end(ok ? "yes" : "no");
  });
  try {
    const { _bridgeFetch } = extensionBridge(TOKEN);
    assert.equal((await _bridgeFetch(`${origin}/connect?x=1`, { method: "POST" })).status, 200);
    assert.equal((await _bridgeFetch(`${origin}/poll`)).status, 200);
    assert.ok(seen.every((line) => !line.includes(TOKEN)), "the token never crossed the socket");
  } finally {
    srv.close();
  }
});

test("a host without the token is never trusted and never sees the token", async () => {
  const seen = [];
  const other = randomBytes(32).toString("hex");
  const { srv, origin } = await listen((req, res) => {
    seen.push(JSON.stringify(req.headers) + req.url);
    const c = new URL(req.url, origin).searchParams.get("c") || "a".repeat(32);
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify(issueChallenge(createChallengeStore(), other, c, srv.address().port)));
  });
  try {
    const { _bridgeFetch } = extensionBridge(TOKEN);
    await assert.rejects(_bridgeFetch(`${origin}/connect`, { method: "POST" }), (e) => e.code === "token-mismatch");
    assert.equal(seen.length, 1, "only the challenge was sent; no request reached the impostor");
    assert.ok(!seen[0].includes(TOKEN));
  } finally {
    srv.close();
  }
});

test("the host checks Host, grants CORS only to an extension origin, and gates WebSocket on the token", () => {
  const head = server.slice(server.indexOf("const httpServer = createServer"), server.indexOf("_handleContentWakeRequest(req, res)) return;"));
  assert.match(head, /_isLoopbackHost\(req\.headers\.host, HTTP_PORT\)/, "Host is checked before any route");
  const bridge = server.slice(server.indexOf("_handleContentWakeRequest(req, res)) return;"), server.indexOf("const extensionBridgeEndpoint ="));
  // The page-bound wake route keeps its own narrow CORS; the bridge never answers "*".
  assert.doesNotMatch(bridge, /Access-Control-Allow-Origin", origin \|\| "\*"/);
  assert.match(bridge, /if \(origin\) res\.setHeader\("Access-Control-Allow-Origin", origin\)/);
  const preflight = server.slice(server.indexOf('if (req.method === "OPTIONS") {'), server.indexOf("// GET /challenge"));
  assert.match(preflight, /Access-Control-Allow-Headers/);
  assert.equal(bridge.split('"Access-Control-Allow-Methods"').length, 2, "methods are granted on the preflight only");
  assert.match(server, /extensionBridgeEndpoint && !_bridgeRequestAuthentic\(req, HTTP_PORT\)/);
  assert.match(server, /verifyClient: \(\{ origin, req \}\) => _isAllowedWebSocketOrigin\(origin\) && _webSocketClientAuthentic\(req\)/);
  assert.doesNotMatch(worker, /X-Safari-MCP-Token/, "the extension never sends the raw token");
});

// A security review (14.12.26): /challenge answers any loopback caller, a web page's <img>
// included, and the host kept every nonce it handed out in a list of 256, so a page asking in
// a loop pushed the extension's own nonce out and the bridge never settled. The host now
// remembers only nonces a token-signed request has used.
test("a page asking for nonces in a loop does not sign the extension out", () => {
  const store = createChallengeStore();
  const live = signed(store);
  assert.equal(verifyRequest(store, TOKEN, live, 2000), true);
  const waiting = signed(store, { workerId: "w2" });
  for (let i = 0; i < 10 * CHALLENGE_MAX; i++) issueChallenge(store, TOKEN, "b".repeat(32), 9224, 1500);
  assert.equal(verifyRequest(store, TOKEN, live, 2500), true, "a nonce in use survives the flood");
  assert.equal(verifyRequest(store, TOKEN, waiting, 2500), true, "so does one handed out before it and not used yet");
});

test("a nonce this host did not mint is refused even with a proof made for it", () => {
  const store = createChallengeStore();
  const ok = signed(store);
  const forged = { ...ok, nonce: ok.nonce.slice(0, 24) + "0".repeat(24) };
  forged.proof = hmacHex(TOKEN, requestProofMessage(forged));
  assert.equal(verifyRequest(store, TOKEN, forged, 2000), false);
});

// The review also found the raw token offered as a WebSocket subprotocol, so whatever held the
// WebSocket port received it. A client now signs in with a proof made for that port.
test("a WebSocket client signs in with a proof; the raw token only while legacy is allowed", () => {
  const store = createChallengeStore();
  const begin = server.indexOf("const _WS_PROOF_PREFIX");
  const end = server.indexOf("let _extensionWs = null;");
  assert.ok(begin > 0 && end > begin);
  const make = (legacy) => Function(
    "verifyRequest", "_bridgeChallenges", "BRIDGE_TOKEN", "WS_PORT", "_ACCEPT_LEGACY_BRIDGE_TOKEN", "_bridgeTokenMatches",
    `${server.slice(begin, end)}; return _webSocketClientAuthentic;`
  )(verifyRequest, store, TOKEN, 9223, legacy, (t) => t === TOKEN);
  const { nonce } = issueChallenge(store, TOKEN, "c".repeat(32), 9224);
  const proof = hmacHex(TOKEN, requestProofMessage({ nonce, workerId: "w-1", port: 9223, method: "GET", path: "/" }));
  const req = (protocol) => ({ url: "/", headers: { "sec-websocket-protocol": protocol } });
  assert.equal(make(false)(req(`safari-mcp-proof.${nonce}.w-1.${proof}`)), true);
  assert.equal(make(false)(req(`safari-mcp-proof.${nonce}.w-1.${"0".repeat(64)}`)), false);
  const forOtherPort = hmacHex(TOKEN, requestProofMessage({ nonce, workerId: "w-1", port: 9224, method: "GET", path: "/" }));
  assert.equal(make(false)(req(`safari-mcp-proof.${nonce}.w-1.${forOtherPort}`)), false, "a proof made for another port");
  assert.equal(make(false)(req(`safari-mcp-token.${TOKEN}`)), false, "legacy off: the raw token is refused");
  assert.equal(make(false)({ url: "/", headers: { "x-safari-mcp-token": TOKEN } }), false);
  assert.equal(make(true)(req(`safari-mcp-token.${TOKEN}`)), true);
});
