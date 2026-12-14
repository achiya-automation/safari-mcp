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
  CHALLENGE_TTL_MS, createChallengeStore, issueChallenge, verifyRequest, hmacHex, requestProofMessage,
} from "../bridge-challenge.js";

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
