#!/usr/bin/env node
/**
 * toFile writes a long reply to a file the agent searches with its own tools. The agent does not
 * pick the path: a page that talked it into one could plant a file anywhere. Every file goes to
 * one private folder with a fresh name, is readable by this account only, and is gone after an
 * hour; the folder never holds more than 50.
 *
 * Run:  node --test test/output-file.test.mjs
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { existsSync, mkdtempSync, readFileSync, readdirSync, statSync, writeFileSync, utimesSync, chmodSync, symlinkSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { saveOutput, savePicture, pageAsText, OUTPUT_KEEP_FILES, OUTPUT_KEEP_MS } from "../src/output-file.js";

const scratch = () => mkdtempSync(join(tmpdir(), "safari-mcp-output-test-"));

test("the reply names a new private file that holds the whole text", () => {
  const dir = join(scratch(), "output");
  const text = "line one\nline two\n" + "x".repeat(5000);
  const reply = saveOutput(text, "snapshot", { dir });
  const file = reply.match(/^Saved to (\S+) \(5,018 characters, 3 lines\)/)[1];
  assert.equal(readFileSync(file, "utf8"), text);
  assert.equal(statSync(file).mode & 0o777, 0o600);
  assert.equal(statSync(dir).mode & 0o777, 0o700);
  assert.ok(file.startsWith(dir + "/snapshot-"));
  assert.notEqual(saveOutput(text, "snapshot", { dir }), reply, "every save gets a fresh name");
});

test("the kind cannot steer the path out of the folder", () => {
  const dir = join(scratch(), "output");
  const reply = saveOutput("x", "../../etc/evil", { dir });
  const file = reply.match(/^Saved to (\S+) /)[1];
  assert.ok(file.startsWith(dir + "/etcevil-"), file);
});

test("files older than an hour go, and the folder keeps at most 50", () => {
  const dir = join(scratch(), "output");
  mkdirSync(dir, { mode: 0o700 });
  const now = Date.now();
  const old = join(dir, "page-1-aaaa.txt");
  writeFileSync(old, "old");
  utimesSync(old, (now - 2 * 3600 * 1000) / 1000, (now - 2 * 3600 * 1000) / 1000);
  for (let i = 0; i < OUTPUT_KEEP_FILES + 5; i++) {
    const f = join(dir, `page-${i + 10}-bbbb.txt`);
    writeFileSync(f, "recent");
    utimesSync(f, (now - 1000 * (100 - i)) / 1000, (now - 1000 * (100 - i)) / 1000);
  }
  saveOutput("new", "page", { dir, now });
  const left = readdirSync(dir);
  assert.ok(!left.includes("page-1-aaaa.txt"));
  assert.equal(left.length, OUTPUT_KEEP_FILES);
});

test("a picture is kept the same way, and goes with the files that are older than an hour", () => {
  const dir = join(scratch(), "output");
  const now = Date.now();
  const file = savePicture(Buffer.from([1, 2, 3]), "jpg", { dir, now });
  assert.match(file, /\/output\/picture-\d+-[0-9a-f]{8}\.jpg$/);
  assert.deepEqual([...readFileSync(file)], [1, 2, 3]);
  assert.equal(statSync(file).mode & 0o777, 0o600);
  const old = (now - 2 * 3600 * 1000) / 1000;
  utimesSync(file, old, old);
  saveOutput("x", "page", { dir, now });
  assert.deepEqual(readdirSync(dir).filter((name) => name.endsWith(".jpg")), []);
});

test("a file goes after its hour, also when no other one is saved, and not before", (t) => {
  // The reply says that it is deleted after an hour. It stayed until the next save, which may never come.
  const dir = join(scratch(), "output");
  const now = Math.floor(Date.now() / 1000) * 1000; // a whole second: older versions of Node round a file's time a little down
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now });
  const save = () => {
    const [, file] = saveOutput("what a page said", "page", { dir }).match(/^Saved to (\S+) /);
    utimesSync(file, Date.now() / 1000, Date.now() / 1000); // the disk has a clock of its own
    return file;
  };
  const files = Array.from({ length: OUTPUT_KEEP_FILES }, save);
  t.mock.timers.tick(OUTPUT_KEEP_MS);
  assert.ok(files.every(existsSync), "it is there for the whole hour");
  const later = save(); // makes room for itself, and deletes nothing else
  assert.equal(readdirSync(dir).length, OUTPUT_KEEP_FILES);
  t.mock.timers.tick(2000);
  assert.equal(readdirSync(dir).length, 1);
  assert.ok(existsSync(later), "the one from a second ago has its hour before it");
});

test("a folder another account could read is made private; a link in its place is refused", () => {
  const base = scratch();
  const open = join(base, "open");
  mkdirSync(open, { mode: 0o755 });
  chmodSync(open, 0o755);
  saveOutput("x", "page", { dir: open });
  assert.equal(statSync(open).mode & 0o777, 0o700);

  const target = join(base, "elsewhere");
  mkdirSync(target);
  const link = join(base, "link");
  symlinkSync(target, link);
  assert.throws(() => saveOutput("x", "page", { dir: link }), /not a folder of this account/);
  assert.deepEqual(readdirSync(target), []);
  rmSync(base, { recursive: true, force: true });
});

test("a read_page reply is saved as plain text with real line breaks", () => {
  const reply = JSON.stringify({ title: "Docs", url: "https://example.com/a", text: "one\ntwo" });
  assert.equal(pageAsText(reply), "Title: Docs\nURL: https://example.com/a\n\none\ntwo");
  assert.equal(pageAsText(JSON.parse(reply)), pageAsText(reply), "also one that the server has put together itself");
  assert.equal(pageAsText("Element not found: main"), "Element not found: main");
});

test("snapshot, read_page and get_source offer toFile; get_source also takes a receipt", () => {
  const indexSrc = readFileSync(new URL("../index.js", import.meta.url), "utf8");
  for (const tool of ["safari_snapshot", "safari_read_page", "safari_get_source"]) {
    const at = indexSrc.indexOf(`  "${tool}",`);
    const body = indexSrc.slice(at, indexSrc.indexOf("\n);\n", at));
    assert.match(body, /toFile: _TO_FILE_PARAM/, tool);
    assert.match(body, /saveOutput\(/, tool);
  }
  const at = indexSrc.indexOf('  "safari_get_source",');
  assert.match(indexSrc.slice(at, indexSrc.indexOf("\n);\n", at)), /_explicitReceipt\(\{ receipt \}\)/);
});
