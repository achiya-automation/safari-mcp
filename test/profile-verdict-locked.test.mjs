#!/usr/bin/env node
/**
 * While the screen is locked Safari reads a window name back as just "Safari". The host
 * answered "wrong:Safari", the worker stored "Safari" as its identity, and from then on it
 * ruled itself out of every host without probing again. The host now calls that verdict
 * inconclusive, and the worker drops a stored "Safari" identity.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fakeExtension, fakeMac, freePort, startServer } from "./server-lab.mjs";

const INDEX = readFileSync(new URL("../index.js", import.meta.url), "utf8");
const BACKGROUND = readFileSync(new URL("../extension/background.js", import.meta.url), "utf8");

function canonicalProfileName() {
  const begin = BACKGROUND.indexOf("function _canonicalProfileName(value) {");
  const end = BACKGROUND.indexOf("\n}\n", begin);
  assert.ok(begin > 0 && end > begin);
  return new Function(`${BACKGROUND.slice(begin, end + 2)}; return _canonicalProfileName;`)();
}

test("the worker never takes a bare \"Safari\" window name as its profile", () => {
  const canonical = canonicalProfileName();
  assert.equal(canonical("wrong:Safari"), "");
  assert.equal(canonical("Safari"), "", "an identity already stored that way is dropped on migration");
  assert.equal(canonical("wrong:אוטומציות — Start Page"), "אוטומציות");
});

test("the host answers an unreadable window name as inconclusive, without a profile", () => {
  const route = INDEX.slice(INDEX.indexOf('const script = `tell application "Safari"'), INDEX.indexOf("// GET /proxy-check"));
  const rule = route.match(/if \((\/\^wrong:[^\n]*\/)\.test\(out\)\) out = "inconclusive:/);
  assert.ok(rule, "the verify-profile route rewrites unreadable window names");
  const pattern = new Function(`return ${rule[1]};`)();
  for (const out of ["wrong:Safari", "wrong:", "wrong: Safari "]) assert.ok(pattern.test(out), out);
  for (const out of ["wrong:אוטומציות — Google", "wrong:Safari Tips — x", "match", "notfound"]) {
    assert.ok(!pattern.test(out), out);
  }
  assert.match(route, /inconclusive: true/);
  assert.doesNotMatch(route.slice(route.indexOf('out.startsWith("inconclusive:")'), route.indexOf('} else if (out === "match")')), /actualProfile/);
});

test("the doctor's mirror of the worker's rule drops \"Safari\" too", async () => {
  const { canonicalProfileName } = await import("../worker-ledger.js");
  assert.equal(canonicalProfileName("wrong:Safari"), "");
  assert.equal(canonicalProfileName("מחקר אנונימי — Google"), "מחקר אנונימי");
});

test("a Mac too busy to say in time whether Safari runs still proves the profile", { timeout: 60_000 }, async (t) => {
  const mac = fakeMac(t);
  const answers = (name, how) => writeFileSync(join(mac.bin, name), `#!/bin/sh\n${how}\n`);
  answers("pgrep", "exec sleep 20");
  answers("osascript", "echo match");
  const port = await freePort();
  await startServer(t, mac, { port, env: { SAFARI_PROFILE: "Work" } });
  const extension = fakeExtension({ port, key: mac.secret(".safari-mcp-bridge-token") });
  t.after(() => extension.stop());
  await extension.connect();
  const verdict = async () =>
    (await extension.request("POST", "/verify-profile", { nonce: "123456789", expectedProfile: "Work" })).json();
  assert.deepEqual(await verdict(), { match: true });

  // pgrep ends with 1 when there is no Safari, and asking for its windows would open it.
  answers("pgrep", "exit 1");
  assert.deepEqual(await verdict(), { match: false, error: "Safari is not running" });
});
