#!/usr/bin/env node
/**
 * safari_snapshot diff:true returns only the lines that changed since that tab's previous
 * snapshot (idea from PR #201 by @fahadjibransheikh). An element keeps its ref while it is in its row,
 * so a line whose words are the same and whose ref is not is told too, and a button that has others
 * like it is told with its row. An extension from before that renumbers all refs, as another page does:
 * then the words alone are compared, and the first line says that the earlier refs are gone.
 *
 * Run:  node --test test/snapshot-diff.test.mjs
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { diffSnapshots, findInSnapshot, createSnapshotMemory } from "../src/snapshot-diff.js";

test("renumbered refs are no change; an added line keeps its fresh ref", () => {
  const before = '<h1>Inbox</h1>\n<button ref="4_1">Compose</button>\n<li><a ref="4_2" href="/m/1">Hello</a></li>';
  const after = '<h1>Inbox</h1>\n<button ref="5_1">Compose</button>\n<li><a ref="5_2" href="/m/1">Hello</a></li><li><a ref="5_3" href="/m/2">New mail</a></li>';
  const out = diffSnapshots(before, after);
  assert.match(out, /\(1 added, 0 removed\)/);
  assert.match(out, /^\+ <li><a ref="5_3" href="\/m\/2">New mail<\/a><\/li>$/m);
  assert.doesNotMatch(out, /Compose|Hello/);
  assert.equal(out.split("\n")[0], "Changes since the previous snapshot (1 added, 0 removed). Earlier refs are gone: find gives an element's new one.");
  assert.equal(diffSnapshots('<a ref="4_1">x</a>', '<a ref="5_1">x</a>'), "No changes since the previous snapshot. Earlier refs are gone: find gives an element's new one.");
});

test("a removed line is shown without its dead ref, AppleScript refs included", () => {
  const out = diffSnapshots('ref=2_1 button "Save"\nref=2_2 link "Old"', 'ref=3_1 button "Save"');
  assert.match(out, /\(0 added, 1 removed\)/);
  assert.match(out, /^- link "Old"$/m);
  assert.equal(diffSnapshots("<p>same</p>", "<p>same</p>"), "No changes since the previous snapshot.");
});

test("an element inserted at the top changes one line, not every line after it", () => {
  const rows = (look, first) => Array.from({ length: 5 }, (_, i) => `<li><a ref="${look}_${first + i}" href="/r/${i}">Row ${i}</a></li>`).join("");
  const kept = diffSnapshots(`<ul>${rows(1, 1)}</ul>`, `<div role="alert" ref="1_6">Saved</div>\n<ul>${rows(1, 1)}</ul>`);
  assert.equal(kept, 'Changes since the previous snapshot (1 added, 0 removed):\n+ <div role="alert" ref="1_6">Saved</div>');
  const renumbered = diffSnapshots(`<ul>${rows(1, 1)}</ul>`, `<div role="alert" ref="2_1">Saved</div>\n<ul>${rows(2, 2)}</ul>`);
  assert.match(renumbered, /\(1 added, 0 removed\)/);
});

test("rows that a list fills in another order are told with their refs, though the words are the same", () => {
  const row = (ref, words) => `<li ref="${ref}" role="option">${words}</li>`;
  const out = diffSnapshots([row("3_1", "Ada"), row("3_2", "Bob"), row("3_3", "Cy")].join("\n"), [row("3_2", "Ada"), row("3_1", "Bob"), row("3_3", "Cy")].join("\n"));
  assert.equal(out, `Changes since the previous snapshot (0 added, 0 removed, 2 with a new ref):\n~ ${row("3_2", "Ada")}\n~ ${row("3_1", "Bob")}`);
  // AppleScript's lines, and a row that got words nobody had: the ref it kept is told with them.
  const lines = diffSnapshots('ref=3_1 option "Ada"\nref=3_2 option "Bob"', 'ref=3_1 option "Bob"\nref=3_2 option "Dee"');
  assert.match(lines, /\(1 added, 1 removed, 1 with a new ref\):\n~ ref=3_1 option "Bob"\n\+ ref=3_2 option "Dee"\n- option "Ada"$/);
  // Fifty rows in another order are fifty refs that lead to other words: not one is left out.
  const many = (shift) => Array.from({ length: 50 }, (_, i) => row(`3_${(i + shift) % 50}`, `Row ${i}`)).join("\n");
  assert.equal(diffSnapshots(many(0), many(1)).match(/^~ <li/gm).length, 50);
});

test("elements the page made anew are told with their new ref, the first ten of them", () => {
  const list = (first, count) => `<button ref="3_1">Save</button>\n${Array.from({ length: count }, (_, i) => `<li><a ref="3_${first + i}">Row ${i}</a></li>`).join("\n")}`;
  assert.equal(diffSnapshots(list(2, 1), list(9, 1)), 'Changes since the previous snapshot (0 added, 0 removed, 1 with a new ref):\n~ <li><a ref="3_9">Row 0</a></li>');
  const out = diffSnapshots(list(2, 30), list(40, 30)).split("\n");
  assert.equal(out.length, 12);
  assert.equal(out[0], "Changes since the previous snapshot (0 added, 0 removed, 30 with a new ref):");
  assert.equal(out[11], "~ … 20 more lines have the same words and a new ref: find shows it");
  // `ref=` in an address of the page is no ref of the snapshot: here not one ref is left.
  assert.match(diffSnapshots('<a ref="3_1" href="/?ref=home">x</a>', '<a ref="4_1" href="/?ref=home">x</a>'), /Earlier refs are gone/);
});

// A list, a table and cards as the extension writes them, one row for each name; `first` is the ref of the first one.
const ROWS = {
  list: (names, first) => `<body><h1>Team</h1>\n<ul>${names.map((name, i) => `<li>${name} <button ref="1_${first + i}">Delete</button></li>`).join("")}</ul><p>Bye</p></body>`,
  table: (names, first) => `<main><h1>Team</h1>\n${names.map((name, i) => `${name} <button ref="1_${first + i}">Delete</button>`).join("\n")}\n</main>`,
  cards: (names, first) => `<main><h1>Team</h1>\n${names.map((name, i) => `<h3>${name}</h3><p>Likes tea</p><button ref="1_${first + i}">Delete</button>`).join("\n")}\n</main>`,
};
const lineWith = (out, name) => out.split("\n").find((line) => line.includes(name));

test("a button that has others like it is told with its row, by a diff and by find", () => {
  for (const [shape, page] of Object.entries(ROWS)) {
    const before = page(["Alice", "Bob", "Carol"], 1);
    const sorted = diffSnapshots(before, page(["Carol", "Bob", "Alice"], 4));
    assert.match(sorted, /^Changes since the previous snapshot \(0 added, 0 removed, 3 with a new ref\):/, shape);
    for (const [name, ref] of [["Carol", "1_4"], ["Alice", "1_6"]]) assert.match(lineWith(sorted, name), new RegExp(`^~ .*${name}.*ref="${ref}">Delete`), shape);
    const onTop = diffSnapshots(before, page(["Zoe", "Alice", "Bob", "Carol"], 4));
    assert.match(onTop, /\(1 added, 0 removed, 3 with a new ref\)/, shape);
    assert.match(lineWith(onTop, "Zoe"), /^\+ .*Zoe.*ref="1_4">Delete/, shape);
    const gone = diffSnapshots(before, page(["Bob", "Carol"], 4));
    assert.match(lineWith(gone, "Alice"), /^- .*Alice.*<button>Delete/, shape);
    // A name leads to the buttons of its row, and a button to its name.
    assert.match(findInSnapshot(before, "bob"), /^1 line contains "bob":\n.*Bob.*ref="1_2">Delete/, shape);
    assert.match(findInSnapshot(before, "delete"), /^3 lines contain "delete":\n.*Alice.*1_1.*\n.*Bob.*1_2.*\n.*Carol.*1_3/, shape);
  }
  // What is there once is found alone, and so is a text beside no button.
  const page = '<h1>Inbox</h1><button ref="1_1">Compose</button>\n<p>One</p><p>Two</p>';
  assert.equal(findInSnapshot(page, "compose"), '1 line contains "compose":\n<button ref="1_1">Compose</button>');
  assert.equal(findInSnapshot(page, "two"), '1 line contains "two":\n<p>Two</p>');
});

test("a cell with an id or a role stays with the name of its row, for find and for a diff", () => {
  const table = (sales, more = "") => `<h1>Sales</h1>\nHaifa <td id="s1">${sales}</td><td id="l1">4</td>${more}\nEilat <td id="s2">20</td><td id="l2">7</td>`;
  assert.equal(findInSnapshot(table(10), "haifa"), '1 line contains "haifa":\nHaifa <td id="s1">10</td><td id="l1">4</td>');
  assert.equal(diffSnapshots(table(10), table(11)),
    'Changes since the previous snapshot (1 added, 1 removed):\n+ Haifa <td id="s1">11</td><td id="l1">4</td>\n- Haifa <td id="s1">10</td><td id="l1">4</td>');
  // Also where the row is long, and where its name is a link.
  assert.match(findInSnapshot(table(10, `<td id="n1">${"on its way ".repeat(50)}</td>`), "haifa"), /Haifa <td id="s1">10<\/td>/);
  const grid = (left) => `<div role="grid"><div role="row"><div role="gridcell"><a ref="1_1" href="/rye">Rye</a></div><div role="gridcell">${left}</div></div><div role="row"><div role="gridcell"><a ref="1_2" href="/oat">Oat</a></div><div role="gridcell">9</div></div></div>`;
  assert.match(diffSnapshots(grid(3), grid(2)), /^\+ .*Rye.*<div role="gridcell">2<\/div>.*$/m);
  assert.match(findInSnapshot(`<dl>Balance <dd id="b">1,200.00</dd>Due 3 May</dl>`, "balance"), /Balance <dd id="b">1,200\.00/);
  // Things side by side in one long row: a cell does not go on behind the button of the thing before it.
  const products = `<tr><td id="p1">Hat ${"of wool ".repeat(60)}<button ref="1_1">Buy</button></td><td id="p2">Shoes</td><td id="s2">Size 38</td></tr>`;
  assert.equal(findInSnapshot(products, "shoes"), '1 line contains "shoes":\n<td id="p2">Shoes</td><td id="s2">Size 38</td></tr>');
});

test("where the page writes no row, a new button is told beside the name that is new", () => {
  // Name and button stand in boxes of their own: nothing in the text holds a row together.
  const page = (names, first) => `<h1>Team</h1>\n${names.map((name, i) => `${name}\n<button ref="1_${first + i}">Delete</button>`).join("\n")}\nBye`;
  const before = page(["Alice", "Bob"], 1);
  const onTop = diffSnapshots(before, page(["Zoe", "Alice", "Bob"], 3));
  assert.match(onTop, /\n\+ Zoe\n\+ <button ref="1_3">Delete<\/button>\n~ <button ref="1_4">/);
  const between = diffSnapshots(before, page(["Alice", "Zoe", "Bob"], 3));
  assert.match(between, /\n~ <button ref="1_3">Delete<\/button>\n\+ Zoe\n\+ <button ref="1_4">Delete<\/button>\n~ <button ref="1_5">/);
});

test("a page that made all its elements anew is still that page: their new refs are told", () => {
  assert.equal(diffSnapshots('<a ref="3_1">x</a>\n<a ref="3_2">y</a>', '<a ref="3_3">x</a>\n<a ref="3_4">y</a>'),
    'Changes since the previous snapshot (0 added, 0 removed, 2 with a new ref):\n~ <a ref="3_3">x</a>\n~ <a ref="3_4">y</a>');
});

test("removed lines past 50 are counted, not listed", () => {
  const before = Array.from({ length: 60 }, (_, i) => `<p>line ${i}</p>`).join("\n");
  const out = diffSnapshots(before, "<p>line 0</p>");
  assert.match(out, /\(0 added, 59 removed\)/);
  assert.match(out, /- … 9 more removed lines$/);
});

test("the memory returns the previous snapshot and keeps the newest 50 keys", () => {
  const memory = createSnapshotMemory();
  assert.equal(memory.swap("a", "one"), undefined);
  assert.equal(memory.swap("a", "two"), "one");
  for (let i = 0; i < 60; i++) memory.swap(`k${i}`, "x");
  assert.equal(memory.size, 50);
  assert.ok(!memory.has("a") && memory.has("k59"));
});

test("safari_snapshot remembers every string snapshot and diffs only when asked", () => {
  const source = readFileSync(new URL("../index.js", import.meta.url), "utf8");
  const begin = source.indexOf('  "safari_snapshot",');
  const handler = source.slice(begin, source.indexOf("server.tool(", begin));
  // Remembered before any early return: a find, an interactiveOnly or a capped reply is still the
  // base of the next diff.
  assert.match(handler, /const previous = _lastSnapshots\.swap\([^;]+;[\s\S]*?if \(args\.find\) return [^;]+;\s*if \(args\.interactiveOnly\) return cap\(interactiveOnly\(result\)\);\s*if \(!args\.diff\) return cap\(result\);/);
});
