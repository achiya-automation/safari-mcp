/**
 * How often the server looks at WebKit's memory (index.js, _startMemoryMonitor): while agents work as often as
 * MCP_MEMORY_CHECK_MS says, seldom once nobody does, and never when it could do nothing about it. Every look starts a process.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const index = readFileSync(new URL("../index.js", import.meta.url), "utf8");
const between = (from, to) => {
  const start = index.indexOf(from);
  assert.ok(start >= 0 && index.indexOf(to, start) > start, `index.js has no ${from}`);
  return index.slice(start, index.indexOf(to, start));
};
const code = [
  between("const MEMORY_CHECK_INTERVAL_MS", "\n"), between("const WORK_WINDOW_MS", "\n"),
  between("function _startMemoryMonitor() {", "\n// Somebody uses the tools."), "_startMemoryMonitor();",
].join("\n");

/** The time until the next look, or undefined when there is none. */
function nextLook({ setting, tabs = 2, idleFor = 0 }) {
  let next;
  vm.runInNewContext(code, {
    process: { env: setting === undefined ? {} : { MCP_MEMORY_CHECK_MS: setting } },
    Date, _lastWorkAt: Date.now() - idleFor, _openedTabs: new Map(Array.from({ length: tabs }, (_, n) => [n, {}])),
    _memoryCheckTimer: null, _memoryCheckDueAt: 0, clearTimeout() {},
    setTimeout: (_, ms) => { next = ms; return { unref() {} }; },
  });
  return next;
}

test("while agents work it looks as often as the setting says", () => {
  assert.equal(nextLook({}), 30_000, "without a setting");
  assert.equal(nextLook({ setting: "10000" }), 10_000);
  assert.equal(nextLook({ setting: "120000" }), 120_000, "a larger number counts too");
});

test("a setting that is no number, or that would leave the Mac no rest, is not taken as it is", () => {
  for (const setting of ["often", "", "0"]) assert.equal(nextLook({ setting }), 30_000, JSON.stringify(setting));
  for (const setting of ["1", "-3"]) assert.equal(nextLook({ setting }), 5000, setting);
});

test("once nobody works it looks seldom, and never more often than the setting says", () => {
  const idleFor = 6 * 60_000;
  assert.equal(nextLook({ tabs: 2, idleFor }), 5 * 60_000);
  assert.equal(nextLook({ tabs: 2, idleFor, setting: "600000" }), 600_000);
});

test("a server that could close nothing does not look at all", () => {
  for (const idleFor of [0, 6 * 60_000]) {
    assert.equal(nextLook({ tabs: 1, idleFor }), undefined, "its last page stays");
    assert.equal(nextLook({ tabs: 0, idleFor }), undefined);
  }
});

test("the memory of all of WebKit's processes is added up from one list", () => {
  const asked = [];
  const memory = vm.runInNewContext(`${between("function _getWebKitMemoryMB() {", "\nasync function _closeOldestMCPTab")}\n_getWebKitMemoryMB`, {
    execFileSync(...call) {
      asked.push(call.slice(0, 2));
      return `  2048 /System/Library/Frameworks/WebKit.framework/Versions/A/XPCServices/com.apple.WebKit.WebContent.xpc/Contents/MacOS/com.apple.WebKit.WebContent
 10240 /System/Library/Frameworks/WebKit.framework/Versions/A/XPCServices/com.apple.WebKit.GPU.xpc/Contents/MacOS/com.apple.WebKit.GPU
 99999 /Applications/Xcode.app/Contents/MacOS/Xcode
`;
    },
  });
  assert.equal(memory(), 12);
  assert.equal(asked.length, 1);
  assert.deepEqual([...asked[0][1]], ["-axo", "rss=,comm="]);
});
