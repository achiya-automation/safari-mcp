#!/usr/bin/env node
/**
 * On a locked screen the capture is never sent. captureVisibleTab of a tab Safari has not
 * painted since the lock does not settle, and while it hangs the extension answers no one:
 * on 15.12.26 a screenshot of a background tab timed out after 30 s, and every call on that
 * profile kept timing out for 3 more minutes, until the tab was closed. The fallback that
 * draws the page only ran once the capture had failed, which this capture never did.
 *
 * These tests run the real extensionOrFallback against a fake extension and a fake lock.
 *
 * Run:  node --test test/locked-shot-no-capture.test.mjs
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import "./no-pause.mjs";

const INDEX = readFileSync(new URL("../index.js", import.meta.url), "utf8");
const begin = INDEX.indexOf("async function extensionOrFallback(");
const SOURCE = INDEX.slice(begin, INDEX.indexOf("\n}\n", begin) + 2);

function harness({ profile = true, locked = true, capture = "CAPTURED", draw = async () => "DRAWN", fallback } = {}) {
  const sent = [];
  const drawn = [];
  const fellBack = [];
  const env = {
    _refuseUnnamedTab() {},
    _assertTabOwnership() {},
    _addOwnedURL() {},
    _preferAppleScript: profile,
    _extensionConnected: true,
    _profileExtensionVerified: true,
    _untilExtensionIsBack: async () => {},
    _onlyReads: () => true,
    safari: {
      saveFrontmostApp: async () => null,
      setFocusGuard() {},
      isScreenLocked: async () => locked,
      restoreFocusIfStolen: async () => {},
    },
    _getActiveReceipt: () => "rcpt_active",
    _UNTARGETED_COMMANDS: new Set(["list_tabs", "new_tab"]),
    _isExtensionHost: false,
    _prepareReloadHttpWorkerHandoff: () => null,
    _cancelReloadHttpWorkerHandoff() {},
    _receiptToken: (value) => (typeof value === "string" ? value : ""),
    SESSION_ID: "S",
    currentSessionId: () => "c",
    _commandTimeouts: { screenshot: 30000, screenshot_element: 30000, evaluate: 30000 },
    sendToExtension: async (type, payload) => {
      sent.push({ type, payload });
      if (type === "evaluate") return "EVALUATED";
      return typeof capture === "function" ? capture() : capture;
    },
    _nullMeansFailure: new Set(["screenshot", "screenshot_element"]),
  };
  const extensionOrFallback = new Function(...Object.keys(env), `${SOURCE}\nreturn extensionOrFallback;`)(...Object.values(env));
  const options = {
    drawInPage: async (payload) => {
      drawn.push(payload);
      return draw(payload);
    },
  };
  const appleScript = fallback || (async () => {
    fellBack.push(true);
    return "APPLESCRIPT";
  });
  return { extensionOrFallback, options, appleScript, sent, drawn, fellBack };
}

const quiet = async (fn) => {
  const original = console.error;
  console.error = () => {};
  try {
    return await fn();
  } finally {
    console.error = original;
  }
};

test("a profile session on a locked screen draws the page and sends no capture", async () => {
  const h = harness();
  const result = await quiet(() => h.extensionOrFallback("screenshot", { fullPage: true, receipt: "rcpt_named" }, h.appleScript, h.options));
  assert.equal(result, "DRAWN");
  assert.deepEqual(h.sent.map((c) => c.type), [], "no command reached the extension's capture");
  assert.equal(h.drawn.length, 1);
  assert.equal(h.drawn[0].receipt, "rcpt_named", "the drawing is pinned to the tab the call named");
  assert.equal(h.drawn[0].sessionId, "S:c");
  assert.equal(h.fellBack.length, 0);
});

test("screenshot_element on a locked screen draws as well", async () => {
  const h = harness();
  const result = await quiet(() => h.extensionOrFallback("screenshot_element", { selector: "#t" }, h.appleScript, h.options));
  assert.equal(result, "DRAWN");
  assert.equal(h.sent.length, 0);
  assert.equal(h.drawn[0].receipt, "rcpt_active", "without a named receipt, the session's current tab");
});

test("an unlocked screen still captures, and does not draw", async () => {
  const h = harness({ locked: false });
  const result = await quiet(() => h.extensionOrFallback("screenshot", { fullPage: false }, h.appleScript, h.options));
  assert.equal(result, "CAPTURED");
  assert.deepEqual(h.sent.map((c) => c.type), ["screenshot"]);
  assert.equal(h.drawn.length, 0);
});

test("an unlocked capture that is refused still falls back to drawing in a profile", async () => {
  const h = harness({ locked: false, capture: "__SCREENSHOT_PERMISSION_DENIED__" });
  const result = await quiet(() => h.extensionOrFallback("screenshot", {}, h.appleScript, h.options));
  assert.equal(result, "DRAWN");
  assert.deepEqual(h.sent.map((c) => c.type), ["screenshot"]);
  assert.equal(h.drawn.length, 1);
});

test("a drawing that fails in a profile gives its own reason and never captures", async () => {
  const h = harness({ draw: async () => { throw new Error("the page did not finish drawing"); } });
  await assert.rejects(
    quiet(() => h.extensionOrFallback("screenshot", {}, h.appleScript, h.options)),
    (err) => {
      assert.equal(err.message, "the page did not finish drawing");
      return true;
    },
  );
  assert.equal(h.sent.length, 0, "no capture after the failed drawing");
  assert.equal(h.fellBack.length, 0, "a profile session never reaches AppleScript");
});

test("without a profile a failed drawing goes to AppleScript, not to the capture", async () => {
  const h = harness({ profile: false, draw: async () => { throw new Error("evaluate refused"); } });
  const result = await quiet(() => h.extensionOrFallback("screenshot", {}, h.appleScript, h.options));
  assert.equal(result, "APPLESCRIPT");
  assert.equal(h.sent.length, 0);
  assert.equal(h.fellBack.length, 1);
});

test("commands without a drawing never ask whether the screen is locked", async () => {
  // The lock probe is an ioreg call: only the two screenshot tools pay for it.
  let asked = 0;
  const probeOptions = { drawInPage: undefined };
  const env = {
    _refuseUnnamedTab() {}, _assertTabOwnership() {}, _addOwnedURL() {},
    _preferAppleScript: true, _extensionConnected: true, _profileExtensionVerified: true,
    _untilExtensionIsBack: async () => {}, _onlyReads: () => true,
    safari: {
      saveFrontmostApp: async () => null, setFocusGuard() {}, restoreFocusIfStolen: async () => {},
      isScreenLocked: async () => { asked++; return true; },
    },
    _getActiveReceipt: () => "", _UNTARGETED_COMMANDS: new Set(), _isExtensionHost: false,
    _prepareReloadHttpWorkerHandoff: () => null, _cancelReloadHttpWorkerHandoff() {},
    _receiptToken: () => "", SESSION_ID: "S", currentSessionId: () => "c", _commandTimeouts: {},
    sendToExtension: async () => "OK", _nullMeansFailure: new Set(), _pageRefusedScripts: () => false,
  };
  const run = new Function(...Object.keys(env), `${SOURCE}\nreturn extensionOrFallback;`)(...Object.values(env));
  assert.equal(await quiet(() => run("evaluate", { script: "1" }, async () => "AS")), "OK");
  assert.equal(await quiet(() => run("screenshot", {}, async () => "AS", probeOptions)), "OK");
  assert.equal(asked, 0);
});
