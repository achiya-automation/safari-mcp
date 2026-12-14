#!/usr/bin/env node
/**
 * Token bench: what the reads an agent makes cost, so each release can be compared with the
 * one before it. The Chrome DevTools MCP team tracks tokens per task the same way.
 *
 * Opens each page below in a tab of its own, makes the usual reads, closes the tab, and prints
 * every reply's size in characters and estimated tokens (4 characters a token, English pages).
 * A read the server does not offer (an older version) shows as "n/a".
 *
 * Live Safari only: CI has no Safari window with the extension. Sizes move with the day's pages
 * and with the account that is signed in (Hacker News signed in is a quarter bigger), so compare
 * two runs made one after the other from one profile. docs/token-bench.json holds the run made for
 * the last change to what these reads return.
 *
 * Run:  node scripts/token-bench.mjs [--server path/to/index.js] [--json out.json]
 *                                    [--compare earlier.json] [--dump dir]
 * The server inherits SAFARI_PROFILE and the rest of the environment.
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const PAGES = [
  { name: "wikipedia", url: "https://en.wikipedia.org/wiki/Safari_(web_browser)", find: "WebKit" },
  { name: "github", url: "https://github.com/achiya-automation/safari-mcp", find: "star" },
  { name: "hackernews", url: "https://news.ycombinator.com/", find: "comments" },
];

const args = process.argv.slice(2);
const option = (name) => {
  const at = args.indexOf(name);
  return at >= 0 ? args[at + 1] : undefined;
};
const here = dirname(fileURLToPath(import.meta.url));
const serverPath = resolve(option("--server") || join(here, "..", "index.js"));
const tokens = (chars) => Math.round(chars / 4);

const client = new Client({ name: "safari-mcp-token-bench", version: "1.0.0" });
await client.connect(new StdioClientTransport({
  command: process.execPath,
  args: [serverPath],
  cwd: dirname(serverPath),
  env: { ...process.env },
  stderr: "ignore",
}));

const { tools } = await client.listTools();
const schemaOf = (name) => tools.find((t) => t.name === name)?.inputSchema?.properties || {};
const results = [
  { call: "tools/list (all tool definitions)", chars: JSON.stringify(tools).length },
  { call: "server instructions", chars: (client.getInstructions() || "").length },
];

async function call(name, input) {
  const reply = await client.callTool({ name, arguments: input }, undefined, { timeout: 120000 });
  return (reply.content || []).map((c) => (c.type === "text" ? c.text : "")).join("\n");
}

const snapshotOptions = schemaOf("safari_snapshot");
const dumpDir = option("--dump");
if (dumpDir) mkdirSync(dumpDir, { recursive: true });

for (const page of PAGES) {
  const opened = await call("safari_new_tab", { url: page.url });
  const receipt = (opened.match(/"receipt"\s*:\s*"([^"]+)"/) || [])[1];
  if (!receipt) {
    console.error(`${page.name}: no tab receipt in the reply, skipped`);
    continue;
  }
  try {
    await new Promise((r) => setTimeout(r, 2500));
    const reads = [
      ["snapshot, whole page", "safari_snapshot", { receipt, ...("maxChars" in snapshotOptions ? { maxChars: 0 } : {}) }],
      ["snapshot, default", "safari_snapshot", { receipt }],
      ["snapshot, interactiveOnly", "safari_snapshot", "interactiveOnly" in snapshotOptions ? { receipt, interactiveOnly: true } : null],
      [`snapshot, find "${page.find}"`, "safari_snapshot", "find" in snapshotOptions ? { receipt, find: page.find } : null],
      ["read_page, default", "safari_read_page", { receipt }],
    ];
    for (const [label, tool, input] of reads) {
      if (!input) {
        results.push({ page: page.name, call: label, chars: null });
        continue;
      }
      const text = await call(tool, input);
      results.push({ page: page.name, call: label, chars: text.length });
      if (dumpDir) writeFileSync(join(dumpDir, `${page.name} - ${label.replace(/[^\w]+/g, "-")}.txt`), text);
    }
  } finally {
    await call("safari_close_tab", { receipt }).catch(() => {});
  }
}
await client.close();

const earlier = option("--compare") ? JSON.parse(readFileSync(option("--compare"), "utf8")) : null;
const keyOf = (r) => `${r.page || ""}|${r.call}`;
const before = new Map((earlier?.results || []).map((r) => [keyOf(r), r.chars]));
const cell = (chars) => (chars == null ? "n/a" : `${chars.toLocaleString("en-US")} (~${tokens(chars).toLocaleString("en-US")} tok)`);
console.log(`| page | read | ${earlier ? "before | " : ""}now |`);
console.log(`|---|---|${earlier ? "---|" : ""}---|`);
for (const r of results) {
  const old = before.get(keyOf(r));
  console.log(`| ${r.page || "—"} | ${r.call} | ${earlier ? `${cell(old ?? null)} | ` : ""}${cell(r.chars)} |`);
}
const { version } = JSON.parse(readFileSync(join(dirname(serverPath), "package.json"), "utf8"));
if (option("--json")) writeFileSync(option("--json"), JSON.stringify({ version, at: new Date().toISOString(), results }, null, 2) + "\n");
