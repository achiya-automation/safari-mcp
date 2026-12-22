#!/usr/bin/env node
/**
 * The plugin is what Claude Code installs with one command. It has a small folder of its own, because
 * Claude Code copies the whole plugin folder to the person's Mac and this repository is mostly pictures.
 *
 * That folder says two things that are written elsewhere too: the version, and the skill. A plugin that
 * falls behind on either still installs without a word, so these tests hold them together.
 *
 * Run:  node --test test/plugin.test.mjs
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const json = (...path) => JSON.parse(readFileSync(join(root, ...path), "utf8"));
const pkg = json("package.json");
const marketplace = json(".claude-plugin", "marketplace.json");
const plugin = json("plugins", "safari", ".claude-plugin", "plugin.json");

test("the marketplace offers the plugin that is in this repository", () => {
  // "claude plugin validate" passes a marketplace whose folder is missing, and so would a typo here.
  assert.deepEqual(marketplace.plugins.map(({ name, source }) => [name, source]), [["safari", "./plugins/safari"]]);
  assert.equal(plugin.name, "safari", "people type this name to install it, and update it under the same one");
  assert.ok(!("version" in marketplace.plugins[0]), "Claude Code reads the version from plugin.json and ignores a second one");
});

test("the plugin starts the version of this repository, and is updated together with it", () => {
  // Claude Code keeps a plugin until its version changes, and npx keeps the package it is told to start.
  const { command, args } = plugin.mcpServers.safari;
  assert.deepEqual(
    [plugin.version, command, ...args],
    [pkg.version, "npx", "-y", `${pkg.name}@${pkg.version}`],
    "a release changes both versions in plugins/safari/.claude-plugin/plugin.json",
  );
});

/** Every file under a folder with what it holds. A link stays a link here, and so is no copy: Anthropic's plugin directory refuses one. */
function filesIn(folder) {
  if (!existsSync(folder)) return {};
  return Object.fromEntries(readdirSync(folder, { recursive: true, withFileTypes: true })
    .filter((entry) => !entry.isDirectory() && entry.name !== ".DS_Store")
    .map((entry) => [join(entry.parentPath, entry.name), entry.isSymbolicLink()])
    .map(([file, link]) => [file.slice(folder.length + 1), link ? "(a link)" : readFileSync(file, "utf8")])
    .sort());
}

test("the plugin carries the skills of this repository", (t) => {
  const skills = filesIn(join(root, "skills"));
  if (Object.keys(skills).length === 0) return t.skip("this repository has no skills yet");
  assert.deepEqual(filesIn(join(root, "plugins", "safari", "skills")), skills,
    "copy them again: rm -rf plugins/safari/skills && cp -R skills plugins/safari/skills");
});
