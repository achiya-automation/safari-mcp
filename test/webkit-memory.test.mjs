/**
 * The memory guard ran `ps -p <every WebKit pid>` every 30 seconds in every instance. On macOS
 * that form is over ten times slower than listing all processes, so a few dozen instances kept
 * a Mac busy.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { webkitMemoryMB } from "../webkit-memory.js";

function measure(outputs) {
  const calls = [];
  const mb = webkitMemoryMB((file, args) => {
    calls.push([file, ...args]);
    if (outputs[file] instanceof Error) throw outputs[file];
    return outputs[file];
  });
  return { mb, calls };
}

test("adds up only the WebKit processes, whatever the column padding", () => {
  const { mb } = measure({
    pgrep: "101\n2202\n",
    ps: "    1  99999\n  101   1024\n 2202 204800\n22020  50000\n",
  });
  assert.equal(mb, (1024 + 204800) / 1024);
});

test("never hands ps a pid list", () => {
  const { calls } = measure({ pgrep: "101\n2202\n", ps: "101 1024\n" });
  const ps = calls.filter(([file]) => file === "ps");
  assert.equal(ps.length, 1);
  assert.ok(!ps[0].includes("-p"));
});

test("a process that ended between pgrep and ps counts as nothing", () => {
  assert.equal(measure({ pgrep: "101\n102\n", ps: "101 2048\n" }).mb, 2);
});

test("no WebKit process, or a failing command, reads as 0", () => {
  assert.equal(measure({ pgrep: new Error("exit 1"), ps: "101 1024\n" }).mb, 0);
  assert.equal(measure({ pgrep: "101\n", ps: new Error("boom") }).mb, 0);
});

test("an instance with nothing to close does not measure", () => {
  const source = readFileSync(new URL("../index.js", import.meta.url), "utf8");
  const monitor = source.slice(source.indexOf("function _startMemoryMonitor()"));
  const skip = monitor.indexOf("if (_openedTabs.size <= 1) return;");
  assert.ok(skip > 0 && skip < monitor.indexOf("webkitMemoryMB()"));
});
