// The commands of `safari-mcp <command>`: which words and flags each of them takes, and the steps it makes of them. The steps
// are those of safari_run_script, so every command does what a tool does. client.js sends them.
import { accessSync, constants, existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { toolName } from "./registry.js";

export const SECONDS = 60;
export const MOST_SECONDS = 110;

/** The number a command ends with, by the word that --json has for it. 0 is that it did what it was asked for. */
export const EXIT = {
  MISS: 1, FAILED: 1, USAGE: 2, NO_SERVER: 3, ASLEEP: 4, SITE_ACCESS: 4, TAB: 5, THREW: 6, SYNTAX: 6, CSP: 7, MAYBE_RAN: 8, SCRIPT_RUNNING: 8, BUSY: 9,
  PAUSED_BY_USER: 10, BLOCKED: 10, PAGE_NOT_OPENED: 11, NO_ANSWER_YET: 11, NO_PAGE: 11, TIMEOUT: 124,
};

/** A command that cannot go on. `code` is one of EXIT, and `next` what to do about it. */
export class Stop extends Error {
  constructor(code, message, next = "") {
    super(message);
    this.code = code;
    this.next = next;
  }
}
export const wrong = (message, next) => new Stop("USAGE", message, next);

// ---------- what the words of a command mean ----------

async function stdin() {
  let text = "";
  process.stdin.setEncoding("utf8");
  for await (const chunk of process.stdin) text += chunk;
  return text;
}
/** A script or JSON: as it is, from stdin (-), or from a file (@file). */
async function code(word) {
  if (word === "-") return stdin();
  if (!word.startsWith("@")) return word;
  const file = resolve(word.slice(1));
  if (!existsSync(file)) throw wrong(`There is no file ${file}.`);
  return readFileSync(file, "utf8");
}
/** What is typed: as it is, or from stdin, where `echo` ends it with a line break that nobody asked for. */
const typed = async (word) => (word === "-" ? (await stdin()).replace(/\r?\n$/, "") : word);

async function json(word) {
  const text = await code(word);
  let given;
  try { given = JSON.parse(text); } catch (error) { given = error; }
  if (given instanceof Error) throw wrong(`That is not JSON: ${given.message}.`, "put it in single quotes, or send it through stdin with -");
  if (!given || typeof given !== "object") throw wrong("That is neither an object nor a list.", "safari-mcp guide shows what this takes");
  return given;
}
/** What safari_run_script takes, or only its steps. */
function script(given) {
  const call = Array.isArray(given) ? { steps: given } : given;
  const { steps = [] } = call;
  if (!Array.isArray(steps) || !steps.every((step) => step && typeof step === "object")) throw wrong('Steps are a list of objects, such as [{"do":"read"}].');
  return call;
}

const REF = /^\d+_(?:[a-z0-9]+_)?\d+$/; // as `see` shows it: 5_12, or 5_ab1_3 in a frame
const SELECTOR = /^[#.[]|[>\]]/;
/** What a word points at: a ref, a selector, or else what a person reads on the page. css= and text= settle a doubt. */
function target(word) {
  const [, kind, rest] = word.match(/^(css|text)=(.*)$/s) || [];
  if (kind) return kind === "css" ? { selector: rest } : { text: rest };
  if (REF.test(word)) return { ref: word };
  return SELECTOR.test(word) ? { selector: word } : { text: word };
}
function field(word) {
  const { ref, selector, text } = target(word);
  if (word.startsWith("text=")) throw wrong("A field is named by its ref or by a selector.", 'safari-mcp see --find "<its label>" shows its ref');
  return ref ? { ref } : { selector: selector ?? text };
}
function until(word, { timeout }) {
  if (/^\d+$/.test(word)) return { do: "wait", ms: Number(word) };
  const { ref, ...sought } = word.startsWith("url=") ? { url: word.slice(4) } : target(word);
  return { do: "wait", ...(ref ? { text: ref } : sought), timeout: timeout && timeout * 1000 };
}

const MODIFIERS = ["cmd", "shift", "alt", "ctrl"];
function key(word) {
  const parts = word.split("+");
  const last = parts.pop();
  const modifiers = parts.map((part) => part.toLowerCase());
  return last && modifiers.length && modifiers.every((one) => MODIFIERS.includes(one)) ? { key: last, modifiers } : { key: word };
}

function pictureFile(word) {
  const file = resolve(word);
  if (!/\.(?:jpe?g|png)$/i.test(file)) throw wrong(`A picture is a .jpg or a .png, and ${word} is neither.`);
  try { accessSync(dirname(file), constants.W_OK); } catch { throw wrong(`There is no folder ${dirname(file)} that this command may write to.`); }
  return file;
}

const read = (flags, selector) => ({ do: "read", selector, maxLength: flags.max, offset: flags.offset, toFile: flags.file });
const see = (flags, selector) => ({
  do: "see", selector, find: flags.find, diff: flags.diff, maxChars: flags.max, toFile: flags.file,
  interactiveOnly: flags.find || flags.diff || flags.all ? undefined : true,
});
function shot({ el, width, full }) {
  if (!el) return { do: "shot", maxWidth: width ?? 800, fullPage: full };
  if (width || full) throw wrong("--el takes a picture of the element as it is, without --width or --full.");
  return { do: "screenshot_element", selector: el };
}

// ---------- the commands ----------

/** Every flag: what it takes (nothing, when it is a switch), what it does (`of` a command that means it its own way), and its letter. */
export const FLAGS = {
  wait: { takes: "text|css|ms", does: "first wait for this" },
  text: { does: "read the text" },
  see: { does: "list what can be clicked or filled in, with its refs", of: { click: "then show what changed on the page" } },
  find: { takes: "A|B", does: "only the lines of the page that contain one of these" },
  diff: { does: "only what changed since the last time" },
  all: { does: "the whole page, not only what can be clicked or filled in", of: { close: "every tab" } },
  eval: { takes: "script", does: "run this in the page and print what it returns" },
  shot: { takes: "file", does: "take a picture" },
  keep: { does: "leave the tab open" },
  max: { takes: "characters", does: "at most this much text", number: true },
  offset: { takes: "characters", does: "go on from here", number: true },
  file: { does: "write the text to a private file and print where it is" },
  until: { does: "run the script again and again until it returns something true" },
  width: { takes: "pixels", does: "the width of the picture (800)", number: true },
  full: { does: "the page from top to bottom" },
  el: { takes: "css", does: "one element" },
  tab: { short: "t", takes: "name", does: "the tab, when more than one is open" },
  as: { takes: "name", does: "who is calling, for agents that work side by side" },
  task: { takes: "words", does: "what this is for, shown to the person" },
  timeout: { takes: "seconds", does: `give up after this long (${SECONDS}, at most ${MOST_SECONDS})`, number: true },
  profile: { takes: "name", does: "the server that drives this Safari profile" },
  port: { takes: "number", does: "the server on this port", number: true },
  json: { does: "one JSON object instead of lines" },
  quiet: { short: "q", does: "only the answer" },
};
const EVERYWHERE = ["tab", "as", "task", "timeout", "profile", "port", "json", "quiet"];

/**
 * Every command: the words it takes ("<needed> [optional] [any…]"), its own flags, what it does, and the call it makes of
 * them. `tabless`: it is about no tab. `patient`: the time it was given is for its wait, and the call around it gets more.
 */
export const COMMANDS = {
  look: {
    words: "<url>", flags: ["wait", "text", "see", "find", "eval", "shot", "keep", "all", "max", "offset", "file", "width", "full", "el"],
    does: "open a page, read it or do what the flags say, and close it",
    async call([url], flags) {
      const file = flags.shot && pictureFile(flags.shot);
      const steps = [];
      if (flags.wait) steps.push(until(flags.wait, flags));
      if (flags.eval) steps.push({ do: "eval", script: await code(flags.eval) });
      if (flags.see || flags.find) steps.push(see(flags));
      if (file) steps.push(shot(flags));
      if (flags.text || !(flags.eval || flags.see || flags.find || file)) steps.push(read(flags));
      return { url, steps, keepOpen: flags.keep, file };
    },
  },
  open: {
    words: "<url>", flags: ["wait"], does: "open a page and keep it, under a short name such as t1",
    call: ([url], flags) => ({ url, steps: flags.wait ? [until(flags.wait, flags)] : [], keepOpen: true }),
  },
  see: {
    words: "[css]", flags: ["find", "diff", "all", "max", "file"], does: "list what can be clicked or filled in, with its refs",
    call: ([selector], flags) => ({ steps: [see(flags, selector)] }),
  },
  read: {
    words: "[css]", flags: ["max", "offset", "file"], does: "print the text of the page, or of one element",
    call: ([selector], flags) => ({ steps: [read(flags, selector)] }),
  },
  click: {
    words: "<text|ref|css>", flags: ["see"], does: "click it",
    call: ([word], { see: look }) => ({ return: "bare", steps: [{ do: "click", ...target(word) }, ...(look ? [{ do: "see", diff: true }] : [])] }),
  },
  fill: {
    words: "<ref|css> <value|->", flags: [], does: "put a value in a field",
    call: async ([at, value]) => ({ return: "bare", steps: [{ do: "fill", ...field(at), value: await typed(value) }] }),
  },
  type: {
    words: "<text|->", flags: [], does: "type where the cursor is",
    call: async ([words]) => ({ return: "bare", steps: [{ do: "type_text", text: await typed(words) }] }),
  },
  key: {
    words: "<key>", flags: [], does: "press a key, such as Enter or cmd+a",
    call: ([word]) => ({ return: "bare", steps: [{ do: "press_key", ...key(word) }] }),
  },
  run: {
    words: "<script|-|@file>", flags: ["until"], does: "run JavaScript in the page and print what it returns",
    async call([word], { until: again, timeout }) {
      const script = await code(word);
      return again ? { patient: true, steps: [{ do: "wait", js: script, timeout: timeout && timeout * 1000 }] } : { steps: [{ do: "eval", script }] };
    },
  },
  shot: {
    words: "[file]", flags: ["width", "full", "el"], does: "take a picture, a .jpg or a .png",
    call: ([word], flags) => ({ file: word && pictureFile(word), steps: [shot(flags)] }),
  },
  wait: {
    words: "<text|css|ms>", flags: [], does: "wait until it is on the page (10 seconds); url=/thanks waits for the address",
    call: ([word], flags) => ({ patient: true, steps: [until(word, flags)] }),
  },
  go: { words: "<url>", flags: [], does: "send the tab to another address", call: ([url]) => ({ steps: [{ do: "go", url }] }) },
  back: { words: "", flags: [], does: "go back", call: () => ({ steps: [{ do: "go_back" }] }) },
  reload: { words: "", flags: [], does: "load the page again", call: () => ({ steps: [{ do: "reload" }] }) },
  do: {
    words: "<json|-|@file>", flags: [], does: "run several steps in one go: a list, or what safari_run_script takes",
    call: async ([word]) => script(await json(word)),
  },
  call: {
    words: "<tool> [json|-|@file]", flags: [], does: "use any tool, by its name",
    async call([tool, word = "{}"]) {
      const args = await json(word);
      if (toolName(tool) === "safari_run_script") return script(args);
      return { return: "bare", steps: [{ do: tool, args }] };
    },
  },
  tools: {
    words: "[word]", flags: [], tabless: true, does: "list the tools, those a word is about, or what one takes",
    call: ([word]) => ({ steps: [{ do: "help", word }] }),
  },
  tabs: { words: "", flags: [], does: "list your open tabs" },
  close: { words: "[name…]", flags: ["all"], does: "close a tab" },
  doctor: { words: "", flags: [], tabless: true, does: "say what is wrong", call: () => ({ steps: [{ do: "doctor" }] }) },
  guide: { words: "", flags: [], does: "print the manual of this version" },
  help: { words: "[command]", flags: [], does: "this list, or the flags of one command" },
};

/** What cli.js sends elsewhere: the commands of the person at this Mac, and of setting it up. */
export const OTHERS = {
  status: "what the agents are doing in Safari", pause: "stop them for a while", resume: "let them go on",
  "show-tabs": "show their tabs", "close-tabs": "close their tabs", block: "keep them out of a site: block mail.example.com",
  setup: "get Safari ready", pair: "the code that connects the extension", skill: "teach Claude the short way: skill install",
};

/** How many letters have to be put in, left out or changed to make one word of another. */
function letters(one, other) {
  let before = Array.from({ length: other.length + 1 }, (_, at) => at);
  for (let i = 1; i <= one.length; i++) {
    const now = [i];
    for (let j = 1; j <= other.length; j++) now[j] = Math.min(before[j] + 1, now[j - 1] + 1, before[j - 1] + (one[i - 1] === other[j - 1] ? 0 : 1));
    before = now;
  }
  return before[other.length];
}
function meant(word, list, before = "") {
  const [nearest] = list.map((name) => ({ name, far: letters(word, name) })).sort((one, other) => one.far - other.far);
  return nearest.far <= 2 ? ` Did you mean ${before}${nearest.name}?` : "";
}

function commandCalled(verb) {
  if (Object.hasOwn(COMMANDS, verb)) return COMMANDS[verb];
  throw wrong(`There is no command ${verb}.${meant(verb, [...Object.keys(COMMANDS), ...Object.keys(OTHERS)])}`, "safari-mcp help");
}

/** The value of a flag, checked. `inline` is what came after an equals sign, and `rest` the words behind the flag. */
function valueOf(flag, inline, rest) {
  const { takes, number } = FLAGS[flag];
  if (!takes) {
    if (inline !== undefined) throw wrong(`--${flag} is a switch and takes nothing.`);
    return true;
  }
  const value = inline ?? (rest.length && !/^--[a-z]/.test(rest[0]) ? rest.shift() : "");
  if (!value) throw wrong(`--${flag} needs a value: ${takes}.`);
  if (!number) return value;
  if (!/^\d+(?:\.\d+)?$/.test(value)) throw wrong(`--${flag} takes a number, and ${value} is none.`);
  return Number(value);
}

/** The command, its words and its flags, or an error that says which of them is wrong. */
export function parse([verb, ...rest]) {
  const command = commandCalled(verb);
  const known = [...command.flags, ...EVERYWHERE];
  const words = [];
  const flags = {};
  while (rest.length) {
    const word = rest.shift();
    if (word === "--") { words.push(...rest.splice(0)); break; }
    const [, dashes, name, inline] = word.match(/^(--?)([a-z][\w-]*)(?:=(.*))?$/is) || [];
    if (!name) { words.push(word); continue; }
    if (["--help", "-h"].includes(word)) return { verb: "help", command: COMMANDS.help, words: [verb], flags: {} };
    const flag = known.find((one) => (dashes === "-" ? FLAGS[one].short === name : one === name));
    if (!flag) throw wrong(`${verb} has no flag ${dashes}${name}.${meant(name, known, "--")}`, `safari-mcp help ${verb} lists them. A word that begins with a dash comes after --`);
    flags[flag] = valueOf(flag, inline, rest);
  }
  const takes = command.words.split(" ").filter(Boolean);
  if (takes[words.length]?.startsWith("<")) throw wrong(`${verb} needs ${takes[words.length]}.`, `safari-mcp help ${verb}`);
  if (words.length > takes.length && !command.words.endsWith("…]")) {
    const together = takes.length ? `put what belongs together in quotes: safari-mcp ${[verb, ...words.slice(0, takes.length - 1)].join(" ")} "${words.slice(takes.length - 1).join(" ")}"` : "";
    throw wrong(`${verb} takes ${takes.length ? `${command.words} and nothing more` : "no words"}.`, together);
  }
  if (flags.timeout > MOST_SECONDS) throw wrong(`--timeout goes up to ${MOST_SECONDS} seconds.`);
  return { verb, command, words, flags };
}

// ---------- help ----------

export function help(verb) {
  const row = (left, right) => `  ${left.padEnd(28)} ${right}`;
  const flag = (name) => {
    const { short, takes, does, of = {} } = FLAGS[name];
    return row(`${short ? `-${short}, ` : ""}--${name}${takes ? ` <${takes}>` : ""}`, of[verb] ?? does);
  };
  if (Object.hasOwn(OTHERS, verb)) return `safari-mcp ${verb}: ${OTHERS[verb]}.`;
  if (verb) {
    const { words, does, flags } = commandCalled(verb);
    return [`safari-mcp ${verb} ${words}`.trimEnd(), `  ${does}`, ...(flags.length ? ["", ...flags.map(flag)] : []), "", "With every command:", ...EVERYWHERE.map(flag)].join("\n");
  }
  return [
    "Safari from a shell, through the Safari MCP server that is running.", "",
    ...Object.entries(COMMANDS).map(([name, { words, does }]) => row(`${name} ${words}`.trimEnd(), does)), "",
    "For the person at this Mac:", ...Object.entries(OTHERS).map(([name, does]) => row(name, does)), "",
    "safari-mcp help <command> lists its flags, and safari-mcp guide prints the manual.",
    "Without a command, safari-mcp is the MCP server itself.",
  ].join("\n");
}
