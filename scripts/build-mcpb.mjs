#!/usr/bin/env node
/**
 * Builds safari-mcp.mcpb, the file that connects the Claude app to Safari without a terminal, without
 * Node and without a settings file: the person opens it, reads what it is, and clicks Install.
 *
 * Inside are the server, the packages it needs, and a manifest that starts it with the everyday tools and
 * without asking macOS for anything (extension-only.js). Every release carries the file under this one
 * name, because the app and docs/setup.md open releases/latest/download/safari-mcp.mcpb.
 *
 * Usage: node scripts/build-mcpb.mjs [folder]     writes safari-mcp.mcpb there, or into build/
 *
 * The format: https://github.com/modelcontextprotocol/mcpb/blob/main/MANIFEST.md
 */
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { SETUP_GUIDE } from "../src/setup.js";

export const FILE_NAME = "safari-mcp.mcpb";
const root = fileURLToPath(new URL("../", import.meta.url));
const json = (path) => JSON.parse(readFileSync(join(root, path), "utf8"));

// What the npm package carries and this file has no use for. Whatever else package.json lists comes
// along, so a module that somebody adds to the server tomorrow is not forgotten here.
const LEFT_OUT = [
  "extension/", // Safari takes it from the app, and the server reads one file of it
  "safari-helper", "safari-helper.swift", "safari-helper.entitlements", // never started in the extension-only mode
  "cli.js", "src/client.js", "src/commands.js", "src/tab-names.js", "src/control-client.js", "scripts/postinstall.cjs", // for the terminal
  "skills/safari/SKILL.md", "skills/safari/references/cli.md", "skills/safari/references/editors.md", // for Claude Code
  "README.md", "glama.json",
];

/** What Claude shows before it installs, and how it starts the server. */
export function manifest(pkg = json("package.json")) {
  const [, name, email] = pkg.author.match(/^(.+?) <(.+)>$/);
  return {
    manifest_version: "0.3",
    name: pkg.name,
    display_name: "Safari MCP",
    version: pkg.version,
    description: "Let Claude work in your own Safari, on the sites you're already signed in to.",
    long_description: [
      "Claude opens pages in tabs of its own, reads them, clicks, and fills in forms.",
      "**After Install, ask Claude to set up Safari.** It says one step at a time until Safari is connected.",
      "Needs Safari 18.4 or newer.",
    ].join("\n\n"),
    author: { name, email, url: pkg.homepage },
    repository: { type: pkg.repository.type, url: pkg.repository.url },
    homepage: pkg.homepage,
    documentation: SETUP_GUIDE,
    support: pkg.bugs.url,
    icon: "icon.png",
    server: {
      type: "node",
      entry_point: "mcpb-entry.mjs",
      mcp_config: {
        command: "node",
        args: ["${__dirname}/mcpb-entry.mjs"],
        env: { SAFARI_MCP_TOOLS: "core", SAFARI_MCP_EXTENSION_ONLY: "1" },
      },
    },
    // A person reads these, so they are the ones that say what it does. The server lists the rest itself.
    tools: [
      { name: "safari_setup", description: "Says the one next step until Safari is connected." },
      { name: "safari_new_tab", description: "Opens a page in a tab of its own, beside yours." },
      { name: "safari_snapshot", description: "Sees what is on the page: its text, buttons and fields." },
      { name: "safari_read_page", description: "Reads the text of a page." },
      { name: "safari_click", description: "Clicks a button or a link." },
      { name: "safari_fill", description: "Fills in a field." },
      { name: "safari_screenshot", description: "Takes a picture of the page." },
      { name: "safari_close_tab", description: "Closes its tab when it is done." },
    ],
    tools_generated: true,
    keywords: ["safari", "browser", "web"],
    license: pkg.license,
    // No user_config: Install would show a form, and nothing needs to be filled in.
    compatibility: { platforms: ["darwin"], runtimes: { node: `${pkg.engines.node}.0.0` } },
  };
}

/** The packages the server needs, from the lock file, so that a release holds the versions that were tested. */
function copyPackages(folder) {
  for (const [path, { version, dev, devOptional }] of Object.entries(json("package-lock.json").packages)) {
    if (!path || dev || devOptional) continue;
    const from = join(root, path);
    const installed = existsSync(join(from, "package.json")) && json(join(path, "package.json")).version;
    if (installed !== version) {
      throw new Error(`${path} is ${installed || "missing"} and package-lock.json says ${version}. Run "npm ci", then this again.`);
    }
    cpSync(from, join(folder, path), {
      recursive: true,
      dereference: true,
      // A package inside a package has its own line in the lock file. TypeScript and source maps are for
      // editors: Node does not run TypeScript from a package.
      filter: (source) => !source.slice(from.length).includes("node_modules") && !/\.([cm]?ts|map)$/.test(source),
    });
  }
}

/** Builds the file into `folder` and answers with its path. */
export function build(folder = join(root, "build")) {
  const stage = mkdtempSync(join(tmpdir(), "safari-mcpb-"));
  try {
    const { files } = json("package.json");
    for (const name of ["package.json", "extension/hand.js", ...files.filter((file) => !LEFT_OUT.includes(file))]) {
      cpSync(join(root, name), join(stage, name), { recursive: true });
    }
    cpSync(join(root, "scripts/mcpb-entry.mjs"), join(stage, "mcpb-entry.mjs"));
    cpSync(join(root, "assets/icon-512.png"), join(stage, "icon.png"));
    writeFileSync(join(stage, "manifest.json"), JSON.stringify(manifest(), null, 2) + "\n");
    copyPackages(stage);

    mkdirSync(folder, { recursive: true });
    const file = join(resolve(folder), FILE_NAME);
    rmSync(file, { force: true }); // zip adds to a file that is there
    execFileSync("zip", ["-q", "-r", "-X", file, "."], { cwd: stage });
    return file;
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const file = build(process.argv[2]);
  console.log(`${file}  ${(statSync(file).size / 1e6).toFixed(1)} MB`);
}
