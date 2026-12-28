#!/usr/bin/env node
/**
 * #143: the daemon names the browser session.
 *
 * A tab receipt is valid for one browser session. The extension named that session itself,
 * with a value kept in `storage.session`, and Safari gives every worker instance its own
 * `storage.session`: the value rotated with each worker succession, and the next tab removal
 * rewrote the shared receipt envelope under a different epoch. The daemon now sends the
 * identity of the running Safari process ("<pid>:<start time>") on every authenticated bridge
 * response; it is the same for every worker and changes only when Safari restarts.
 *
 * Run:  node --test test/safari-session-hint.test.mjs
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { execFileSync, spawnSync } from "node:child_process";
import {
  formatSafariSessionHint,
  readSafariSessionHintSync,
  createSafariSessionHintReader,
  processExists,
} from "../src/safari-session-hint.js";

const index = readFileSync(new URL("../index.js", import.meta.url), "utf8");

test("a pid and a start time make one hint; anything malformed makes none", () => {
  assert.equal(formatSafariSessionHint("4242", "Mon Oct 12 07:51:21 2026"), "4242:Mon Oct 12 07:51:21 2026");
  assert.equal(formatSafariSessionHint(" 17 ", "  Mon  Oct  5 07:51:21 2026\n"), "17:Mon Oct 5 07:51:21 2026", "ps pads the day and ends with a newline");
  for (const [pid, lstart] of [["", "Mon Oct 12 07:51:21 2026"], ["abc", "Mon Oct 12 07:51:21 2026"], ["42", ""], ["42", "x"], ["42", "é".repeat(12)], [undefined, undefined]]) {
    assert.equal(formatSafariSessionHint(pid, lstart), "", `${JSON.stringify([pid, lstart])} names no session`);
  }
});

test("it asks for the oldest process named exactly Safari, then for that process's start time", () => {
  const calls = [];
  const run = (cmd, args) => {
    calls.push([cmd, ...args]);
    return cmd.endsWith("pgrep") ? "4242\n9001\n" : "Mon Oct 12 07:51:21 2026\n";
  };
  assert.equal(readSafariSessionHintSync(run), "4242:Mon Oct 12 07:51:21 2026");
  assert.deepEqual(calls, [
    ["/usr/bin/pgrep", "-o", "-x", "Safari"],
    ["/bin/ps", "-o", "lstart=", "-p", "4242"],
  ]);
});

test("Safari not running is no hint, not an error", () => {
  const notRunning = () => { throw Object.assign(new Error("exit 1"), { status: 1 }); };
  assert.equal(readSafariSessionHintSync(notRunning), "");
  assert.equal(readSafariSessionHintSync(() => ""), "", "an empty pgrep answer is no pid");
});

test("Safari has the same name whatever language the terminal is in", () => {
  // The real ps, about this process. Every stand-in for it speaks English, so only this one can tell.
  const run = (file, args, options) => (file.endsWith("pgrep") ? String(process.pid) : execFileSync(file, args, options));
  const { LC_ALL } = process.env;
  try {
    const names = ["C", "he_IL.UTF-8", "fr_FR.UTF-8", "de_DE.UTF-8", "ru_RU.UTF-8", "ja_JP.UTF-8", "zh_CN.UTF-8", "ar_SA.UTF-8"].map((language) => {
      process.env.LC_ALL = language;
      return readSafariSessionHintSync(run);
    });
    assert.match(names[0], new RegExp(`^${process.pid}:[A-Z][a-z]{2} `), "it is running, so it has a name");
    assert.deepEqual([...new Set(names)], [names[0]]);
  } finally {
    if (LC_ALL === undefined) delete process.env.LC_ALL; else process.env.LC_ALL = LC_ALL;
  }
});

const FIRST = "10:Mon Oct 12 07:51:21 2026";
const SECOND = "77:Tue Oct 13 09:00:00 2026";

// A reader over a scripted Mac: which Safari pgrep and ps would name, and which ids exist.
function reader({ safari = FIRST, alive = [10] } = {}) {
  const mac = { safari, alive: new Set(alive), t: 1_000_000, reads: 0, checked: [] };
  mac.current = createSafariSessionHintReader({
    now: () => mac.t,
    read: () => { mac.reads += 1; return mac.safari; },
    exists: (pid) => { mac.checked.push(pid); return mac.alive.has(Number(pid)); },
  });
  return mac;
}

test("while the known Safari is running, no process is started to answer, except once a minute", () => {
  const mac = reader();
  assert.equal(mac.current(), FIRST);
  for (let second = 0; second < 59; second += 1) {
    mac.t += 1000;
    assert.equal(mac.current(), FIRST);
  }
  assert.equal(mac.reads, 1, "59 seconds of replies share the first look at the process table");
  assert.deepEqual([...new Set(mac.checked)], ["10"], "only the known process is asked about");
  mac.t += 1000;
  assert.equal(mac.current(), FIRST);
  assert.equal(mac.reads, 2, "a minute later the start time is read again, in case the id was reused");
});

test("a relaunched Safari is named by the very next answer", () => {
  const mac = reader();
  mac.current();
  mac.t += 5; // well inside the second that used to be answered from memory
  mac.safari = SECOND;
  mac.alive = new Set([77]);
  assert.equal(mac.current(), SECOND);
  assert.equal(mac.reads, 2);
});

test("an id that was handed to another program is caught within the minute", () => {
  const mac = reader();
  mac.current();
  mac.safari = SECOND; // Safari restarted as 77, and something else runs as 10
  mac.alive = new Set([10, 77]);
  mac.t += 59_999;
  assert.equal(mac.current(), FIRST);
  mac.t += 1;
  assert.equal(mac.current(), SECOND);
});

test("while Safari is closed the process table is read at most once a second", () => {
  const mac = reader();
  mac.current();
  mac.safari = "";
  mac.alive = new Set();
  assert.equal(mac.current(), "", "the process is gone, so the answer changes at once");
  assert.equal(mac.reads, 2);
  mac.t += 999;
  assert.equal(mac.current(), "");
  assert.equal(mac.reads, 2);
  mac.safari = SECOND;
  mac.alive = new Set([77]);
  mac.t += 1;
  assert.equal(mac.current(), SECOND);
  assert.equal(mac.reads, 3);
});

test("a Mac too busy to answer does not make a running Safari look closed", () => {
  const timedOut = () => { throw Object.assign(new Error("spawnSync /usr/bin/pgrep ETIMEDOUT"), { status: null }); };
  assert.equal(readSafariSessionHintSync(timedOut), null);
  const mac = reader();
  mac.current();
  mac.safari = null; // the look a minute later runs out of time
  mac.t += 60_000;
  assert.equal(mac.current(), FIRST, "the process is still there, so its name stands");
  mac.alive = new Set();
  mac.t += 60_000;
  assert.equal(mac.current(), "", "and once the process is gone, it is gone");
});

test("a Mac that did not answer at the very first look has a Safari without a name, not a closed one", () => {
  const mac = reader({ safari: null });
  assert.equal(mac.current(), "", "the extension gets no name");
  assert.equal(mac.current.closed(), false, "and nothing that is under way is given up");
  mac.t += 1000;
  mac.safari = FIRST;
  assert.equal(mac.current(), FIRST);
  assert.equal(mac.current.closed(), false);
  mac.alive = new Set();
  mac.safari = null; // it quits, and the Mac does not say so
  assert.equal(mac.current.closed(), true, "the process is gone");
  mac.t += 1000;
  mac.safari = "";
  assert.equal(mac.current.closed(), true);
  mac.t += 1000;
  mac.safari = SECOND;
  mac.alive = new Set([77]);
  assert.equal(mac.current.closed(), false);
});

test("and no tool takes that Mac for one whose Safari is closed", async () => {
  const safari = readFileSync(new URL("../safari.js", import.meta.url), "utf8");
  const source = safari.slice(safari.indexOf("let _safariRunningUntil = 0;"), safari.indexOf("\nfunction safariNotRunningError()"));
  const isSafariRunning = (pgrep, hint) =>
    new Function("execFileAsync", "safariSessionHint", `${source}\nreturn isSafariRunning();`)(pgrep, () => hint);
  const ends = (code) => async () => { throw Object.assign(new Error("Command failed: pgrep -x Safari"), { code }); };
  assert.equal(await isSafariRunning(async () => ({ stdout: "10\n" }), ""), true);
  assert.equal(await isSafariRunning(ends(1), FIRST), false, "pgrep ends with 1 when there is no Safari");
  assert.equal(await isSafariRunning(ends(null), FIRST), true, "it ran out of time, and the Safari of the last look is still there");
  assert.equal(await isSafariRunning(ends(null), ""), false, "nothing is known, and AppleScript would start a Safari that is closed");
});

test("a process that cannot be asked about is looked up as before, once a second", () => {
  const mac = reader({ alive: [] });
  assert.equal(mac.current(), FIRST);
  mac.t += 999;
  assert.equal(mac.current(), FIRST);
  assert.equal(mac.reads, 1);
  mac.t += 1;
  assert.equal(mac.current(), FIRST);
  assert.equal(mac.reads, 2);
});

test("asking whether a process exists starts nothing and tells a finished one from a running one", () => {
  assert.equal(processExists(process.pid), true);
  assert.equal(processExists(1), true, "launchd belongs to another user, and exists");
  const finished = spawnSync(process.execPath, ["-e", ""]).pid;
  assert.equal(processExists(finished), false);
  assert.equal(processExists("not a number"), false);
});

test("only an authenticated bridge response carries the hint, and the extension may read it", () => {
  const rejected = index.indexOf('res.writeHead(401);\n      res.end("Unauthorized");');
  const header = index.indexOf('res.setHeader("X-Safari-MCP-Browser-Epoch"');
  assert.ok(rejected > 0 && header > rejected, "the header is set after the 401 return for an unauthenticated bridge request");
  const block = index.slice(index.lastIndexOf("if (extensionBridgeEndpoint)", header), header + 300);
  assert.match(block, /if \(extensionBridgeEndpoint\) \{\s*const sessionHint = _safariSessionHint\(\);\s*if \(sessionHint\)/, "only bridge endpoints, only when there is a hint");
  assert.match(block, /Access-Control-Expose-Headers", "X-Safari-MCP-Browser-Epoch"/, "a cross-origin fetch cannot read a header that is not exposed");
});
