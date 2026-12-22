import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { SERVER_INSTRUCTIONS, annotationsFor, CLASSIFIED, SECRET_READERS } from "../agent-guide.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const indexSrc = readFileSync(join(root, "index.js"), "utf8");
const registered = new Set([...indexSrc.matchAll(/server\.tool\(\s*"(safari_[a-z_]+)"/g)].map((m) => m[1]));

test("index.js registers the tools this suite reads", () => {
  assert.ok(registered.size > 90, `found only ${registered.size} tools`);
});

test("the server instructions fit what Claude Code keeps (4,096 characters) with room to spare", () => {
  assert.ok(SERVER_INSTRUCTIONS.length < 2000, `instructions grew to ${SERVER_INSTRUCTIONS.length} characters`);
});

// Another part of this release registers it (polish/control); once that is merged this set can go.
const ARRIVING = new Set(["safari_ask_person"]);
const named = [...SERVER_INSTRUCTIONS.matchAll(/safari_[a-z_]+/g)].map((m) => m[0]).filter((n) => !n.endsWith("_"));

test("every tool the instructions name exists", () => {
  assert.ok(named.length >= 8);
  for (const name of named.filter((n) => !ARRIVING.has(n))) {
    assert.ok(registered.has(name), `instructions name ${name}, which index.js does not register`);
  }
});

test("every tool the instructions name is in the core profile, so they are true on a small install too", () => {
  const core = new Set(indexSrc.match(/const _CORE_TOOLS = `([^`]*)`/)[1].trim().split(/\s+/).map((n) => `safari_${n}`));
  for (const name of named.filter((n) => !ARRIVING.has(n))) assert.ok(core.has(name), `${name} is not in _CORE_TOOLS`);
});

test("the instructions teach the one-call look, one search for the tools, and when to turn to the person", () => {
  const search = SERVER_INSTRUCTIONS.split("\n").find((line) => line.includes("ToolSearch"));
  assert.equal(search.match(/safari_[a-z_]+/g).length, 12, "one search loads the usual twelve");
  assert.match(search, /after the conversation was compacted/, "a compacted conversation has lost the definitions");
  assert.match(SERVER_INSTRUCTIONS, /One look at a page is one call: safari_run_script \{url, steps:\[\{do:"read"\}\]\}/);
  assert.match(SERVER_INSTRUCTIONS, /never sleep and evaluate in turns/);
  assert.match(SERVER_INSTRUCTIONS, /only the person can do the next step, such as signing in, ask with safari_ask_person/);
  assert.match(SERVER_INSTRUCTIONS, /PAUSED_BY_USER means they paused browser agents: do not retry or work around it/);
});

test("every parameter the instructions show is one the tool takes", () => {
  const schemaOf = (tool) => {
    const from = indexSrc.indexOf(`  "${tool}",`);
    assert.ok(from > 0, `${tool} is not registered where this test looks`);
    return indexSrc.slice(from, indexSrc.indexOf("server.tool(", from));
  };
  const shown = {
    safari_snapshot: ["find", "interactiveOnly", "diff"], safari_click: ["ref"], safari_fill: ["ref", "value"],
    safari_read_page: ["offset"], safari_screenshot: ["maxWidth"],
  };
  for (const [tool, parameters] of Object.entries(shown)) {
    for (const parameter of parameters) {
      assert.ok(SERVER_INSTRUCTIONS.includes(parameter), `the instructions no longer show ${parameter}`);
      assert.match(schemaOf(tool), new RegExp(`\\n\\s*${parameter}: `), `${tool} takes no ${parameter}`);
    }
  }
});

test("every classified tool exists, so a rename cannot drop its annotations silently", () => {
  for (const name of CLASSIFIED) assert.ok(registered.has(name), `agent-guide.js classifies ${name}, which index.js does not register`);
});

test("index.js passes the instructions to the server and annotates through annotationsFor", () => {
  assert.match(indexSrc, /\{ instructions: SERVER_INSTRUCTIONS \}/);
  assert.match(indexSrc, /const annotations = annotationsFor\(name\);\n\s*if \(annotations\) tool\.update\(\{ annotations \}\);/);
});

test("tools that read session secrets carry no annotation, so no client eases their approval", () => {
  for (const name of SECRET_READERS) assert.equal(annotationsFor(name), undefined, name);
  for (const name of ["safari_get_cookies", "safari_clipboard_read", "safari_network_details", "safari_export_storage"]) {
    assert.ok(SECRET_READERS.has(name), `${name} reads a secret and must stay unannotated`);
  }
});

test("read-only hints only on tools that change nothing", () => {
  const readOnly = [...registered].filter((n) => annotationsFor(n)?.readOnlyHint);
  assert.ok(readOnly.length >= 25);
  const acting = /click|fill|type|press|select_option|select_set|set_|delete|clear|navigate|reload|go_|new_tab|close|switch|upload|drag|scroll|hover|paste|mock|throttle|emulate|resize|evaluate|eval_|run_script|import|submit|replace|dialog|override|start_|wait_for_new_tab/;
  for (const name of readOnly) assert.doesNotMatch(name, acting, `${name} acts on the page but is marked read-only`);
  assert.deepEqual(annotationsFor("safari_snapshot"), { readOnlyHint: true });
  assert.deepEqual(annotationsFor("safari_navigate"), { destructiveHint: false, idempotentHint: true });
  assert.equal(annotationsFor("safari_click"), undefined, "a click keeps the protocol defaults (may be destructive)");
});
