#!/usr/bin/env node
/**
 * Files in the root that somebody outside this repository reads.
 *
 * The server uses none of them, so a mistake in one breaks no other test. It shows as a listing that
 * cannot be built, or as a client that finds no server. The Dockerfile is the example: it copied three
 * modules by name and went on doing so while the server grew to more than twenty.
 *
 *   Dockerfile   Glama builds a server from the Dockerfile in its repository, or from one it infers, to
 *                list its tools.
 *   glama.json   Glama reads from it who may maintain the listing, and looks for it in the root.
 *   mcp.json     Cursor's plugin directory reads the server from it when this repository is submitted.
 *   server.json  The release workflow publishes it to the MCP Registry, and writes the version into it.
 *
 * Run:  node --test test/root-files.test.mjs
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { posix } from "node:path";

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const pkg = JSON.parse(read("package.json"));

/** `entry`, the modules it imports, and the scripts they read from their own folder, all the way down. */
function loadedFrom(entry, found = new Set()) {
  if (found.has(entry)) return found;
  found.add(entry);
  const source = read(entry);
  const imports = [...source.matchAll(/\b(?:from|import)\s*\(?\s*["'](\.{1,2}\/[^"']+)["']/g)];
  const reads = [...source.matchAll(/\bjoin\(__dirname,\s*["']([^"']+\.js)["']\)/g)];
  for (const [, file] of [...imports, ...reads]) loadedFrom(posix.join(posix.dirname(entry), file), found);
  return found;
}

/** Where a file of this repository lands in the image, by the Dockerfile's COPY lines, or null. */
function placeInImage(file, copies) {
  for (const { from, to } of copies) {
    const source = posix.normalize(from);
    const pattern = source.replace(/[.+^${}()|[\]\\]/g, "\\$&").replaceAll("*", "[^/]*").replaceAll("?", "[^/]");
    if (new RegExp(`^${pattern}$`).test(file)) return posix.join(to, posix.basename(file));
    if (file.startsWith(`${source}/`)) return posix.join(to, file.slice(source.length + 1));
  }
  return null;
}

test("the Dockerfile installs on Linux and copies every file the server loads", () => {
  const lines = read("Dockerfile").split("\n");
  const copies = lines
    .filter((line) => line.startsWith("COPY "))
    .flatMap((line) => {
      const words = line.trim().split(/\s+/).slice(1);
      const to = words.pop();
      return words.map((from) => ({ from, to }));
    });
  const entry = JSON.parse(lines.find((line) => line.startsWith("ENTRYPOINT ")).slice("ENTRYPOINT ".length)).at(-1);

  const loaded = loadedFrom(entry);
  assert.ok(loaded.size > 20 && loaded.has("src/mcp-helpers.js"), `the walk from ${entry} found only ${loaded.size} files`);
  const missing = ["package.json", ...loaded].filter((file) => placeInImage(file, copies) !== file);
  assert.deepEqual(missing, [], "the image lacks these files, or holds them in another folder");

  // npm stops with EBADPLATFORM when package.json's "os" leaves out the system it runs on.
  const install = lines.find((line) => /^RUN npm (ci|install)\b/.test(line)) ?? "";
  if (!pkg.os.includes("linux")) assert.match(install, / --force\b/, "npm refuses to install on Linux without --force");
});

test("mcp.json gives a client one server, and it is this package", () => {
  // The directory takes every key below "mcpServers" for a server, and every key of the file itself when
  // there is no "mcpServers". A file with a name and a description next to the command made six of them.
  const config = JSON.parse(read("mcp.json"));
  assert.deepEqual(Object.keys(config), ["mcpServers"]);
  assert.deepEqual(Object.keys(config.mcpServers), ["safari"]);
  const { command, args } = config.mcpServers.safari;
  assert.equal(command, "npx");
  assert.ok(args.includes(pkg.name), `npx starts ${args.join(" ")}, not ${pkg.name}`);
});

test("glama.json names the owner of this repository", () => {
  const { maintainers } = JSON.parse(read("glama.json"));
  const owner = pkg.repository.url.match(/github\.com\/([^/]+)\//)[1];
  assert.ok(maintainers.includes(owner), `${owner} is not among the maintainers`);
});

test("server.json is an entry the MCP Registry takes as it is", () => {
  const server = JSON.parse(read("server.json"));
  // The registry looks for this name in the published package, as "mcpName", and refuses any other.
  assert.equal(server.name, pkg.mcpName);
  assert.ok([...server.description].length <= 100, "the registry allows 100 characters");

  const npm = server.packages.find((entry) => entry.registryType === "npm");
  assert.equal(npm.identifier, pkg.name);
  assert.equal(npm.version, server.version, "one version was changed without the other");
  // It drops a field it does not know without a word, as it dropped "runtime".
  const known = ["registryType", "registryBaseUrl", "identifier", "version", "fileSha256", "runtimeHint",
    "runtimeArguments", "packageArguments", "environmentVariables", "transport"];
  assert.deepEqual(Object.keys(npm).filter((field) => !known.includes(field)), []);
});
