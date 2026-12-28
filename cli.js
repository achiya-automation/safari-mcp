#!/usr/bin/env node
// Without a word, `safari-mcp` is the MCP server, as an MCP client starts it. With one it is a command to the server that is
// running. A command never loads index.js, which would start a second server and take the extension away from the first, so
// a slip of the keyboard ends with a hint. Every part is loaded only when it is asked for.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL(".", import.meta.url));
const argv = process.argv.slice(2);
const [word = ""] = argv;

const control = async () => (await import("./src/control-client.js")).controlCommand(argv);
const PARTS = {
  pair: async () => (await import("./src/pairing.js")).printPairingCode(),
  setup: async () => (await import("./src/setup.js")).setupCommand(),
  block: async () => (await import("./src/blocked-hosts.js")).blockCommand(argv.slice(1)),
  skill: async () => (await import("./src/skill-install.js")).skillCommand(argv.slice(1), { root }),
  status: control, pause: control, resume: control, "show-tabs": control, "close-tabs": control,
};

async function command() {
  // `safari-mcp read | head -1` closes the pipe before everything is printed, and that is no mistake.
  process.stdout.on("error", (error) => { if (error.code !== "EPIPE") throw error; });
  if (["version", "--version", "-v"].includes(word)) return console.log(JSON.parse(readFileSync(new URL("package.json", import.meta.url), "utf8")).version);
  const other = Object.hasOwn(PARTS, word);
  const asksHow = argv.some((one) => ["--help", "-h"].includes(one)); // a part would begin its work instead
  if (other && !asksHow) return PARTS[word]();
  return (await import("./src/client.js")).main(other ? ["help", word] : word.startsWith("-") ? ["help"] : argv, { root });
}

if (word && (!word.startsWith("-") || ["--version", "-v", "--help", "-h"].includes(word))) {
  try {
    const number = await command();
    if (number) process.exitCode = number;
  } catch (error) {
    if (error?.code !== "ERR_MODULE_NOT_FOUND") throw error;
    console.error(`safari-mcp: Nothing ran. This installation has no part for ${word}.\nnext: npm install -g safari-mcp@latest`);
    process.exitCode = 2;
  }
} else await import("./index.js");
