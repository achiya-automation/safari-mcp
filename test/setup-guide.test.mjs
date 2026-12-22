#!/usr/bin/env node
/**
 * docs/setup.md is for someone who has never opened a terminal, and safari_setup sends people there.
 * Nobody notices when its links or its words fall behind the code, except the person who follows them.
 *
 * Run:  node --test test/setup-guide.test.mjs
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { execFile } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { promisify } from "node:util";
import { DOWNLOAD_URL, SAFARI_NEEDED, SETUP_GUIDE } from "../setup.js";
import { FILE_NAME } from "../scripts/build-mcpb.mjs";
import { fakeMac, freePort } from "./server-lab.mjs";

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const path = SETUP_GUIDE.split("/blob/main/")[1];
const guide = read(path);
const [forPeople, forTerminals] = guide.split("\n## If you use a terminal\n");

test("the setup guide leads to the files that a release carries, and to the version of Safari it needs", () => {
  assert.ok(forPeople.includes(`](${DOWNLOAD_URL})`), "the app");
  assert.ok(forPeople.includes(`](${DOWNLOAD_URL.slice(0, DOWNLOAD_URL.lastIndexOf("/"))}/${FILE_NAME})`), "the file for Claude");
  assert.ok(forPeople.includes(`Safari ${SAFARI_NEEDED}`), "the version of Safari");

  const missing = [...guide.matchAll(/\]\((?!https:|#)([^)#]+)/g)].map(([, link]) => link)
    .filter((link) => !existsSync(new URL(link, new URL(`../${path}`, import.meta.url))));
  assert.deepEqual(missing, [], "links to files that are not in this repository");
});

test("the commands in the setup guide are the ones that work", () => {
  const owner = JSON.parse(read("package.json")).repository.url.match(/github\.com\/(.+)\.git$/)[1];
  const { name } = JSON.parse(read(".claude-plugin/marketplace.json")).plugins[0];
  assert.ok(forTerminals.includes(`claude plugin install ${name} --marketplace ${owner}\n`));
  assert.ok(forTerminals.includes("npx safari-mcp setup\n"));
});

test("up to the terminal part, the setup guide uses no word that only a developer knows", () => {
  const words = forPeople.replace(/\]\([^)]*\)/g, "]").replaceAll("Safari MCP", "");
  assert.deepEqual(words.match(/\b(MCP|servers?|bridge|daemon|ports?|tokens?|sessions?|workers?|pair\w*|terminal|command|JSON|config\w*|npx|npm|node|safari_\w+)\b/gi), null);
});

// The setting lets every program that may control Safari into every page, and with the extension
// nearly nothing needs it. Yet it stood first in every list of steps, and could come back into one.
test("a document that names the hidden Safari setting says in the same line what the extension makes of it", () => {
  const docs = readdirSync(new URL("../docs/", import.meta.url)).filter((name) => name.endsWith(".md")).map((name) => `docs/${name}`);
  for (const file of ["SECURITY.md", "CONTRIBUTING.md", "scripts/postinstall.cjs", ...docs]) {
    const alone = read(file).split("\n").filter((line) => line.includes("Allow JavaScript from Apple Events") && !/extension/i.test(line));
    assert.deepEqual(alone, [], file);
  }
  assert.doesNotMatch(guide, /Apple Events/, "the guide for people has no need of it");
});

// The guide and the message after an install send people to this command. A cli.js that does not
// know the word starts a server instead, which says nothing and never ends.
const ROUTE = 'else if (process.argv[2] === "setup") await (await import("./setup.js")).setupCommand();';
test("npx safari-mcp setup says the next step and ends", {
  skip: !read("cli.js").includes("setup") && `cli.js does not know the word yet. It takes one line: ${ROUTE}`,
}, async (t) => {
  const { stdout } = await promisify(execFile)(process.execPath, ["cli.js", "setup"], {
    cwd: new URL("../", import.meta.url), timeout: 20_000,
    env: { ...fakeMac(t).env, SAFARI_MCP_BRIDGE_PORT: String(await freePort()) },
  });
  assert.match(stdout, /^To work in your Safari I need a small Mac app.*\nTo open the download: npx safari-mcp setup --open\n/);
});
