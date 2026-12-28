#!/usr/bin/env node
/**
 * The documents are for people, and nobody notices when one of them falls behind the code, except the person who follows it.
 * So what can be counted or looked up is held to the code here: links and their headings, pictures, settings, and the lists of
 * tools. Tool names and their number are in doc-tool-count.test.mjs, the setup guide in setup-guide.test.mjs.
 *
 * Run:  node --test test/docs.test.mjs
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { annotationsFor, SECRET_READERS, USUAL_TOOLS } from "../src/agent-guide.js";

const at = (path, base = "") => new URL(path, new URL(`../${base}`, import.meta.url));
const read = (path) => readFileSync(at(path), "utf8");
const DOCS = readdirSync(at("docs/")).filter((name) => name.endsWith(".md")).map((name) => `docs/${name}`);
const MANUALS = existsSync(at("skills/safari/references/cli.md")) ? ["skills/safari/references/cli.md"] : [];
const withoutCode = (text) => text.replace(/^```[\s\S]*?^```/gm, "");
const index = read("index.js");
const tools = read("docs/tools.md");

/** The part of an address that GitHub makes of each heading. */
function anchors(path) {
  const seen = new Map();
  return withoutCode(read(path)).match(/^#{1,6} .+$/gm).map((line) => {
    const words = line.replace(/^#+ /, "").replace(/\[([^\]]*)\]\([^)]*\)/g, "$1").toLowerCase();
    const name = words.replace(/[^\p{L}\p{N} _-]/gu, "").trim().replace(/ /g, "-");
    const before = seen.get(name) ?? 0;
    seen.set(name, before + 1);
    return before ? `${name}-${before}` : name;
  });
}

test("every link from one document to another leads to a file and to a heading that are there", () => {
  const dead = [];
  for (const from of ["README.md", "SECURITY.md", "CONTRIBUTING.md", ...DOCS, ...MANUALS]) {
    for (const [, link] of withoutCode(read(from)).matchAll(/(?:\]\(|(?:href|src)=")((?!https?:|mailto:)[^)"\s]+)/g)) {
      const [file, heading] = link.split("#");
      const path = file ? at(file, from) : at(from);
      if (!existsSync(path)) dead.push(`${from}: ${link}`);
      else if (heading && !anchors(path.href.slice(at("").href.length)).includes(heading)) dead.push(`${from}: ${link} (no such heading)`);
    }
  }
  assert.deepEqual(dead, []);
});

// The pictures have full addresses, because npm shows this page as well and has no other way to them.
test("every picture of this repository that a document shows is there", () => {
  const { url } = JSON.parse(read("package.json")).repository;
  const raw = `${url.replace("github.com", "raw.githubusercontent.com").replace(/\.git$/, "")}/main/`;
  const missing = ["README.md", ...DOCS].flatMap((from) =>
    [...read(from).matchAll(/https:\/\/raw\.githubusercontent\.com\/[^\s")]+/g)].map(([address]) => address)
      .filter((address) => !address.startsWith(raw) || !existsSync(at(address.slice(raw.length)))));
  assert.deepEqual([...new Set(missing)], []);
});

test("docs/settings.md names every setting that the code reads, and no other", () => {
  // The server's scripts, those that people start by name and the modules behind them.
  const scripts = ["", "src/"].flatMap((folder) => (existsSync(at(folder)) ? readdirSync(at(folder)) : []).map((name) => folder + name)).filter((name) => name.endsWith(".js"));
  const sources = scripts.concat("scripts/postinstall.cjs").map(read).join("\n");
  const inCode = new Set([...sources.matchAll(/(?:\benv\??\.|_bridgePort\(")((?:SAFARI|MCP)_[A-Z_0-9]+)/g)].map(([, name]) => name));
  // An app's own setting, which decides how long it waits for a server to start.
  const inGuide = new Set([...read("docs/settings.md").matchAll(/`((?:SAFARI|MCP)_[A-Z_0-9]+)/g)].map(([, name]) => name).filter((name) => name !== "MCP_TIMEOUT"));
  assert.deepEqual([...inCode].filter((name) => !inGuide.has(name)).sort(), [], "read by the code, and not in the guide");
  assert.deepEqual([...inGuide].filter((name) => !inCode.has(name)).sort(), [], "in the guide, and read by nothing");
});

test("the lists in docs/tools.md are those of the code", () => {
  const [usual, core] = [/in one search[\s\S]*?```text\n([\s\S]*?)```/, /These are in `core`[\s\S]*?```text\n([\s\S]*?)```/]
    .map((list) => list.exec(tools)[1].split(/[\s,]+/).filter(Boolean).sort());
  assert.deepEqual(usual, [...USUAL_TOOLS].sort(), "the tools to load in one search");
  const inCore = /const _CORE_TOOLS = `([\s\S]*?)`/.exec(index)[1].trim().split(/\s+/).sort();
  assert.deepEqual(core, inCore, "the tools of `core`");
  assert.equal(Number(/the (\d+) everyday ones below/.exec(tools)?.[1]), inCore.length, "how many are in `core`");
});

test("docs/tools.md says of how many tools an app is told that it need not ask", () => {
  const registered = [...index.matchAll(/server\.tool\(\s*"(\w+)"/g)].map(([, name]) => name);
  const marked = (mark) => registered.filter((name) => mark(annotationsFor(name) ?? {})).length;
  const row = (words) => Number(new RegExp(`^\\| (\\d+) ${words}`, "m").exec(tools)?.[1]);
  assert.equal(row("that change nothing"), marked((marks) => marks.readOnlyHint));
  assert.equal(row("whose work can be put back"), marked((marks) => !marks.readOnlyHint && marks.destructiveHint === false));
  const words = ["one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten"];
  assert.match(tools, new RegExp(`^\\| ${words[SECRET_READERS.size - 1]} that read secrets`, "m"));
});
