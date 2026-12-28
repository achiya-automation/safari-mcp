#!/usr/bin/env node
/**
 * Injection-safety tests for the escaping helpers — the security-critical boundary where
 * agent-supplied selectors/text/keys become embedded JS (single-quoted) or AppleScript
 * (double-quoted) string literals. A breakout here = arbitrary code execution in the page
 * or in AppleScript. We prove containment by building the real literal shape, evaluating it,
 * and asserting (a) it parses, (b) no injected statement runs, (c) the payload round-trips.
 *
 * Run:  node --test test/injection-safety.test.mjs
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { timingSafeEqual } from "node:crypto";
import { escJsSingleQuote, escAppleScriptString, refSelector } from "../safari.js";
import { profileWindowTest } from "../src/injected-escape.js";

// Quote/backslash breakout vectors (the real JS-injection risk). Raw newlines are NOT here:
// they can't execute code (just truncate the literal) and are flattened to spaces by runJS
// before the script is ever sent — escJsSingleQuote only owns the quote/backslash vector.
const JS_BREAKOUT = [
  "'; globalThis.__PWNED = true; '",
  "') ; globalThis.__PWNED = true ; ('",
  "\\'); globalThis.__PWNED = true; ('",
  "back\\slash",
  '"double" quotes are fine inside single',
  "}); globalThis.__PWNED = true; ({",
  "normal-selector #id .class[attr='v']",
];

test("escJsSingleQuote: breakout payloads stay contained as a string literal", () => {
  for (const payload of JS_BREAKOUT) {
    globalThis.__PWNED = false;
    const built = `var sel = '${escJsSingleQuote(payload)}'; return sel;`;
    let fn;
    assert.doesNotThrow(() => { fn = new Function(built); }, `must parse as valid JS: ${JSON.stringify(payload)}`);
    const out = fn();
    assert.equal(globalThis.__PWNED, false, `payload must NOT execute: ${JSON.stringify(payload)}`);
    assert.equal(out, payload, `payload must round-trip as data: ${JSON.stringify(payload)}`);
  }
  delete globalThis.__PWNED;
});

test("escJsSingleQuote: embedded in a realistic querySelector IIFE — no injected statements run", () => {
  const payload = "#x'); globalThis.__PWNED = true; (function(){return document.querySelector('";
  globalThis.__PWNED = false;
  const stubDoc = { querySelector: () => null };
  const iife = `(function(){ var el = null; try { el = document.querySelector('${escJsSingleQuote(payload)}'); } catch(e){} return 'ok'; })()`;
  let r;
  assert.doesNotThrow(() => { r = new Function("document", "return " + iife)(stubDoc); });
  assert.equal(globalThis.__PWNED, false);
  assert.equal(r, "ok");
  delete globalThis.__PWNED;
});

test("escAppleScriptString: strips CR/LF (injection guard) and escapes quotes + backslashes", () => {
  const out = escAppleScriptString('he said "hi"\nthen \\ left\r\n');
  assert.ok(!/[\r\n]/.test(out), "CR/LF must be stripped (a raw newline would close the AppleScript string)");
  assert.ok(out.includes('\\"'), "double-quotes must be backslash-escaped");
  assert.ok(out.includes("\\\\"), "backslashes must be escaped");
  // Embedded in a double-quoted AppleScript literal, every quote is escaped → no unbalanced quote.
  const unescapedQuotes = (out.match(/(^|[^\\])"/g) || []).length;
  assert.equal(unescapedQuotes, 0, "no unescaped double-quote may remain");
});

// A quote-only escape lets a value with `\` before a quote close the literal and run the
// rest as page JS (safari_network_details `filter`, reported privately 2026-10-09; 16 more
// call sites had the same recipe). Hand-rolled escapes must escape backslashes first.
test("safari.js: no single-quote escape skips the backslash escape", () => {
  const src = readFileSync(new URL("../safari.js", import.meta.url), "utf8");
  const bad = [];
  for (const m of src.matchAll(/\.replace\(\/'\/g, "\\\\'"\)/g)) {
    const before = src.slice(Math.max(0, m.index - 40), m.index);
    if (!/\.replace\(\/\\\\\/g, (["'])\\\\\\\\\1\)\s*$/.test(before)) bad.push(src.slice(0, m.index).split("\n").length);
  }
  assert.deepEqual(bad, [], `quote-only escape at safari.js line(s) ${bad.join(", ")}: use escJsSingleQuote`);
});

// ========== /proxy-command local-token gate ==========
// The token is the only thing stopping an unrelated local process (a malicious npm
// postinstall, say) from driving the browser through the bridge. It is compared on
// every request, so the comparison itself is part of the boundary: a short-circuiting
// `!==` turns reply latency into a byte-at-a-time oracle for the token.
// _tokenMatches is module-private in index.js (importing it would boot a server), so we
// lift the real source and run it against a stand-in token.
const indexSrc = readFileSync(new URL("../index.js", import.meta.url), "utf8");

function loadTokenMatcher(token) {
  const start = indexSrc.indexOf("function _tokenMatches(");
  assert.ok(start !== -1, "_tokenMatches must exist in index.js");
  const end = indexSrc.indexOf("\n}", start) + 2;
  const body = indexSrc.slice(start, end);
  return new Function("PROXY_TOKEN", "timingSafeEqual", "Buffer", "_HEX_TOKEN", `${body}; return _tokenMatches;`)(
    token, timingSafeEqual, Buffer, /^[0-9a-f]{64}$/,
  );
}

test("an empty or malformed proxy token never matches, not even an empty header", () => {
  // An empty ~/.safari-mcp-proxy-token used to make PROXY_TOKEN "", and timingSafeEqual of two
  // empty buffers is true, so `x-local-token:` with no value opened /proxy-command.
  assert.equal(loadTokenMatcher("")(""), false);
  assert.equal(loadTokenMatcher("short")("short"), false);
  assert.equal(loadTokenMatcher("A".repeat(64))("A".repeat(64)), false, "uppercase is not the format the file holds");
  assert.match(indexSrc, /const PROXY_TOKEN = _loadOrCreateToken\(PROXY_TOKEN_FILE, "proxy"\)/, "the proxy token is loaded like the bridge token");
});

test("the /proxy-command gate compares the token in constant time", () => {
  const gate = indexSrc.slice(
    indexSrc.indexOf('req.url === "/proxy-command"'),
    indexSrc.indexOf('req.url === "/proxy-command"') + 400,
  );
  assert.ok(
    !/x-local-token"\]\s*!==/.test(gate),
    "the gate must not short-circuit on !== — that leaks the matching prefix length",
  );
  assert.ok(gate.includes("_tokenMatches("), "the gate must route through the constant-time comparator");
  assert.ok(
    /timingSafeEqual\(a, b\)/.test(indexSrc),
    "_tokenMatches must use crypto.timingSafeEqual, not a byte loop",
  );
});

test("_tokenMatches accepts only the exact token and fails closed on non-strings", () => {
  const TOKEN = "a".repeat(63) + "b"; // 64 hex chars, same shape as randomBytes(32).toString("hex")
  const matches = loadTokenMatcher(TOKEN);

  assert.equal(matches(TOKEN), true, "the exact token must be accepted");

  // Near-misses: right length, wrong content — including a full-length matching prefix.
  assert.equal(matches("a".repeat(64)), false, "a 63-byte matching prefix must still be rejected");
  assert.equal(matches("b".repeat(64)), false);
  assert.equal(matches(TOKEN.slice(0, 63) + "c"), false, "a one-byte difference must be rejected");

  // Length mismatches must be rejected, not thrown — timingSafeEqual throws on unequal
  // lengths, so an unguarded call would 500 instead of 403 and take the server path with it.
  for (const bad of ["", TOKEN.slice(0, 32), TOKEN + "a"]) {
    assert.doesNotThrow(() => matches(bad));
    assert.equal(matches(bad), false, `wrong-length token ${JSON.stringify(bad.slice(0, 8))}… must be rejected`);
  }

  // A header sent twice arrives as an array; absent arrives as undefined. Both fail closed.
  for (const bad of [undefined, null, [TOKEN], [TOKEN, TOKEN], 0, {}, Buffer.from(TOKEN)]) {
    assert.doesNotThrow(() => matches(bad));
    assert.equal(matches(bad), false, `non-string ${Object.prototype.toString.call(bad)} must be rejected`);
  }
});

test("the WebSocket bridge rejects web-page and originless clients by default", () => {
  const start = indexSrc.indexOf("function _isExtensionSchemeOrigin(");
  const end = indexSrc.indexOf("\n// Bearer receipts", start);
  assert.ok(start >= 0 && end > start, "extension-origin helper must exist");
  const source = indexSrc.slice(start, end);
  const allowed = Function(`${source}; return _isExtensionSchemeOrigin;`)();

  assert.equal(allowed("safari-web-extension://ABC123"), true);
  assert.equal(allowed("moz-extension://12345678-abcd"), true);
  assert.equal(allowed("chrome-extension://abcdefghijklmnop"), true);
  assert.equal(allowed("https://evil.example"), false);
  assert.equal(allowed("http://127.0.0.1:9223"), false);
  assert.equal(allowed(""), false);

  const wsBlock = indexSrc.slice(
    indexSrc.indexOf("wss = new WebSocketServer"),
    indexSrc.indexOf('wss.on("error"')
  );
  assert.ok(wsBlock.includes("verifyClient"), "WebSocket upgrade must authenticate its Origin");
  assert.ok(wsBlock.includes("_isAllowedWebSocketOrigin(origin)"), "WebSocket must require an exact allowlisted origin");
  assert.ok(indexSrc.includes("_allowedWebSocketOrigins.has"), "an extension-scheme prefix alone is not authority");
  assert.ok(indexSrc.includes("SAFARI_MCP_WS_ORIGINS"), "trusted extension IDs must be configured explicitly");
});

test("refSelector takes only a snapshot ref, so a ref cannot carry a selector or a script", () => {
  assert.equal(refSelector("164_21"), '[data-mcp-ref="164_21"]');
  assert.equal(refSelector(" r-9 "), '[data-mcp-ref="r-9"]');
  for (const bad of ['1"], body', "x'); globalThis.__PWNED = true; ('", "a b", "", "x".repeat(65), undefined]) {
    assert.throws(() => refSelector(bad), /Not a snapshot ref/, String(bad));
  }
});

test("AppleScript strings from the profile name, a tracked tab's URL and an upload path are escaped whole", () => {
  const safariSrc = readFileSync(new URL("../safari.js", import.meta.url), "utf8");
  // The profile window is found through profileWindowTest, which escapes the name itself.
  assert.equal((safariSrc.match(/profileWindowTest\(SAFARI_PROFILE, "w", "isProfileWindow"/g) || []).length, 2);
  assert.doesNotMatch(safariSrc, /name of w starts with/);
  const script = profileWindowTest('Work\\" & (do shell script "x") & "', "w", "ok");
  assert.ok(script.includes('"Work\\\\\\" & (do shell script \\"x\\") & \\" — "'), script);
  for (const site of [
    /const safeUrl = escAppleScriptString\(_st\(\)\.activeTabURL\)/,
    /const domain = escAppleScriptString\(_st\(\)\.activeTabURL/,
    /const pathEsc = escAppleScriptString\(absPath\)/,
  ]) assert.match(safariSrc, site);
  // These escaped only the quote: a value ending in a backslash ate the closing quote.
  assert.doesNotMatch(safariSrc, /SAFARI_PROFILE\.replace\(\/"\/g/);
  assert.doesNotMatch(safariSrc, /activeTabURL\.replace\(\/"\/g/);
  assert.equal(escAppleScriptString('Work\\'), 'Work\\\\');
  assert.equal(escAppleScriptString('a"b\nc'), 'a\\"bc');
});
