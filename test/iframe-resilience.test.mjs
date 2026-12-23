#!/usr/bin/env node
/**
 * Regression coverage for cross-origin iframe reads/actions and extension reloads.
 *
 * PartnerStack renders its application modal in a child frame.  The old snapshot and
 * get_element paths inspected only the top document, then index.js mislabeled the
 * resulting `Element not found` as an extension disconnect.  The all-frame helpers
 * were also unbounded, so one heavy child frame could consume the whole command
 * deadline.  These source-contract tests keep those paths aligned with the shipped
 * WebExtension implementation.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";

const index = readFileSync(new URL("../index.js", import.meta.url), "utf8");
const background = readFileSync(new URL("../extension/background.js", import.meta.url), "utf8");
const hand = readFileSync(new URL("../extension/hand.js", import.meta.url), "utf8");

function commandCase(name, nextName) {
  const start = background.indexOf(`case "${name}":`);
  const end = background.indexOf(`case "${nextName}":`, start);
  assert.ok(start >= 0 && end > start, `${name} command case should exist`);
  return background.slice(start, end);
}

test("snapshot emits unique, actionable refs from every frame", () => {
  const source = commandCase("snapshot", "double_click");
  assert.match(source, /execTextAcrossFrames/);
  assert.match(source, /__mcpFrameRefNamespace/);
  assert.match(source, /window !== top/);
  assert.doesNotMatch(source, /return await execInTab\(/);
  const escapeAt = source.indexOf("const esc =");
  const walkAt = source.indexOf("function walk(");
  assert.ok(escapeAt >= 0 && escapeAt < walkAt, "frame URL escaping must be in the injected function scope, not nested inside walk()");
  assert.match(source, /frameUrl\.origin \+ frameUrl\.pathname/);
  assert.doesNotMatch(source, /location\.href\.substring/);
});

test("get_element and wait_for inspect child frames", () => {
  const getElement = commandCase("get_element", "query_all");
  assert.match(getElement, /execInAllFrames/);

  const waitFor = commandCase("wait_for", "hover");
  assert.match(waitFor, /execInAllFrames/);
  assert.match(waitFor, /const left = deadline - Date\.now\(\);\s*if \(left <= 0\) break;/);
});

test("a snapshot ref can be clicked inside a child frame", () => {
  assert.match(commandCase("click", "click_and_read"), /await _byHand\(tabId, "click", \{ selector, text, x, y, ref \}\)/);
  assert.match(
    background,
    /execInFirstMatchingFrameMutating\(mcpHand, \[\{ \.\.\.it, probe: true \}\], mcpHand, \[it\], tabId\)/,
    "probe and dispatch must be the same resolver, so they agree on the element"
  );
  // What it does there: test/hand-find.test.mjs.
  assert.match(hand, /data-mcp-ref/);
  assert.match(hand, /window\.__mcpGetShadowRoot \|\| \(\(host\) => host\.shadowRoot\)/, "open roots everywhere, closed roots from MAIN");
  assert.match(hand, /root\.mode === "closed"\) return "MAIN"/, "a closed-root match must name the only world that can click it");
});

test("mutating iframe fallbacks target one proven frame and never auto-retry", () => {
  for (const [name, nextName] of [["click", "click_and_read"], ["fill", "type_text"]]) assert.match(commandCase(name, nextName), /_byHand\(/);
  assert.match(commandCase("type_text", "press_key"), /execInFirstMatchingFrameMutating/);

  const start = background.indexOf("async function execInFirstMatchingFrameMutating(");
  const end = background.indexOf("function _popupClickFrameAction(", start);
  assert.ok(start >= 0 && end > start, "single-frame mutating executor should exist");
  const source = background.slice(start, end);
  assert.match(source, /_executeAllFrames\(matchFunc/);
  assert.match(source, /frameIds: \[match\.frameId\]/);
  assert.match(source, /world: match\.result === "MAIN" \? "MAIN" : "ISOLATED"/, "MAIN only when the probe proved a closed shadow root");
  assert.match(source, /refusing automatic retry/);
  assert.equal(
    (source.match(/browser\.scripting\.executeScript/g) || []).length,
    1,
    "the mutating dispatch must occur exactly once"
  );
});

test("type_text does not type into a top-frame field when an iframe ref is missing there", () => {
  const source = background.slice(background.indexOf("function _typeText("), background.indexOf("function _fillMedium("));
  assert.match(source, /if \(!at\) return "Element not found: " \+ selector/);
  assert.match(source, /let at = selector \? inside\(document\) : held\(\)/, "a named field that is not here is never the focused one");
  assert.match(source, /window\.__mcpGetShadowRoot \|\| \(\(host\) => host\.shadowRoot\)/, "open roots everywhere, closed roots from MAIN");
  // The frames are asked with the function that types, so both agree on the field: test/type-text-frame-focus.test.mjs.
  assert.match(commandCase("type_text", "press_key"), /Element not found/);
});

test("all-frame injection has a deadline and MAIN-to-ISOLATED fallback", () => {
  const start = background.indexOf("async function _runInFrames(");
  const end = background.indexOf("async function waitForTabLoad(", start);
  assert.ok(start >= 0 && end > start, "shared all-frame executor should exist");
  const source = background.slice(start, end);
  assert.match(source, /_withInjectionDeadline/);
  assert.match(source, /_runInFrames\(target, "MAIN", func, args\)/);
  assert.match(source, /_runInFrames\(target, "ISOLATED", func, args\)/);
  assert.match(source, /async function _executeAllFrames\([\s\S]*_executeInFrames\(\{ tabId: id, allFrames: true \}, func, args\)/);

  for (const helper of ["execInAllFrames", "execAcrossFrames", "execTextAcrossFrames"]) {
    assert.match(source, new RegExp(`async function ${helper}\\(`));
    assert.match(source, new RegExp(`${helper}[\\s\\S]*_executeAllFrames`));
  }
});

test("background page text falls back when WebKit innerText is empty", () => {
  const readPage = commandCase("read_page", "get_source");
  assert.match(readPage, /if \(!payload\.selector\) return await _textOf\(/);
  assert.match(background, /function _pageText\([^]*?document\.body\?\.innerText \|\| document\.body\?\.textContent \|\| ""/);
  assert.match(readPage, /frameResult !== null && frameResult !== undefined/);
});

test("fill can use a snapshot ref inside an iframe shadow root", () => {
  // How it finds the field there: test/hand-find.test.mjs.
  assert.match(commandCase("fill", "type_text"), /await _byHand\(tabId, "fill", \{ selector, ref, value \}\)/);
});

test("a semantic element miss is not reported as an unavailable profile extension", () => {
  const routing = index.slice(
    index.indexOf("async function extensionOrFallback("),
    index.indexOf("// Read version from package.json")
  );
  assert.match(routing, /const isElementMiss/);
  assert.match(routing, /isElementMiss && \(_preferAppleScript \|\| await safari\.appleScriptJSAllowed\(\) === false\)/);
  assert.match(routing, /semantic miss/);
  assert.match(routing, /usedExtension = true/);
});

test("reload waits for a newer verified extension generation", () => {
  assert.match(index, /let _extensionConnectionGeneration = 0/);
  assert.match(index, /async function _waitForExtensionGeneration\(/);
  const connectRoute = index.slice(
    index.indexOf('req.method === "POST" && req.url.startsWith("/connect")'),
    index.indexOf('req.method === "POST" && req.url === "/heartbeat"')
  );
  assert.match(connectRoute, /if \(!process\.env\.SAFARI_PROFILE\) \{[\s\S]*_extensionConnectionGeneration \+= 1/);

  const proxy = index.slice(
    index.indexOf('if (req.method === "POST" && req.url === "/proxy-command")'),
    index.indexOf("res.writeHead(404)")
  );
  assert.match(proxy, /type === "reload_extension"/);
  assert.match(proxy, /_waitForExtensionGeneration/);
  assert.ok(
    proxy.indexOf("await sendToExtension(type, commandPayload, timeout)") < proxy.indexOf("const reloadGeneration = _extensionConnectionGeneration"),
    "proxy reload baseline must be captured after the old worker replies"
  );

  const tool = index.slice(
    index.indexOf('"safari_reload_extension"'),
    index.indexOf('"safari_new_tab"')
  );
  assert.match(tool, /_waitForExtensionGeneration/);
  assert.ok(
    tool.indexOf("await extensionOrFallback(") < tool.indexOf("const reloadGeneration = _extensionConnectionGeneration"),
    "direct reload baseline must be captured after the old worker replies"
  );
});

test("cross-frame query_all matches carry the coordinate caveat to the caller", () => {
  const start = background.indexOf('case "query_all":');
  assert.ok(start >= 0, "query_all command case should exist");
  const source = background.slice(start, background.indexOf("default:", start));

  // A child frame reports x/y in its own viewport while safari_click takes page
  // coordinates, so the all-frames fallback must mark the payload rather than leave the
  // caveat in a source comment no agent ever reads.
  assert.match(source, /frameRelative: true/);
  assert.match(source, /frame: location\.href/);
  assert.doesNotMatch(source, /return frameResult \|\| mainResult/);

  assert.match(index, /"frameRelative":true/);
  assert.ok(
    index.includes("relative to that frame") && index.includes("safari_snapshot ref"),
    "safari_query_all must tell the caller the cross-frame coordinates are not page coordinates"
  );
});
