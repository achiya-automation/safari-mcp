import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync, renameSync, unlinkSync, mkdtempSync, rmSync, statSync, chmodSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";

const server = readFileSync(new URL("../index.js", import.meta.url), "utf8");
const worker = readFileSync(new URL("../extension/background.js", import.meta.url), "utf8");
const content = readFileSync(new URL("../extension/command-content.js", import.meta.url), "utf8");
const project = readFileSync(new URL("../xcode/Safari MCP/Safari MCP.xcodeproj/project.pbxproj", import.meta.url), "utf8");

test("every Safari polling endpoint is behind the shared bridge token", () => {
  for (const endpoint of ["/poll", "/result", "/connect", "/heartbeat", "/extension-verified", "/verify-profile"]) {
    assert.match(server, new RegExp(endpoint.replace("/", "\\/")));
  }
  assert.match(server, /extensionBridgeEndpoint\s*&&\s*!_bridgeRequestAuthentic/);
  // Extensions up to 2.10.35 still send the raw token; newer ones sign with a nonce.
  assert.match(server, /_bridgeTokenMatches\(req\.headers\["x-safari-mcp-token"\]\)/);
  assert.match(server, /Access-Control-Allow-Headers[^\n]*X-Safari-MCP-Nonce, X-Safari-MCP-Proof/);
});

test("the Safari worker authenticates every localhost bridge request", () => {
  assert.match(worker, /browser\.runtime\.getURL\("bridge-auth-token"\)/);
  assert.match(worker, /headers\.set\("X-Safari-MCP-Proof"/);
  assert.match(worker, /headers\.set\("X-Safari-MCP-Worker"/);
  // POST /pair is the one bridge request without a token: it is how a downloaded app gets one.
  const pairingRequests = worker.split("\n").filter((line) => line.includes("${bridgeUrl}/pair`"));
  assert.equal(pairingRequests.length, 1);
  assert.match(pairingRequests[0], /await fetch\(`\$\{bridgeUrl\}\/pair`, \{$/);
  const bridgeRequestLines = worker.split("\n").filter(
    (line) => (line.includes("${HTTP_URL}/") || line.includes("${bridgeUrl}/")) && !pairingRequests.includes(line)
  );
  assert.ok(bridgeRequestLines.length >= 6);
  assert.ok(bridgeRequestLines.every((line) => line.includes("_bridgeFetch(")));
  assert.match(worker, /_bridgeFetch\(`\$\{bridgeUrl\}\/poll/);
  assert.match(worker, /_bridgeFetch\(`\$\{bridgeUrl\}\/result/);
});

test("only the profile-verified Safari worker can consume or answer commands", () => {
  assert.match(server, /function _requireActiveHttpWorker/);
  assert.match(server, /res\.writeHead\(423\)/);
  assert.match(server, /_activeHttpWorkerId = workerId/);
  assert.match(server, /_connectingHttpWorker\(workerId\)/);
  assert.match(server, /pollingWorkerId !== _activeHttpWorkerId/);
  assert.match(server, /_mayReplaceActiveHttpWorker\(workerId, connectingWorker\.reloadHandoffToken, Date\.now\(\), connectingWorker\.build \|\| "", connectingWorker\.origin \|\| "", connectingWorker\.can\)/);
  assert.match(server, /status: "worker_lease_held"/);
  assert.match(worker, /const _bridgeWorkerId/);
  assert.match(worker, /_bridgeWorkerSuperseded = true/);
  assert.match(worker, /!_bridgeWorkerSuperseded && !_bridgeWorkerRetiring && !_reconnectTimer/);
});

test("reload handoff is an exact ephemeral capability, never a general worker takeover", () => {
  assert.match(server, /X-Safari-MCP-Reload-Handoff/);
  assert.match(server, /randomBytes\(18\)\.toString\("base64url"\)/);
  assert.match(worker, /const _BRIDGE_RELOAD_HANDOFF_KEY/);
  assert.match(worker, /X-Safari-MCP-Reload-Handoff/);
  assert.match(worker, /verifiedResponse\?\.status === 423/);
});

test("the signed extension embeds a private per-install token resource", () => {
  assert.equal((project.match(/Embed Bridge Authentication \*\//g) || []).length, 2);
  assert.match(project, /scripts\/embed-bridge-token\.sh/);
  assert.equal((project.match(/ENABLE_USER_SCRIPT_SANDBOXING = NO;/g) || []).length, 2);
  assert.doesNotMatch(worker, /[0-9a-f]{64}/);
});

test("an empty or malformed bridge-token file can never authenticate", () => {
  assert.match(server, /!\/\^\[0-9a-f\]\{64\}\$\/\.test\(given\)/);
  // The bridge and the proxy token come from one loader, which writes a whole file or refuses to start.
  assert.match(server, /const BRIDGE_TOKEN = _loadOrCreateToken\(BRIDGE_TOKEN_FILE, "bridge"\);/);
  assert.match(server, /const PROXY_TOKEN = _loadOrCreateToken\(PROXY_TOKEN_FILE, "proxy"\);/);
  assert.match(server, /renameSync\(temporaryFile, file\)/);
  assert.match(server, /throw new Error\(`Could not create a valid Safari MCP \$\{label\} token/);
});

function tokenLoader({ stat = statSync, chmod = chmodSync } = {}) {
  const source = server.slice(server.indexOf("const _HEX_TOKEN = "), server.indexOf("const PROXY_TOKEN = "));
  return Function(
    "readFileSync", "writeFileSync", "renameSync", "unlinkSync", "randomBytes", "statSync", "chmodSync",
    `${source}; return _loadOrCreateToken;`
  )(readFileSync, writeFileSync, renameSync, unlinkSync, randomBytes, stat, chmod);
}

test("the token loader keeps a valid file and replaces an empty or malformed one with a fresh token", () => {
  const load = tokenLoader();
  const dir = mkdtempSync(join(tmpdir(), "safari-mcp-token-"));
  try {
    const file = join(dir, "token");
    const valid = "a1".repeat(32);
    writeFileSync(file, `${valid}\n`, { mode: 0o600 });
    assert.equal(load(file, "test"), valid, "a valid token is kept");
    for (const bad of ["", "   ", "short", "Z".repeat(64), `${valid}0`]) {
      writeFileSync(file, bad);
      const fresh = load(file, "test");
      assert.match(fresh, /^[0-9a-f]{64}$/, `${JSON.stringify(bad)} was accepted`);
      assert.equal(readFileSync(file, "utf8"), fresh, "the fresh token is what the file now holds");
      assert.equal(statSync(file).mode & 0o777, 0o600, "the new file is private");
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a valid token file other accounts can read is made private and kept, and a failed check never replaces it", () => {
  const dir = mkdtempSync(join(tmpdir(), "safari-mcp-token-"));
  const quiet = console.error;
  console.error = () => {};
  try {
    const file = join(dir, "token");
    const valid = "b2".repeat(32);
    writeFileSync(file, valid);
    chmodSync(file, 0o644);
    assert.equal(tokenLoader()(file, "test"), valid, "the token is kept");
    assert.equal(statSync(file).mode & 0o777, 0o600, "the file is now private");

    // The extension was signed with this token: neither a failed stat nor a failed chmod may swap it.
    chmodSync(file, 0o644);
    const failingStat = () => { throw new Error("EIO"); };
    assert.equal(tokenLoader({ stat: failingStat })(file, "test"), valid);
    const failingChmod = () => { throw new Error("EPERM"); };
    assert.equal(tokenLoader({ chmod: failingChmod })(file, "test"), valid);
    assert.equal(readFileSync(file, "utf8"), valid, "the file still holds the same token");
  } finally {
    console.error = quiet;
    rmSync(dir, { recursive: true, force: true });
  }
});

test("/proxy-check answers only a caller with the local token, and a secondary instance sends it", () => {
  const start = server.indexOf("// GET /proxy-check");
  assert.ok(start > 0, "the /proxy-check handler was not found");
  const handler = server.slice(start, server.indexOf("return;\n    }", server.indexOf("res.end(JSON.stringify({ extensionConnected", start)));
  const gate = handler.indexOf('if (!_tokenMatches(req.headers["x-local-token"]))');
  assert.ok(gate > 0, "/proxy-check does not check the local token");
  assert.ok(gate < handler.indexOf('searchParams.get("profile")'), "the token is checked before the profile is read");
  assert.match(handler.slice(gate, gate + 200), /res\.writeHead\(403/);
  const check = server.slice(server.indexOf("async function _checkPrimaryExtension()"));
  assert.match(check.slice(0, 600), /proxy-check\?profile=\$\{profile\}`, \{[\s\S]{0,60}headers: \{ "x-local-token": PROXY_TOKEN \}/);
});

test("the derived wake capability compares only one exact fixed-length token", () => {
  const matcherSource = server.slice(
    server.indexOf("function _contentWakeTokenMatches("),
    server.indexOf("// ========== MULTI-INSTANCE")
  );
  const expected = "a".repeat(64);
  const matches = Function(
    "CONTENT_WAKE_TOKEN", "Buffer", "timingSafeEqual",
    `${matcherSource}; return _contentWakeTokenMatches;`
  )(expected, Buffer, (left, right) => left.equals(right));

  assert.equal(matches(expected), true);
  for (const value of [undefined, null, [expected], "a".repeat(63), "b" + "a".repeat(63)]) {
    assert.equal(matches(value), false);
  }
});

test("the page-bound wake poll has a separate narrow capability", () => {
  assert.match(server, /createHmac\("sha256", BRIDGE_TOKEN\)/);
  assert.match(server, /function _contentWakeTokenMatches/);
  assert.match(server, /req\.url !== "\/content-wakeup"/);
  assert.match(server, /req\.headers\["x-safari-mcp-wakeup"\]/);
  assert.match(server, /_releaseContentWakePolls\(\)/);
  assert.match(server, /requestedHeaders\[0\] !== "x-safari-mcp-wakeup"/);
  assert.ok(
    server.indexOf("_handleContentWakeRequest(req, res)") <
      server.indexOf("Forbidden: cross-origin request blocked"),
    "only the authenticated wake route may run before the extension-origin gate"
  );
  assert.match(worker, /crypto\.subtle\.sign\("HMAC"/);
  assert.match(worker, /mcpContentWakeTokenV1/);
  assert.match(content, /"X-Safari-MCP-Wakeup": _mcpContentWakeToken/);
  assert.match(content, /\/content-wakeup/);
  assert.doesNotMatch(content, /bridge-auth-token|X-Safari-MCP-Token/);
});

test("webpage-origin wake preflight is narrow and the actual poll stays authenticated", () => {
  const wakeSource = server.slice(
    server.indexOf("const _contentWakePolls = new Set()"),
    server.indexOf("try {\n  const httpServer = createServer")
  );
  let timerCallback = null;
  const harness = Function(
    "_contentWakeTokenMatches", "_isExtensionSchemeOrigin", "setTimeout", "clearTimeout",
    `${wakeSource}
     return {
       handle: _handleContentWakeRequest,
       release: _releaseContentWakePolls,
       pollCount: () => _contentWakePolls.size,
     };`
  )(
    (value) => value === "valid-wake-token",
    (origin) => /^(safari-web-extension|moz-extension|chrome-extension):\/\//.test(origin),
    (callback) => { timerCallback = callback; return 1; },
    () => { timerCallback = null; }
  );

  const exchange = (method, url, headers = {}) => {
    const closeListeners = [];
    const req = { method, url, headers, on: (event, callback) => {
      if (event === "close") closeListeners.push(callback);
    } };
    const responseHeaders = new Map();
    const res = {
      status: null,
      body: "",
      writableEnded: false,
      setHeader: (name, value) => responseHeaders.set(name.toLowerCase(), value),
      writeHead(status, extraHeaders = {}) {
        this.status = status;
        for (const [name, value] of Object.entries(extraHeaders)) {
          responseHeaders.set(name.toLowerCase(), value);
        }
      },
      end(body = "") { this.body = body; this.writableEnded = true; },
    };
    return { handled: harness.handle(req, res), res, responseHeaders, closeListeners };
  };

  const preflight = exchange("OPTIONS", "/content-wakeup", {
    origin: "https://example.test",
    "access-control-request-method": "GET",
    "access-control-request-headers": "X-Safari-MCP-Wakeup",
  });
  assert.equal(preflight.handled, true);
  assert.equal(preflight.res.status, 204);
  assert.equal(preflight.responseHeaders.get("access-control-allow-origin"), "https://example.test");
  assert.equal(preflight.responseHeaders.get("access-control-allow-methods"), "GET, OPTIONS");
  assert.equal(preflight.responseHeaders.get("access-control-allow-headers"), "X-Safari-MCP-Wakeup");
  assert.equal(preflight.responseHeaders.get("cache-control"), "no-store");

  const httpPreflight = exchange("OPTIONS", "/content-wakeup", {
    origin: "http://example.test",
    "access-control-request-method": "get",
    "access-control-request-headers": "  x-SaFaRi-McP-WaKeUp  ",
  });
  assert.equal(httpPreflight.res.status, 204);
  assert.equal(httpPreflight.responseHeaders.get("access-control-allow-origin"), "http://example.test");

  const broadPreflight = exchange("OPTIONS", "/content-wakeup", {
    origin: "https://example.test",
    "access-control-request-method": "GET",
    "access-control-request-headers": "X-Safari-MCP-Wakeup, X-Safari-MCP-Token",
  });
  assert.equal(broadPreflight.res.status, 403);
  assert.equal(broadPreflight.responseHeaders.has("access-control-allow-origin"), false);
  for (const origin of ["null", "not an origin", "https://example.test/path"]) {
    const invalidOrigin = exchange("OPTIONS", "/content-wakeup", {
      origin,
      "access-control-request-method": "GET",
      "access-control-request-headers": "X-Safari-MCP-Wakeup",
    });
    assert.equal(invalidOrigin.res.status, 403);
  }
  assert.equal(exchange("POST", "/content-wakeup", {
    origin: "https://example.test",
  }).res.status, 405);
  assert.equal(exchange("HEAD", "/content-wakeup", {
    origin: "https://example.test",
  }).res.status, 405);
  assert.equal(exchange("GET", "/content-wakeup?extra=1", {
    origin: "https://example.test",
    "x-safari-mcp-wakeup": "valid-wake-token",
  }).handled, false);

  assert.equal(exchange("GET", "/content-wakeup", {
    origin: "https://example.test",
  }).res.status, 401);
  assert.equal(exchange("GET", "/content-wakeup", {
    origin: "https://example.test",
    "x-safari-mcp-wakeup": "wrong-token",
  }).res.status, 401);

  const valid = exchange("GET", "/content-wakeup", {
    origin: "https://example.test",
    "x-safari-mcp-wakeup": "valid-wake-token",
  });
  assert.equal(valid.res.status, null, "the authenticated GET must remain a long poll");
  assert.equal(harness.pollCount(), 1);
  harness.release();
  assert.equal(valid.res.status, 204);
  assert.equal(harness.pollCount(), 0);
  assert.equal(timerCallback, null);

  assert.equal(exchange("GET", "/poll", {
    origin: "https://example.test",
    "x-safari-mcp-wakeup": "valid-wake-token",
  }).handled, false, "the wake capability must not enter command routes");
  assert.match(content, /mode: "cors"/);
  assert.match(content, /credentials: "omit"/);
  assert.match(content, /referrerPolicy: "no-referrer"/);
});
