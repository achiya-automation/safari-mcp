// The app answers its own extension: the code of this Mac, or the reason there is none. The file is read
// by the app's real code, compiled into a command-line tool, from folders made for this test.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { chmodSync, mkdirSync, readFileSync, readdirSync, symlinkSync, writeFileSync } from "node:fs";
import { userInfo } from "node:os";
import { join } from "node:path";
import { describe, test } from "node:test";
import { APP, compileTool, noSwift, temporaryFolder } from "./app/swift.mjs";

const FILE = ".safari-mcp-bridge-token";
const TOKEN = randomBytes(32).toString("hex");
const ASK = { v: 1, type: "bridge-token" };

describe("the app answers its own extension", { skip: noSwift }, () => {
  let tool;
  const answer = (home, message = ASK, owner = "me") => {
    tool ??= compileTool("extension-reply", ["Shared/TokenFile.swift", "Extension/ExtensionReply.swift"]);
    const { stdout, status, signal } = spawnSync(tool, [home, String(owner), JSON.stringify(message)], { encoding: "utf8", timeout: 5000 });
    assert.equal(signal, null, "the app must never hang on the file");
    assert.equal(status, 0);
    return JSON.parse(stdout);
  };
  const home = (name, prepare) => {
    const folder = temporaryFolder(name);
    prepare?.(join(folder, FILE), folder);
    return folder;
  };
  const write = (content, mode) => (file) => { writeFileSync(file, content, { mode }); chmodSync(file, mode); };

  test("hands out the token of a private file, with or without a line end", () => {
    assert.deepEqual(answer(home("good", write(TOKEN, 0o600))), { ok: true, token: TOKEN });
    assert.deepEqual(answer(home("line-end", write(`${TOKEN}\n`, 0o600))), { ok: true, token: TOKEN });
  });

  test("says that there is no file", () => {
    assert.deepEqual(answer(home("empty-home")), { ok: false, why: "missing" });
  });

  test("refuses a file that is not private", () => {
    for (const mode of [0o644, 0o640, 0o604, 0o660, 0o700]) {
      assert.deepEqual(answer(home(`mode-${mode.toString(8)}`, write(TOKEN, mode))), { ok: false, why: "not_private" }, mode.toString(8));
    }
    assert.deepEqual(answer(home("good", write(TOKEN, 0o600)), ASK, userInfo().uid + 1), { ok: false, why: "not_private" }, "somebody else's file");
  });

  test("does not follow a link, even to a good file", () => {
    const linked = home("link", (file, folder) => {
      write(TOKEN, 0o600)(join(folder, "elsewhere"));
      try { symlinkSync(join(folder, "elsewhere"), file); } catch {}
    });
    assert.deepEqual(answer(linked), { ok: false, why: "not_private" });
  });

  test("answers at once when something else sits in its place", () => {
    const pipe = home("pipe", (file) => execFileSync("/usr/bin/mkfifo", ["-m", "600", file]));
    assert.deepEqual(answer(pipe), { ok: false, why: "unreadable" });
    assert.deepEqual(answer(home("folder", (file) => mkdirSync(file, { mode: 0o700 }))), { ok: false, why: "unreadable" });
  });

  test("never hands out something that is not a token", () => {
    const wrong = {
      empty: "", short: TOKEN.slice(1), long: `${TOKEN}0`, capital: TOKEN.replace(/./, "A").toUpperCase(),
      two: `${TOKEN}\n${TOKEN}\n`, words: "x".repeat(64), huge: TOKEN.repeat(4000),
    };
    for (const [name, content] of Object.entries(wrong)) {
      assert.deepEqual(answer(home(`wrong-${name}`, write(content, 0o600))), { ok: false, why: "unreadable" }, name);
    }
    if (process.getuid() !== 0) assert.deepEqual(answer(home("closed", write(TOKEN, 0o000))), { ok: false, why: "unreadable" });
  });

  test("answers that it is on, with its version, without reading the file", () => {
    assert.deepEqual(answer(home("empty-home"), { v: 1, type: "status" }), { ok: true, app: "9.9.9", enabled: true });
  });

  test("gives nothing to a message it does not know", () => {
    const good = home("good", write(TOKEN, 0o600));
    for (const message of [{ v: 2, type: "bridge-token" }, { type: "bridge-token" }, { v: 1, type: "token" }, { v: 1 }, {}, [], "bridge-token", null, { v: "1", type: "bridge-token" }]) {
      assert.deepEqual(answer(good, message), { ok: false, why: "unknown" }, JSON.stringify(message));
    }
  });

  test("looks in the person's real home folder, whatever HOME says", () => {
    tool ??= compileTool("extension-reply", ["Shared/TokenFile.swift", "Extension/ExtensionReply.swift"]);
    const found = execFileSync(tool, ["home"], { encoding: "utf8", env: { HOME: "/nowhere" } }).trim();
    assert.equal(found, userInfo().homedir);
  });
});

test("the code between Safari and the app writes no log", () => {
  for (const folder of ["Extension", "Shared"]) {
    for (const name of readdirSync(join(APP, folder)).filter((file) => file.endsWith(".swift"))) {
      assert.doesNotMatch(readFileSync(join(APP, folder, name), "utf8"), /\b(os_log|NSLog|Logger|print|debugPrint|dump)\s*\(/, `${folder}/${name}`);
    }
  }
});
