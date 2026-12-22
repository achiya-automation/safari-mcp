// What the app and its helpers leave for each other: a spare key that can only pause and continue, and
// whether Safari lets the extension work on every website.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHmac, randomBytes } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { compileTool, noSwift, temporaryFolder } from "./app/swift.mjs";

const TOKEN = randomBytes(32).toString("hex");
const CONTROL = createHmac("sha256", TOKEN).update("safari-mcp-control-v1").digest("hex");

describe("what the app and its helpers share", { skip: noSwift }, () => {
  let tool;
  const run = (...words) => {
    tool ??= compileTool("shared-store", ["Shared/TokenFile.swift", "Shared/ControlStatus.swift", "Shared/ControlClient.swift", "Shared/SharedStore.swift", "Extension/ExtensionReply.swift"]);
    return execFileSync(tool, words, { encoding: "utf8", timeout: 5000 }).trim();
  };

  test("a value is private, and only a change is written", () => {
    const folder = temporaryFolder("store");
    assert.equal(run(folder, "read", "allowed-sites"), "-");
    run(folder, "write", "allowed-sites", "2.10.38");
    assert.equal(run(folder, "read", "allowed-sites"), "2.10.38");
    const before = statSync(join(folder, "allowed-sites"));
    assert.equal(before.mode & 0o777, 0o600);
    run(folder, "write", "allowed-sites", "2.10.38");
    assert.equal(statSync(join(folder, "allowed-sites")).ino, before.ino, "the same value is not written again");
    run(folder, "write", "allowed-sites", "2.11.0");
    assert.equal(run(folder, "read", "allowed-sites"), "2.11.0");
    run(folder, "clear", "allowed-sites");
    assert.deepEqual(readdirSync(folder), [], "nothing is left behind, drafts included");
  });

  test("a helper uses the secret's own file first, and the spare key only when macOS keeps it from that file", () => {
    const folder = temporaryFolder("keys");
    assert.equal(run(folder, "keys", "unreadable"), "unreadable");
    run(folder, "write", "control-key", CONTROL);
    assert.equal(run(folder, "keys", TOKEN), `own ${CONTROL}`);
    assert.equal(run(folder, "keys", "unreadable"), `spare ${CONTROL}`);
    assert.equal(run(folder, "keys", "missing"), "missing", "an old spare does not outlive Safari MCP itself");
    assert.equal(run(folder, "keys", "not_private"), "not_private");
    assert.ok(!readFileSync(join(folder, "control-key"), "utf8").includes(TOKEN));
  });

  test("a damaged spare key is no key", () => {
    const folder = temporaryFolder("damaged");
    writeFileSync(join(folder, "control-key"), "hello");
    assert.equal(run(folder, "keys", "unreadable"), "unreadable");
  });

  test("a folder that cannot be used is no error", () => {
    const folder = temporaryFolder("closed");
    mkdirSync(join(folder, "control-key"));
    run(folder, "write", "control-key", CONTROL);
    assert.equal(run(folder, "read", "control-key"), "-");
    run("none", "write", "control-key", CONTROL);
    assert.equal(run("none", "read", "control-key"), "-");
  });

  test("a build without a developer team shares nothing", () => {
    for (const name of ["", ".com.achiya-automation.safari-mcp", "com.achiya-automation.safari-mcp", "group.com.example"]) {
      assert.equal(run("none", "group", name), "none", name);
    }
  });

  test("a yes about the websites counts for one version of the app, a no counts until the next report", () => {
    const folder = temporaryFolder("sites");
    const allows = (version) => run(folder, "allows", version);
    assert.equal(allows("2.11.0"), "-", "nobody said anything yet");
    run(folder, "remember", "true", "2.11.0");
    assert.equal(allows("2.11.0"), "true");
    assert.equal(allows("2.12.0"), "-", "Safari forgets the websites when the app is replaced");
    run(folder, "remember", "false", "2.11.0");
    assert.equal(allows("2.11.0"), "false");
    assert.equal(allows("2.12.0"), "false");
  });

  test("only a clear yes or no counts as an answer about the websites", () => {
    const sites = (message) => run("none", "sites", JSON.stringify(message));
    assert.equal(sites({ v: 1, type: "status", sites: true }), "true");
    assert.equal(sites({ v: 1, type: "status", sites: false }), "false");
    for (const message of [{ v: 1, type: "status" }, { v: 1, type: "status", sites: 1 }, { v: 1, type: "status", sites: "true" }, { v: 1, type: "status", sites: null }, { v: 1, type: "bridge-token", sites: true }, { v: 2, type: "status", sites: true }, []]) {
      assert.equal(sites(message), "-", JSON.stringify(message));
    }
  });
});
