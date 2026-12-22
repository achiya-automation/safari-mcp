#!/usr/bin/env node
/**
 * The skill against the code. What it shows are calls of tools and lines for a shell, so the calls go to the server, which
 * says whether it takes them, and the lines run in a shell, before the scripted Safari of fake-extension.mjs. A tool, a
 * parameter, a command, a flag or a limit cannot change without the text that teaches it.
 *
 * Run:  node --test test/skill.test.mjs
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { USUAL_TOOLS } from "../agent-guide.js";
import { COMMANDS, EXIT, FLAGS, MOST_SECONDS, OTHERS, parse, SECONDS } from "../commands.js";
import { OUTPUT_KEEP_MS } from "../output-file.js";
import { parses } from "../script-repair.js";
import { READ_DEFAULT_CHARS } from "../text-window.js";
import { startSafari } from "./fake-extension.mjs";

const CHECKOUT = fileURLToPath(new URL("..", import.meta.url));
const SKILL = join(CHECKOUT, "skills/safari");
const FILES = ["SKILL.md", "references/cli.md", "references/editors.md"];
const source = (file) => readFileSync(join(CHECKOUT, file), "utf8");
const textOf = (file) => source(join("skills/safari", file));

/** The prose of a file, and its blocks of code by their language. */
function partsOf(file) {
  const pieces = textOf(file).split(/^```(\w*)\n/m); // prose, a language, its code, the end of the block, prose …
  return {
    prose: pieces.filter((_, at) => at % 4 === 0).join(""),
    code: (language) => pieces.filter((_, at) => at % 4 === 2 && pieces[at - 1] === language),
  };
}
/** What the prose of a text has in backquotes. */
const quoted = (text) => [...text.matchAll(/`([^`\n]+)`/g)].map(([, code]) => code);
const cli = partsOf("references/cli.md");

// ---------- the server, and a shell beside it ----------

const EXAMPLE = "https://example.com";
let sent = 0;
const search = { tag: "INPUT", value: "" };
const name = { tag: "INPUT", value: "" };
const note = { tag: "TEXTAREA", value: "" };
const plans = { "#pro": { tag: "H2", text: "Pro" }, "#team": { tag: "H2", text: "Team" }, ".price": { tag: "B", text: "12 per month" } };
const sites = {
  [EXAMPLE]: { title: "Example", text: "An example.", elements: plans },
  [`${EXAMPLE}/pricing`]: { title: "Pricing", text: "Pro: 12 per month", elements: plans },
  [`${EXAMPLE}/contact`]: {
    title: "Contact", text: () => (sent ? "Thank you" : "Write to us"),
    elements: { "#name": name, "#send": { tag: "BUTTON", text: "Send", click: () => { sent += 1; } } },
  },
  [`${EXAMPLE}/search`]: {
    title: "Search", text: () => (search.value ? "2 results for lamp" : "Search"),
    elements: { "#q": search, main: { tag: "MAIN", text: "2 results\nLamp, price 40" } },
  },
  [`${EXAMPLE}/notes`]: { title: "Notes", text: "Notes", elements: { "#note": note, tr: { tag: "TR", text: "a row" } } },
};

let s;
before(async () => {
  s = await startSafari({ profile: "Automation", sites });
  mkdirSync(join(s.root, "path"));
  writeFileSync(join(s.root, "path/safari-mcp"), `#!/bin/sh\nexec "${process.execPath}" "${join(CHECKOUT, "cli.js")}" "$@"\n`);
  chmodSync(join(s.root, "path/safari-mcp"), 0o755);
});
after(() => s?.close());

/** Runs lines as a script that somebody starts at a prompt: it stops at the first command that fails, and says with what. */
const shell = (lines) => new Promise((done) => {
  writeFileSync(join(s.root, "example.sh"), `set -e -o pipefail\n${lines}`);
  const env = { PATH: `${join(s.root, "path")}:/usr/bin:/bin`, HOME: join(s.root, "home"), SAFARI_MCP_BRIDGE_PORT: String(s.port) };
  const child = spawn("/bin/bash", ["example.sh"], { cwd: s.root, detached: true, env, stdio: ["ignore", "pipe", "pipe"] });
  let out = "";
  let err = "";
  child.stdout.on("data", (chunk) => { out += chunk; });
  child.stderr.on("data", (chunk) => { err += chunk; });
  child.on("close", (code) => done({ code, out, err }));
});

// ---------- the tools ----------

/** What an example gives a tool. It is written as JavaScript, and a name alone, as in {ref}, stands for some value. */
const anything = new Proxy({}, { has: () => true, get: (_, key) => (key === Symbol.unscopables ? undefined : EXAMPLE) });
const given = (braces) => new Function("some", `with (some) { return (${braces}); }`)(anything);

/** Every call in the prose of a file: `safari_click {ref}`, `{do:"help", word:"pdf"}`, or {text} of the tool before it. */
function callsIn(file) {
  const calls = [];
  let tool = "";
  for (const code of quoted(partsOf(file).prose)) {
    const [, named, braces] = code.match(/^(safari_[a-z_]+)?\s*(\{.*\})?$/) || [];
    tool = named || tool;
    if (!braces) continue;
    const args = given(braces);
    calls.push({ shown: named ? code : `${tool} ${code}`, ...("do" in args ? { tool: "safari_run_script", args: { steps: [args] } } : { tool, args }) });
  }
  return calls;
}

// Another part of this release registers it (polish/control). Once that is merged the server itself says what it takes.
const ARRIVING = { safari_ask_person: ["what", "ref", "receipt"] };

test("every call that the skill shows is one that the server takes", async () => {
  const tools = new Map((await s.tools()).map((tool) => [tool.name, Object.keys(tool.inputSchema.properties)]));
  const calls = FILES.flatMap(callsIn);
  for (const code of partsOf("SKILL.md").code("json")) {
    for (const line of code.trim().split("\n")) calls.push({ shown: line, tool: "safari_run_script", args: JSON.parse(line) });
  }
  assert.ok(calls.length > 25, `only ${calls.length} calls were found`);
  for (const { shown, tool, args } of calls) {
    const takes = tools.get(tool) || ARRIVING[tool];
    assert.ok(takes, `there is no tool for ${shown}`);
    assert.deepEqual(Object.keys(args).filter((key) => !takes.includes(key)), [], shown);
    if (!tools.has(tool)) continue;
    // The server looks at every step before the first one runs. The last one here is none, so nothing runs.
    const { steps = [], receipt, ...call } = tool === "safari_run_script" ? args : { steps: [{ do: tool, args }] };
    if (receipt) call.receipt = "a-receipt-of-the-right-length---";
    const { text } = await s.call("safari_run_script", { ...call, steps: [...steps, { do: "nothing_more" }] });
    assert.match(text, new RegExp(`^Nothing ran\\. Step ${steps.length + 1} \\(nothing_more\\) names no action there is\\.`), shown);
  }
  assert.equal(s.safari.commands.length, 0);
});

test("every tool that the skill names exists, and it loads the ones that the server's instructions load", async () => {
  const names = [...(await s.tools()).map((tool) => tool.name), ...Object.keys(ARRIVING)];
  for (const [word] of FILES.map(textOf).join("\n").matchAll(/\bsafari_[a-z_]*\*?/g)) {
    assert.ok(word.endsWith("*") ? names.some((one) => one.startsWith(word.slice(0, -1))) : names.includes(word), word);
  }
  const [line] = textOf("SKILL.md").match(/^.*ToolSearch.*$/m);
  assert.deepEqual(line.match(/safari_[a-z_]+/g), USUAL_TOOLS);
  // Two ways to find a tool that is not among them.
  const found = await s.call("safari_run_script", { steps: [{ do: "help", word: "pdf" }, { do: "help", tool: "save_pdf" }] });
  assert.match(found.text, /save_pdf/);
  assert.equal(found.isError, false, found.text);
});

test("every script that the skill shows is JavaScript", () => {
  const scripts = [...partsOf("SKILL.md").code("json").flatMap((code) => code.trim().split("\n")).flatMap((line) => JSON.parse(line).steps)
    .map(({ script }) => script).filter(Boolean), ...partsOf("references/editors.md").code("js")];
  assert.equal(scripts.length, 2);
  for (const script of scripts) assert.ok(parses(`(async () => {${script}\n})`), script);
});

// ---------- the command line ----------

test("the list of commands is the one that the command line has", () => {
  const listed = new Map();
  let verb = "";
  for (const line of cli.code("")[0].trimEnd().split("\n")) {
    const [, command, words = ""] = line.match(/^safari-mcp ([a-z]+)(?: (\S.*?))?(?: {2,}.*)?$/) || [];
    if (command) listed.set(verb = command, { words, flags: [] });
    listed.get(verb).flags.push(...[...line.matchAll(/--([a-z]+)/g)].map(([, flag]) => flag));
  }
  assert.deepEqual([...listed.keys()].sort(), Object.keys(COMMANDS).sort());
  for (const [command, { words, flags }] of Object.entries(COMMANDS)) {
    assert.equal(listed.get(command).words, words, command);
    // look has those of read and shot as well, which its lines say in words.
    const shown = command === "look" ? [...listed.get(command).flags, ...COMMANDS.read.flags, ...COMMANDS.shot.flags] : listed.get(command).flags;
    assert.deepEqual([...new Set(shown)].sort(), [...flags].sort(), `the flags of ${command}`);
  }
  const everywhere = Object.keys(FLAGS).filter((flag) => !Object.values(COMMANDS).some(({ flags }) => flags.includes(flag)));
  const [paragraph] = cli.prose.match(/^With every command:.*$/m);
  assert.deepEqual([...paragraph.matchAll(/--([a-z]+)/g)].map(([, flag]) => flag).sort(), everywhere.sort());
});

test("every command in the prose is one, and a word points at what the table says", async () => {
  for (const line of FILES.flatMap((file) => quoted(partsOf(file).prose)).filter((code) => /^safari-mcp /.test(code))) {
    const [, ...words] = line.split(" ");
    if (!Object.hasOwn(OTHERS, words[0])) parse(words);
  }
  const kinds = { "the text that a person reads": "text", "a ref from `see`": "ref", "a CSS selector": "selector" };
  for (const [says, kind] of Object.entries(kinds)) {
    const row = cli.prose.split("\n").find((line) => line.includes(says));
    for (const [, word] of row.matchAll(/`click "?([^`"]+)"?`/g)) {
      const { steps: [step] } = await COMMANDS.click.call([word], {});
      assert.deepEqual(step, { do: "click", [kind]: word });
    }
  }
});

test("the numbers that a command ends with, and the parts of --json, are those that the manual lists", async () => {
  const listed = [...cli.prose.matchAll(/^\| (\d+) \|/gm)].map(([, number]) => Number(number));
  assert.deepEqual(listed, [...new Set([0, ...Object.values(EXIT)])].sort((a, b) => a - b));
  const parts = quoted(cli.prose.match(/^- `--json` prints one object.*$/m)[0]);
  const { out } = await shell(`safari-mcp look ${EXAMPLE} --json\nsafari-mcp click "Not there" --json || true\nsafari-mcp nonsense --json || true`);
  for (const line of out.trim().split("\n")) {
    assert.deepEqual(Object.keys(JSON.parse(line)).filter((part) => !parts.includes(part) && part !== "done"), [], line);
  }
});

test("the examples for a shell do in a shell what they say", async () => {
  const [short] = partsOf("SKILL.md").code("bash");
  const looked = await shell(short);
  assert.equal(looked.code, 0, looked.err);
  const about = 'https://example\\.com/ · "Example" · [\\d.]+s\n';
  assert.match(looked.out, new RegExp(`^${about}An example\\.\n${about}2 lines .*\n.*>Pro<.*\n.*>Team<.*\nExample\n$`));

  const [words, scripts] = cli.code("bash");
  writeFileSync(join(s.root, "count.js"), "return 1 + 1;\n");
  writeFileSync(join(s.root, "note.txt"), "Two lines,\nas they are\n");
  const pointed = await shell(`safari-mcp open ${EXAMPLE}/notes -q\n${words}safari-mcp close\n`);
  assert.equal(pointed.code, 0, pointed.err);
  assert.match(pointed.out, /^t1\nt1 .*\n\["a row"\]\nt1 .*\n2\nt1 .*\nFilled: TEXTAREA\nclosed t1\n$/);
  assert.equal(note.value, "Two lines,\nas they are");

  writeFileSync(join(s.root, "urls.txt"), `${EXAMPLE}/pricing\n${EXAMPLE}/notes\n`);
  const ran = await shell(`${scripts}echo "It costs $price"\n`);
  assert.equal(ran.code, 0, ran.err);
  assert.match(ran.out, /^Pricing\nNotes\n/);
  assert.match(ran.out, /\nLamp, price 40\nclosed t1\nIt costs 12 per month\n$/);
  assert.deepEqual([name.value, sent, search.value], ["Dana", 1, "lamp"]);
  assert.equal(s.safari.opened.length, 0, "every example closes what it opened");
});

// ---------- the limits ----------

test("the numbers that the skill gives are those of the code", () => {
  const number = (file, before) => Number(source(file).match(new RegExp(`${before}([\\d_]+)`))[1].replaceAll("_", ""));
  const script = number("extension/background.js", "EVAL_BUDGET_MS = ") / 1000;
  const text = READ_DEFAULT_CHARS.toLocaleString("en-US");
  const says = {
    "SKILL.md": [
      `is waited for, ${number("index.js", "AUTO_WAIT_DEFAULT_MS = ") / 1000} seconds`,
      `A session has ${number("index.js", 'MCP_MAX_TABS \\|\\| "')} tabs`,
      `It has ${number("batch.js", "Number\\(timeout\\) \\|\\| ") / 1000} seconds, at most 110 with \`{timeout:${number("batch.js", ", 1000\\), ")}}\``,
      `at most ${number("batch.js", "MOST_PICTURES = ")} pictures`,
      `\`safari_read_page\`: ${text} characters`,
      `One script has ${script} seconds`,
    ],
    "references/cli.md": [
      `\`--timeout <seconds>\` (${SECONDS}, at most ${MOST_SECONDS})`,
      `for up to ${number("batch.js", "WAIT_MS = ") / 1000} seconds; url=/thanks`,
      `a picture, ${number("commands.js", "width \\?\\? ")} pixels wide`,
      `silent for ${number("endpoint.js", "SILENT_MS = ")} minutes`,
      `It runs once, for up to ${script} seconds`,
      `comes ${text} characters at a time`,
      `At most ${["no", "one", "two", "three", "four"][number("host.js", "const LOOKS = ")]} pages`,
      OUTPUT_KEEP_MS === 3_600_000 ? "Private files are kept for an hour" : "how long private files are kept",
    ],
  };
  for (const [file, sentences] of Object.entries(says)) {
    for (const sentence of sentences) assert.ok(textOf(file).includes(sentence), `${file} does not say: ${sentence}`);
  }
});

// ---------- the skill as a file ----------

test("it is a skill that Claude Code reads, short and for everybody", () => {
  const [, head, body] = textOf("SKILL.md").match(/^---\n(.*?)^---\n(.*)$/ms);
  assert.match(head, /^name: safari$/m, "the name is that of the folder");
  const [, description] = head.match(/^description: (.*)$/m);
  assert.ok(description.length <= 1024, `the description has ${description.length} characters`);
  assert.doesNotMatch(description, /: | #|^["'&*!|>%@`[{]/, "YAML would read the description as something else");
  assert.ok(textOf("SKILL.md").split("\n").length <= 100, "it is read whole, in every session that uses Safari");
  for (const [, file] of body.matchAll(/\]\((references\/[^)]+)\)/g)) assert.ok(existsSync(join(SKILL, file)), file);
  for (const file of FILES) {
    assert.doesNotMatch(textOf(file), /\/Users\/|mcp__|[\u0590-\u05FF]/, `${file} is for every Mac, in English`);
  }
});

test("the package has these files of the skill, and never the one that a person writes about their Mac", () => {
  const here = readdirSync(SKILL, { recursive: true }).filter((file) => statSync(join(SKILL, file)).isFile() && file !== "references/this-mac.md");
  assert.deepEqual(here.sort(), [...FILES].sort());
  const { files } = JSON.parse(source("package.json"));
  assert.deepEqual(files.filter((file) => file.startsWith("skills")), FILES.map((file) => `skills/safari/${file}`));
  assert.match(source(".gitignore"), /^skills\/safari\/references\/this-mac\.md$/m);
});
