#!/usr/bin/env node
/**
 * The HTTP daemon keeps its session id across a restart, and two stdio servers never share one.
 *
 * Receipts and tab ownership carry the id. A daemon that woke up with a new one would refuse every
 * receipt it had handed out before the restart, in the middle of the agent's work.
 *
 * Run:  node --test test/daemon-session-id.test.mjs
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// index.js starts the server when it is imported, so the function is taken out of its source and runs
// in a process of its own, with a home folder of its own.
const source = readFileSync(new URL("../index.js", import.meta.url), "utf8");
const fn = source.match(/function _daemonSessionId\(\)[\s\S]*?\n}\n/)?.[0];
const probe = `
import { randomUUID } from "node:crypto";
import { readFileSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { homedir } from "node:os";
const OWNERSHIP_DIR = join(homedir(), ".safari-mcp");
${fn}
process.stdout.write(_daemonSessionId());
`;

/** The id a new server process would take, with `http` as SAFARI_MCP_HTTP. */
function sessionId(home, http) {
  return execFileSync(process.execPath, ["--input-type=module", "-e", probe], {
    env: { ...process.env, HOME: home, SAFARI_MCP_HTTP: http },
    encoding: "utf8",
  });
}

function withHome(run) {
  const home = mkdtempSync(join(tmpdir(), "safari-mcp-id-"));
  try {
    run(home);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}

test("the daemon's session id survives a restart", () => {
  assert.ok(fn, "index.js no longer has _daemonSessionId()");
  withHome((home) => {
    const first = sessionId(home, "1");
    assert.match(first, /^[0-9a-f]{8}$/);
    assert.ok(existsSync(join(home, ".safari-mcp", "daemon-session-id")), "the id was not written down");
    assert.equal(sessionId(home, "1"), first);
  });
});

test("two stdio servers never share a session id", () => {
  withHome((home) => {
    assert.notEqual(sessionId(home, ""), sessionId(home, ""));
    assert.ok(!existsSync(join(home, ".safari-mcp")), "a stdio server has no id to keep");
  });
});
