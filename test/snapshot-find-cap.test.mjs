import { test } from "node:test";
import assert from "node:assert/strict";
import { findInSnapshot, capSnapshot, SNAPSHOT_DEFAULT_MAX_CHARS, interactiveOnly, diffSnapshots } from "../src/snapshot-diff.js";

const snapshot = [
  '<main>',
  '  <button ref="164_1">Sign in</button>',
  '  <a ref="164_2" href="/help">Help center</a>',
  '  <input ref="164_3" placeholder="Search">',
  '  <button ref="164_4">SIGN UP</button>',
  '</main>',
].join("\n");

test("find returns only the matching lines, with their refs, ignoring case", () => {
  const out = findInSnapshot(snapshot, "sign in");
  assert.equal(out, '1 line contains "sign in":\n<button ref="164_1">Sign in</button>');
});

test("find accepts alternatives separated by |", () => {
  const out = findInSnapshot(snapshot, "help | search");
  assert.match(out, /^2 lines contain "help" or "search":/);
  assert.match(out, /164_2/);
  assert.match(out, /164_3/);
  assert.doesNotMatch(out, /164_1/);
});

test("find says plainly when nothing matches, and an empty query returns the snapshot", () => {
  assert.match(findInSnapshot(snapshot, "checkout"), /^No line of the snapshot contains "checkout"/);
  assert.equal(findInSnapshot(snapshot, " | "), snapshot);
});

test("find keeps its reply small: at most 40 lines, each cut around the match", () => {
  const many = Array.from({ length: 100 }, (_, i) => `<li ref="1_${i}">item ${i}</li>`).join("\n");
  const out = findInSnapshot(many, "item");
  assert.match(out, /^100 lines contain "item" \(first 40 shown; narrow the words or add selector\):/);
  assert.equal(out.split("\n").length, 41);

  const long = `<p ref="1_1">${"x".repeat(3000)} needle ${"y".repeat(3000)}</p>`;
  const line = findInSnapshot(long, "needle").split("\n")[1];
  assert.ok(line.length <= 502, `line is ${line.length} characters`);
  assert.match(line, /^….*needle.*…$/);
});

test("cap leaves a short snapshot alone and cuts a long one at a line break, saying how to get the rest", () => {
  assert.equal(capSnapshot(snapshot), snapshot);
  const big = Array.from({ length: 5000 }, (_, i) => `<div ref="1_${i}">row ${i}</div>`).join("\n");
  const out = capSnapshot(big);
  const [body, note] = [out.slice(0, out.lastIndexOf("\n[")), out.slice(out.lastIndexOf("\n[") + 1)];
  assert.ok(body.length <= SNAPSHOT_DEFAULT_MAX_CHARS);
  assert.ok(big.startsWith(body) && big[body.length] === "\n", "the cut falls on a line break");
  assert.match(note, new RegExp(`^\\[Snapshot cut at ${body.length} of ${big.length} characters\\..*find.*maxChars`));
});

test("cap takes maxChars from the caller and ignores a nonsense value", () => {
  const big = "a\n".repeat(1000);
  assert.ok(capSnapshot(big, 100).startsWith("a\n".repeat(50).slice(0, 99)));
  assert.equal(capSnapshot(big, 0), big);
  assert.equal(capSnapshot(big, "lots"), big);
});

test("a filter says that the walk stopped before the end of the page, and what a tab without elements shows", () => {
  const note = "[Snapshot incomplete: stopped after 6000 elements. Neither find nor diff sees the rest: pass selector to walk one section.]";
  const page = `${note}\n<body>1 Dana <button ref="1_1">Edit</button>\n2 Noa <button ref="1_2">Edit</button></body>`;
  assert.equal(findInSnapshot(page, "Customer 3900").split("\n")[0], note);
  assert.match(findInSnapshot(page, "Noa"), /^\[Snapshot incomplete: .*\]\n1 line contains "noa":\n/);
  assert.equal(interactiveOnly(page).split("\n")[0], note);
  assert.equal(diffSnapshots(page, page), `${note}\nNo changes since the previous snapshot.`);
  assert.match(findInSnapshot(page.slice(note.length + 1), "Omer"), /^No line of the snapshot contains "omer"/);
  const pdf = "[This tab shows a PDF, not a page with elements. safari_read_page gives its text, and safari_screenshot with exact: true takes a picture of the part in view.]";
  assert.deepEqual([findInSnapshot(pdf, "Total"), interactiveOnly(pdf)], [pdf, pdf]);
});
