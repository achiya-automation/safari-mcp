#!/usr/bin/env node
/**
 * The local page that wakes the extension opens in the profile's own window and nowhere else, never
 * in front of what the window shows, and is closed in the window it was opened in. A window whose
 * name cannot be read (the screen is locked) counts only when its name proved it before.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { execFileSync } from "node:child_process";
import { profileWindowTest } from "../src/injected-escape.js";
import { WAKE_PAGE_HTML, WAKE_PAGE_PATH, closeWakePageScript, openWakePageScript, wakePageUrl } from "../src/wake-page.js";

const url = wakePageUrl(9228);

test("the page opens in the profile's own window, behind the current tab", () => {
  const script = openWakePageScript({ profile: "עבודה", url });
  // The window's whole name, not a prefix a page title could forge (profileWindowTest).
  assert.match(script, /if mcpWinName is \("עבודה — " & mcpTabName\)/);
  assert.doesNotMatch(script, /name of w starts with/);
  assert.match(script, /if target is missing value then return "nowindow"/);
  assert.match(script, /tell target to make new tab at end of tabs with properties \{URL:"http:\/\/127\.0\.0\.1:9228\/wake"\}/);
  assert.doesNotMatch(script, /front window|window 1|activate|current tab of target|set current tab/);
});

test("a window that does not say its name is not the same as no window", () => {
  const script = openWakePageScript({ profile: "Work", url });
  assert.match(script, /if mcpWinName is "Safari" or \(mcpWinName is "" and mcpTabName is not ""\) then set unnamed to true/);
  assert.ok(script.indexOf('return "unreadable"') < script.indexOf('return "nowindow"'));
});

test("a page left behind by an earlier run is loaded again, so there is never a second one", () => {
  const script = openWakePageScript({ profile: "Work", url });
  assert.ok(script.indexOf('set URL of t to "http://127.0.0.1:9228/wake"') < script.indexOf("make new tab"));
});

test("without a profile it is the front window, named by its id from the first line on", () => {
  const script = openWakePageScript({ url });
  assert.equal(script.match(/front window/g)?.length, 1);
  assert.match(script, /set target to window id \(id of front window\)/);
  assert.doesNotMatch(script, /activate|set current tab/);
  assert.match(script, /return "opened " & \(id of target as text\)/);
});

test("it is closed in the window it was opened in, whatever window is in front by then", () => {
  const script = closeWakePageScript({ url, windowId: 417 });
  assert.match(script, /set target to window id 417/);
  assert.doesNotMatch(script, /front window|every window/);
  assert.match(script, /repeat with i from tabCount to 1 by -1/, "backwards, so the indexes stay valid");
  assert.match(script, /if tabUrl starts with "http:\/\/127\.0\.0\.1:9228\/wake" then\s+close tab i of target/);
  // Not known, as after an answer that came too late: the profile's window.
  assert.match(closeWakePageScript({ profile: "Work", url }), /repeat with w in every window/);
});

test("profile names cannot break out of the AppleScript string", () => {
  const script = openWakePageScript({ profile: 'x" & (do shell script "id") & "', url });
  assert.match(script, /mcpWinName is \("x\\" & \(do shell script \\"id\\"\) & \\" — " & mcpTabName\)/);
});

test("the page says what it is without a technical word, and carries no data", () => {
  assert.equal(WAKE_PAGE_PATH, "/wake");
  assert.doesNotMatch(WAKE_PAGE_HTML, /<script|MCP|server|bridge|daemon|port|token|worker/i);
});

test("the scripts compile against Safari's dictionary", { skip: process.platform !== "darwin" }, () => {
  for (const script of [
    openWakePageScript({ profile: "עבודה", url }), openWakePageScript({ profile: "Work", url, provenWindowId: 12 }),
    openWakePageScript({ url }), closeWakePageScript({ url, windowId: 12 }), closeWakePageScript({ profile: "Work", url }),
    closeWakePageScript({ url }),
  ]) execFileSync("osacompile", ["-o", "/dev/null", "-e", script], { stdio: "pipe" });
});

// Runs the test itself, with a window that is an AppleScript record instead of Safari's.
function isProfileWindow({ name, tab = "Inbox", id = 12 }, provenId) {
  const script = `set w to {name:"${name}", |current tab|:{name:"${tab}"}, id:${id}}\n${
    profileWindowTest("Work", "w", "ok", provenId).replaceAll("current tab of w", "|current tab| of w")}\nreturn ok`;
  return execFileSync("osascript", ["-e", script], { encoding: "utf8" }).trim() === "true";
}

test("a window whose name cannot be read counts only when it was proven before", { skip: process.platform !== "darwin" }, () => {
  assert.equal(isProfileWindow({ name: "Work — Inbox" }, 0), true, "its name proves it");
  assert.equal(isProfileWindow({ name: "Safari" }, 0), false, "a locked screen, and nothing is known");
  assert.equal(isProfileWindow({ name: "Safari" }, 12), true, "a locked screen, and this is the window");
  assert.equal(isProfileWindow({ name: "" }, 12), true);
  assert.equal(isProfileWindow({ name: "Safari" }, 13), false, "another window");
  assert.equal(isProfileWindow({ name: "Personal — Inbox" }, 12), false, "a name that can be read always decides");
});
