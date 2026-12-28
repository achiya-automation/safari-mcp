import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { JSDOM } from "jsdom";
import { fakeMac, freePort, serverCopy, startServer } from "./server-lab.mjs";

const index = readFileSync(new URL("../index.js", import.meta.url), "utf8");
const safari = readFileSync(new URL("../safari.js", import.meta.url), "utf8");
const background = readFileSync(new URL("../extension/background.js", import.meta.url), "utf8");

test("keepalive tab is opt-in, served by the bridge, and never created without a real window", () => {
  assert.match(index, /KEEPALIVE_TAB_ENABLED = process\.env\.SAFARI_MCP_KEEPALIVE_TAB === "1"/);
  assert.match(index, /=== "\/keepalive"\) \{\s*res\.writeHead\(200/);
  const body = index.slice(index.indexOf("async function _ensureKeepaliveTab"), index.indexOf("function _scheduleKeepaliveTab"));
  assert.match(body, /if \(!list\.length\) return;/, "a missing window must not be created by the keepalive path");
  assert.match(body, /startsWith\(KEEPALIVE_URL\)\)\) return;/, "an existing keepalive tab is reused");
  // Scheduled from both handshake completions.
  assert.equal((index.match(/_scheduleKeepaliveTab\(\);/g) || []).length, 2);
});

// The page was in Hebrew for everybody.
test("the page behind the keepalive tab is in English, and in Hebrew where Safari is", { timeout: 60_000 }, async (t) => {
  const mac = fakeMac(t);
  const port = await freePort();
  await startServer(t, mac, { port, cwd: serverCopy(t, mac), env: { SAFARI_MCP_KEEPALIVE_TAB: "1" } });
  const html = await (await fetch(`http://127.0.0.1:${port}/keepalive`)).text();
  const HEBREW = /[\u0590-\u05FF]/;
  const shown = (language) => {
    const { window } = new JSDOM(html, { runScripts: "dangerously", beforeParse: ({ navigator }) => Object.defineProperty(navigator, "language", { value: language }) });
    const { documentElement: { lang, dir }, title } = window.document;
    const words = [...window.document.querySelectorAll("h1, p")].map((element) => element.textContent);
    // The setting that turns the tab off reads the same in every language.
    assert.equal(window.document.querySelector("p code")?.textContent, "SAFARI_MCP_KEEPALIVE_TAB=0", language);
    assert.deepEqual([title, words[0], words.length], ["Safari MCP \u00b7 keepalive", "Safari MCP", 3], language);
    return { lang, dir, words: words.slice(1) };
  };
  for (const language of ["en-US", "de", "hr-HR", ""]) {
    const { lang, dir, words } = shown(language);
    assert.deepEqual([lang, dir], ["en", ""], language);
    assert.match(words[0], /^This tab keeps the extension awake .* it opens again by itself\.$/, language);
    for (const line of words) assert.doesNotMatch(line, HEBREW, language);
  }
  for (const language of ["he", "he-IL"]) {
    const { lang, dir, words } = shown(language);
    assert.deepEqual([lang, dir], ["he", "rtl"], language);
    for (const line of words) assert.match(line, HEBREW, language);
  }
  assert.doesNotMatch(index, HEBREW, "Hebrew stands in the source as escapes");
});

test("a parked profile worker gets one alarm cycle before it counts as disconnected", () => {
  const grace = Number(index.match(/const _HTTP_WORKER_PARK_GRACE_MS = (\d+) \* 1000/)?.[1]);
  assert.ok(grace >= 60 + 10, "grace must cover Safari's 1-minute alarm plus margin");
  assert.match(index, /process\.env\.SAFARI_PROFILE && Date\.now\(\) - _extensionLastPollTime <= _HTTP_WORKER_PARK_GRACE_MS\) return;/);
});

test("a receipt rotated by navigate keeps working under its old name", () => {
  const source = index.slice(index.indexOf("const _receiptAliases"), index.indexOf("// A caller-supplied receipt is the documented way"));
  const ctx = {};
  const fn = new Function(`${source}; return { _aliasReceipt, _receiptToken };`);
  const { _aliasReceipt, _receiptToken } = fn.call(ctx);
  const a = "a".repeat(36), b = "b".repeat(36), c = "c".repeat(36);
  _aliasReceipt(a, b); _aliasReceipt(b, c);
  assert.equal(_receiptToken(a), c);
  assert.equal(_receiptToken(c), c);
  assert.equal(_receiptToken("short"), "");
  assert.match(index, /_aliasReceipt\(_receiptToken\(usedReceipt\), fresh\.receipt\);/);
});

test("evicting a session's oldest tab is reported in the new_tab result", () => {
  const body = index.slice(index.indexOf('"safari_new_tab",'), index.indexOf('"safari_close_tab",'));
  // What the report says is pinned behaviourally in tab-cap-eviction.test.mjs.
  assert.match(body, /const evicted = await _evictOldestTab\(mySession\);/);
  assert.match(body, /\{ \.\.\.safeResult, \.\.\._evictionReport\(evicted, safeResult\.note\) \}/);
});

test("the profile-window opener is opt-in, waits for established absence, and is rate-limited", () => {
  const body = safari.slice(safari.indexOf("function _maybeOpenProfileWindow"), safari.indexOf("// Background verification"));
  assert.match(body, /if \(!OPEN_WINDOW_CMD \|\| !SAFARI_PROFILE \|\| _profileMisses < 3\) return;/);
  assert.match(body, /now - _lastOpenWindowAttempt < 120000/);
  assert.match(safari, /_profileMisses\+\+;\s*_maybeOpenProfileWindow\(\);/);
  assert.match(body, /execFileAsync\("\/usr\/bin\/open", \["-g", "-a", "Safari"\]\)/, "Safari is launched in the background, never hidden, before the menu press");
});

test("a content-script ping makes a backed-off worker retry the bridge at once", () => {
  const handler = background.slice(background.indexOf('msg?.action === "mcpContentKeepalivePingV1"'), background.indexOf('msg.action === "setEnabled"'));
  assert.match(handler, /_pinged\(\)/);
  const pinged = background.slice(background.indexOf("async function _pinged("), background.indexOf("const _CONTENT_KEEPALIVE_PORT_NAME"));
  // Not in a profile that no agent works in: what its person reads there wakes nothing.
  assert.match(pinged, /if \([^\n]*_role === "idle" \|\| !_wantsConnection\(\)\) return;[\s\S]*clearTimeout\(_reconnectTimer\)[\s\S]*connect\(\);/);
});
