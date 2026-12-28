#!/usr/bin/env node
/**
 * safari_snapshot {interactiveOnly:true} returns what can be clicked or typed into, each with its
 * ref and its own name, and the headings that place them. On a content page that is about a third
 * of the whole snapshot (Wikipedia: 7,908 of 32,120 characters; Hacker News: 8,091 of 18,052).
 *
 * Run:  node --test test/snapshot-interactive.test.mjs
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { interactiveOnly } from "../src/snapshot-diff.js";

const EXTENSION_SNAPSHOT = [
  `<body><a ref="3_3" href="/wiki/Page#content">Jump to content</a><header role="banner"><h2>Navigation menu</h2><button ref="3_12" aria-label="Toggle navigation"></button>`,
  `<a ref="3_14" aria-label="Homepage" href="/"></a>`,
  `<a ref="3_15" href="/wiki/File:Logo.png"></a>`,
  `<a ref="3_16" title="Edit this on Wikidata" href="https://www.wikidata.org/wiki/Q35773"></a>`,
  `<sup><a ref="3_17" id="mwCg" href="/wiki/Page#cite_note-1"></a></sup>`,
  `<div ref="3_18" id="repos-split-pane-content"></div>`,
  `</header>`,
  `<main><h1>Safari (web browser)</h1>`,
  `<p>Safari is a web browser developed by <a ref="3_20" title="Apple Inc." href="/wiki/Apple_Inc.">Apple</a>. It is built on the <a ref="3_21" href="/wiki/WebKit">WebKit</a> engine, and a long sentence of prose follows here.</p>`,
  `<form><input ref="3_29" id="searchInput" aria-label="Search Wikipedia" type="search" placeholder="Search Wikipedia"/>`,
  `<input ref="3_30" type="search" placeholder="Search Wikipedia"/><button ref="3_31">${"Search across every article in every language ".repeat(3)}</button></form>`,
  `</main></body>`,
].join("\n");

test("each control keeps its ref and name; prose, titles and named links' addresses are left out", () => {
  const out = interactiveOnly(EXTENSION_SNAPSHOT);
  assert.match(out, /^12 elements you can act on/);
  assert.match(out, /<a ref="3_3">Jump to content/);
  assert.match(out, /<button ref="3_12" aria-label="Toggle navigation">/);
  assert.match(out, /<a ref="3_14" aria-label="Homepage">\n/, "a labelled icon link needs no address");
  assert.match(out, /<a ref="3_15" href="\/wiki\/File:Logo.png">/, "an unnamed link keeps its address");
  assert.match(out, /<a ref="3_20">Apple\n/);
  assert.match(out, /<input ref="3_30" type="search" placeholder="Search Wikipedia">/);
  assert.match(out, /<input ref="3_29" aria-label="Search Wikipedia" type="search">\n/, "no id, no placeholder that repeats the label");
  assert.match(out, /<a ref="3_16" title="Edit this on Wikidata">\n/, "with no text, the title names the link and its address goes");
  assert.match(out, /<a ref="3_17" href="\/wiki\/Page#cite_note-1">\n/, "an id next to an address goes");
  assert.match(out, /<div ref="3_18" id="repos-split-pane-content">\n/, "an id that is all there is stays");
  assert.match(out, /# Safari \(web browser\)/);
  assert.match(out, /# Navigation menu/);
  assert.doesNotMatch(out, /developed by|long sentence|title="Apple|mwCg|searchInput|wikidata\.org/);
  const button = out.split("\n").find((line) => line.startsWith('<button ref="3_31"'));
  assert.ok(button.endsWith("…") && button.length < 120, button);
});

test("the AppleScript fallback's lines: controls and headings stay, text lines go", () => {
  const fallback = [
    `ref=4_1 heading "Sign in" level=1`,
    `  ref=4_2 text "Welcome back, we missed you"`,
    `  ref=4_3 textbox "Email" focusable`,
    `  ref=4_4 link "Forgot password?" href="https://example.com/reset"`,
    `  ref=4_5 img "logo"`,
    `  ref=4_6 button "Continue" focusable`,
  ].join("\n");
  const out = interactiveOnly(fallback);
  assert.match(out, /^3 elements you can act on/);
  assert.match(out, /ref=4_1 heading "Sign in"/);
  assert.match(out, /ref=4_3 textbox "Email"/);
  assert.match(out, /ref=4_4 link "Forgot password\?"/);
  assert.match(out, /ref=4_6 button "Continue"/);
  assert.doesNotMatch(out, /Welcome back|img "logo"/);
});

test("buttons that every row has are listed under the words of their row", () => {
  const rows = (names) => names.map((name, i) => `<li>${name} <button ref="1_${2 * i + 1}">Edit</button><button ref="1_${2 * i + 2}">Delete</button></li>`).join("");
  const out = interactiveOnly(`<main><button ref="1_9">Add a person</button><ul>${rows(["Alice", "Bob"])}</ul></main>`);
  assert.equal(out.split("\n").slice(1).join("\n"), [
    '<button ref="1_9">Add a person', "# Alice", '<button ref="1_1">Edit', '<button ref="1_2">Delete', "# Bob", '<button ref="1_3">Edit', '<button ref="1_4">Delete',
  ].join("\n"));
  // A row whose own link says whose it is needs no words, and a heading behind its button goes in front of it.
  const named = (name, ref) => `<li><a ref="1_${ref}" href="/${name}">${name}</a> since May <button ref="1_${ref + 1}">Delete</button></li>`;
  assert.doesNotMatch(interactiveOnly(`<ul>${named("Alice", 1)}${named("Bob", 3)}</ul>`), /\n# /);
  const cards = ["Alice", "Bob"].map((name, i) => `<button ref="1_${i + 1}">Play</button><h3>${name}</h3>`).join("\n");
  assert.match(interactiveOnly(cards), /\n# Alice\n<button ref="1_1">Play\n# Bob\n<button ref="1_2">Play$/);
});

test("a short page with several headings keeps each control under its own", () => {
  // Settings, as many apps have them: the switches have no name but the heading above them.
  const part = (heading, control) => `<section><h3>${heading}</h3>${control}</section>`;
  const page = `<body><h1>Settings</h1>${part("Email", '<p>News.</p><input ref="1_1" type="checkbox" checked/>')}${part("SMS", '<p>News.</p><input ref="1_2" type="checkbox"/>')}${part("Account", '<button ref="1_3">Delete</button>')}</body>`;
  assert.equal(interactiveOnly(page).split("\n").slice(1).join("\n"),
    '# Settings\n# Email\n<input ref="1_1" type="checkbox" checked>\n# SMS\n<input ref="1_2" type="checkbox">\n# Account\n<button ref="1_3">Delete');
  // A card with a brand and a name: the heart in front of both is still its own.
  const card = (n, brand, name) => `<li><button ref="1_${n}">♥</button><h3>${brand}</h3><h4>${name}</h4><button ref="1_${n + 1}">Buy</button></li>`;
  assert.match(interactiveOnly(`<ul>${card(1, "Acme", "Hat")}${card(3, "Bolt", "Shoes")}</ul>`), /# Bolt\n<button ref="1_3">♥\n# Shoes\n<button ref="1_4">Buy$/);
});

test("a part of the page with nothing to act on says so", () => {
  assert.match(interactiveOnly("<main><h1>Terms</h1>\n<p>Plain text only.</p></main>"), /^No element on this part of the page/);
});

test("safari_snapshot offers interactiveOnly, after find and before diff", () => {
  const indexSrc = readFileSync(new URL("../index.js", import.meta.url), "utf8");
  const at = indexSrc.indexOf('  "safari_snapshot",');
  const body = indexSrc.slice(at, indexSrc.indexOf("\n);\n", at));
  assert.match(body, /interactiveOnly: z\.boolean\(\)\.optional\(\)/);
  const find = body.indexOf("if (args.find)");
  const only = body.indexOf("if (args.interactiveOnly) return cap(interactiveOnly(result));");
  const diff = body.indexOf("if (!args.diff)");
  assert.ok(find >= 0 && only > find && diff > only, "find first, then interactiveOnly, then diff");
});
