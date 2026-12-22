#!/usr/bin/env node
/**
 * npm test names its files with one pattern, test/*.test.mjs. A test under another name or in another
 * folder fails nothing: it never runs, here or in CI. This looks for one.
 *
 * Run:  node --test test/every-test-runs.test.mjs
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { readdirSync, readFileSync } from "node:fs";

const root = new URL("../", import.meta.url);
const read = (path) => readFileSync(new URL(path, root), "utf8");

test("npm test runs every file that uses the test runner", () => {
  assert.match(JSON.parse(read("package.json")).scripts.test, / test\/\*\.test\.mjs$/);

  // Packages bring tests of their own, also in the node_modules of a bundle that a script built in here.
  const files = readdirSync(root, { withFileTypes: true })
    .filter(({ name }) => !name.startsWith(".") && name !== "node_modules")
    .flatMap((entry) => !entry.isDirectory() ? [entry.name]
      : readdirSync(new URL(`${entry.name}/`, root), { recursive: true }).map((path) => `${entry.name}/${path}`))
    .filter((path) => !path.includes("/node_modules/"));
  const tests = files.filter((path) => /\.[cm]?[jt]s$/.test(path) && /from\s*["']node:test["']/.test(read(path)));

  assert.ok(tests.length > 100, `only ${tests.length} test files found`);
  assert.deepEqual(tests.filter((path) => !/^test\/[^/]+\.test\.mjs$/.test(path)), []);
});
