#!/usr/bin/env node
/**
 * Where a word after `safari-mcp` leads. cli.js runs from a folder of its own, beside stand-ins that say that they were
 * loaded and what they were given, so that a word can only ever start the part that it belongs to.
 *
 * Run:  node --test test/cli.test.mjs
 */
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

const CHECKOUT = fileURLToPath(new URL("..", import.meta.url));
const root = realpathSync(mkdtempSync(join(tmpdir(), "safari-mcp-cli-")));
after(() => rmSync(root, { recursive: true, force: true }));
for (const file of ["cli.js", "package.json"]) copyFileSync(join(CHECKOUT, file), join(root, file));

const says = (name) => `console.log(JSON.stringify({ part: "${name}", given: args }));`;
const PARTS = {
  "index.js": `const args = process.argv.slice(2); ${says("server")}`,
  "src/client.js": `export async function main(...args) { ${says("client")} return args[0][0] === "opne" ? 2 : 0; }`,
  "src/pairing.js": `export function printPairingCode(...args) { ${says("pairing")} }`,
  "src/setup.js": `export async function setupCommand(...args) { ${says("setup")} return 1; }`,
  "src/control-client.js": `export async function controlCommand(...args) { ${says("control")} return 1; }`,
  "src/skill-install.js": `export async function skillCommand(...args) { ${says("skill")} }`,
  "src/blocked-hosts.js": `export function blockCommand(...args) { ${says("block")} }`,
};
for (const [file, code] of Object.entries(PARTS)) {
  mkdirSync(dirname(join(root, file)), { recursive: true });
  writeFileSync(join(root, file), code);
}

const run = (...args) => new Promise((done) => {
  execFile(process.execPath, [join(root, "cli.js"), ...args], (error, out, err) => done({ code: error ? error.code : 0, out: out.trim(), err: err.trim() }));
});

test("a word leads to its part, and nothing else is loaded", async () => {
  const where = { root: `${root}/` };
  const words = [
    [[], { part: "server", given: [] }, 0],
    [["--port", "9000"], { part: "server", given: ["--port", "9000"] }, 0], // what an MCP client may add to the server
    [["look", "https://a.test", "-q"], { part: "client", given: [["look", "https://a.test", "-q"], where] }, 0],
    [["opne", "x"], { part: "client", given: [["opne", "x"], where] }, 2],
    [["--help"], { part: "client", given: [["help"], where] }, 0],
    [["pair"], { part: "pairing", given: [] }, 0],
    [["setup"], { part: "setup", given: [] }, 1],
    [["skill", "install", "--project"], { part: "skill", given: [["install", "--project"], where] }, 0],
    [["block", "mail.example.com"], { part: "block", given: [["mail.example.com"]] }, 0],
    [["pair", "--help"], { part: "client", given: [["help", "pair"], where] }, 0], // and not a new code
    ...["status", "pause", "resume", "show-tabs", "close-tabs"].map((word) => [[word, "30"], { part: "control", given: [[word, "30"]] }, 1]),
  ];
  await Promise.all(words.map(async ([args, part, code]) => {
    const ended = await run(...args);
    assert.deepEqual({ code: ended.code, part: JSON.parse(ended.out) }, { code, part }, args.join(" "));
  }));
});

test("the version is the one of the package", async () => {
  const { version } = JSON.parse(readFileSync(join(CHECKOUT, "package.json"), "utf8"));
  for (const word of ["version", "--version", "-v"]) assert.deepEqual(await run(word), { code: 0, out: version, err: "" });
});

test("a part that this installation does not have is said so, and a mistake inside a part is not hidden", async () => {
  rmSync(join(root, "src/setup.js"));
  assert.deepEqual(await run("setup"), {
    code: 2, out: "", err: "safari-mcp: Nothing ran. This installation has no part for setup.\nnext: npm install -g safari-mcp@latest",
  });
  writeFileSync(join(root, "src/setup.js"), 'export function setupCommand() { throw new Error("a mistake"); }');
  const broken = await run("setup");
  assert.equal(broken.code, 1);
  assert.match(broken.err, /Error: a mistake/);
});
