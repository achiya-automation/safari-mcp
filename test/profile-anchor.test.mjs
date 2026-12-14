#!/usr/bin/env node
/**
 * A profile whose only window shows Favorites has no page its extension worker can stamp
 * a nonce on, so the worker could never prove its profile (14.12.26: «מחקר אנונימי» lost
 * its bridge for two weeks). The host now opens its own local page in that window only.
 */
import assert from "node:assert";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import {
  ANCHOR_PATH, ANCHOR_RETRY_MS, anchorUrl, shouldOpenAnchor, openAnchorScript, closeAnchorScript,
} from "../profile-anchor.js";

const index = readFileSync(new URL("../index.js", import.meta.url), "utf8");

test("the anchor opens only for an unverified named profile on the extension host, rate-limited", () => {
  const base = { profile: "מחקר אנונימי", verified: false, isExtensionHost: true, now: 1_000_000, lastAttemptAt: 0 };
  assert.equal(shouldOpenAnchor(base), true);
  assert.equal(shouldOpenAnchor({ ...base, profile: "" }), false, "unscoped hosts never need it");
  assert.equal(shouldOpenAnchor({ ...base, verified: true }), false);
  assert.equal(shouldOpenAnchor({ ...base, isExtensionHost: false }), false);
  assert.equal(shouldOpenAnchor({ ...base, lastAttemptAt: base.now - 1000 }), false);
  assert.equal(shouldOpenAnchor({ ...base, lastAttemptAt: base.now - ANCHOR_RETRY_MS }), true);
});

test("the open script targets only the profile's own window and leaves a window with a web page alone", () => {
  const script = openAnchorScript("מחקר אנונימי", anchorUrl(9228));
  // The window's whole name, not a prefix a page title could forge (profileWindowTest).
  assert.match(script, /if mcpWinName is \("מחקר אנונימי — " & mcpTabName\)/);
  assert.match(script, /if isProfileWindow then/);
  assert.doesNotMatch(script, /name of w starts with/);
  // A page the worker can already stamp wins: the anchor is only for Favorites-only windows.
  assert.ok(script.indexOf('return "has-page"') < script.indexOf("make new tab"));
  assert.match(script, /tell w to make new tab at end of tabs with properties \{URL:"http:\/\/127\.0\.0\.1:9228\/profile-anchor"\}/);
  assert.doesNotMatch(script, /front window|window 1|activate|set current tab/);
});

test("profile names cannot break out of the AppleScript string", () => {
  const script = openAnchorScript('x" & (do shell script "id") & "', anchorUrl(9228));
  assert.match(script, /mcpWinName is \("x\\" & \(do shell script \\"id\\"\) & \\" — " & mcpTabName\)/);
});

test("the close script removes only anchor tabs, walking backwards so indexes stay valid", () => {
  const script = closeAnchorScript("מחקר אנונימי", anchorUrl(9228));
  assert.match(script, /repeat with i from \(count of tabs of w\) to 1 by -1/);
  assert.match(script, /if tabUrl starts with "http:\/\/127\.0\.0\.1:9228\/profile-anchor" then/);
});

test("both scripts compile against Safari's dictionary", { skip: process.platform !== "darwin" }, () => {
  for (const script of [openAnchorScript("עבודה", anchorUrl(9232)), closeAnchorScript("עבודה", anchorUrl(9232))]) {
    execFileSync("osacompile", ["-o", "/dev/null", "-e", script], { stdio: "pipe" });
  }
});

test("the host schedules the anchor for unverified workers, closes it on verification and serves the page", () => {
  const note = index.slice(index.indexOf("function _noteUnverifiedWorker("), index.indexOf("function _logProfileVerdict("));
  assert.match(note, /_scheduleProfileAnchor\(\)/);
  const verified = index.slice(index.indexOf('req.url === "/extension-verified") {'), index.indexOf("// POST /verify-profile"));
  assert.match(verified, /_profileExtensionVerified = true;[\s\S]*_closeProfileAnchor\(\)/);
  // Served before the token gate: it is a page Safari navigates to, carrying no data.
  const route = index.indexOf("=== ANCHOR_PATH)");
  assert.ok(route > 0 && route < index.indexOf("const extensionBridgeEndpoint ="));
  assert.equal(ANCHOR_PATH, "/profile-anchor");
});
