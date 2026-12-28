// `safari-mcp <command>`: Safari from a shell, for scripts, loops, pipes, and agents that do not have the tools.
//
// It talks to the server that is running (endpoint.js) and never starts one, because the extension answers one server only.
// Each command is one call of the steps of safari_run_script (commands.js), so a shell has the tools of an agent, under the
// same rules. What is its own: short names for tabs (tab-names.js), pictures in files, and a number at the end.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { homedir } from "node:os";
import { join } from "node:path";
import { EXIT, help, MOST_SECONDS, parse, SECONDS, Stop, wrong } from "./commands.js";
import { jpegSize, pngSize } from "./image-size.js";
import { savePicture } from "./output-file.js";
import { ACTS_ON_NO_TAB, toolName } from "./registry.js";
import { tabNames } from "./tab-names.js";

const OWN_FOLDER = join(homedir(), ".safari-mcp");
const TOKEN_FILE = join(homedir(), ".safari-mcp-proxy-token");
const PORT = 9224;

// ---------- the server ----------

/** The servers that say they hold a port (endpoint.js), without those that have ended. */
function running() {
  let files = [];
  try { files = readdirSync(OWN_FOLDER).filter((file) => /^host-\d+\.json$/.test(file)); } catch { /* none has ever run */ }
  return files.map((file) => {
    try {
      const host = JSON.parse(readFileSync(join(OWN_FOLDER, file), "utf8"));
      process.kill(host.pid, 0); // it only asks whether the process is there
      return host;
    } catch { return null; }
  }).filter(Boolean);
}

function portOf(flags) {
  if (flags.port) return flags.port;
  const own = Number(process.env.SAFARI_MCP_BRIDGE_PORT);
  if (!flags.profile && own) return own;
  const hosts = running();
  if (flags.profile) {
    const host = hosts.find(({ profile }) => profile === flags.profile);
    if (host) return host.port;
    const others = hosts.map(({ profile }) => profile).filter(Boolean);
    throw new Stop("NO_SERVER", `No server that is running drives the Safari profile ${flags.profile}.${others.length ? ` There is one for ${others.join(" and ")}.` : ""}`);
  }
  if (!hosts.length || hosts.some(({ port }) => port === PORT)) return PORT;
  if (hosts.length === 1) return hosts[0].port;
  throw new Stop("NO_SERVER", `Several servers are running: ${hosts.map(({ port, profile }) => `${port}${profile && ` for the profile ${profile}`}`).join(", ")}.`, "name one with --profile or --port");
}

function send(port, call, seconds) {
  let token = "";
  try { token = readFileSync(TOKEN_FILE, "utf8").trim(); } catch { /* the server says that it does not know this one */ }
  const body = JSON.stringify(call);
  const other = (what) => new Stop("NO_SERVER", `The server on port ${port} ${what}.`, "start the server again, so that both are the installed version");
  return new Promise((done, stop) => {
    const headers = { "content-type": "application/json", "content-length": Buffer.byteLength(body), "x-local-token": token };
    const req = request({ host: "127.0.0.1", port, path: "/cli", method: "POST", agent: false, headers }, (res) => {
      let text = "";
      res.setEncoding("utf8");
      res.on("data", (chunk) => { text += chunk; });
      res.on("error", lost);
      res.on("end", () => {
        if (res.statusCode === 404) return stop(other("does not know the command line, so it is an older one"));
        if (res.statusCode === 400) return stop(other("is of another version than this command"));
        if (res.statusCode === 403) return stop(other("did not accept the token of this account"));
        let reply = null;
        try { reply = JSON.parse(text); } catch { /* another program holds the port */ }
        return res.statusCode === 200 && reply ? done(reply) : stop(other(`does not answer as a Safari MCP server does (${res.statusCode})`));
      });
    });
    const lost = (error) => {
      if (error instanceof Stop) return stop(error);
      if (error.code === "ECONNREFUSED") return stop(new Stop("NO_SERVER", `No Safari MCP server is running on port ${port}.`, "open an agent that uses it, or keep one running with SAFARI_MCP_HTTP=1 safari-mcp"));
      return stop(new Stop("MAYBE_RAN", "The server ended before it answered, and the command may have run.", "look at the page before you repeat it"));
    };
    req.on("error", lost);
    req.setTimeout((seconds + 10) * 1000, () => req.destroy(new Stop("MAYBE_RAN", `The server did not answer within ${seconds + 10} seconds, and the command may have run.`, "look at the page before you repeat it")));
    req.end(body);
  });
}

/**
 * The script that this command is in, or the shell that it was typed into. The process that started it would not do, because
 * a shell makes copies of itself for $(…), a pipe or a loop: the tab of `tab=$(safari-mcp open … -q)` would belong to one of
 * them, and the next line would not find it. A script and a shell at a prompt lead a group of processes. Such a copy does not.
 */
function startedBy(pid = process.ppid) {
  try {
    const line = execFileSync("/bin/ps", ["-o", "ppid=", "-o", "pgid=", "-o", "lstart=", "-p", String(pid)], {
      encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], env: { ...process.env, LC_ALL: "C" }, // a script that changes its language is still the same script
    });
    const [, parent, leader, since] = line.match(/(\d+)\s+(\d+)\s+(.*)/);
    return Number(leader) === pid || Number(parent) <= 1 ? `${pid} since ${since}` : startedBy(Number(parent));
  } catch { return String(pid); }
}

const nameGiven = (flags) => flags.as || process.env.SAFARI_MCP_AS || process.env.CLAUDE_CODE_SESSION_ID;
/** Who is calling: the name it was given, the session of Claude Code, or else the script or the shell. */
const callerOf = (flags, port) => createHash("sha256").update(`${port}|${nameGiven(flags) || startedBy()}`).digest("hex").slice(0, 16);

// ---------- which tab ----------

const NEEDS_NONE = new Set([...ACTS_ON_NO_TAB, "safari_help"]);
/** Whether one of the steps works in a tab before any of them has opened one or gone to one. */
function needsTab(steps) {
  for (const { do: verb = "", receipt, args, ...rest } of steps) {
    const name = toolName(String(verb));
    if (name === "safari_new_tab" || name === "safari_switch_tab") return false;
    const waits = name === "safari_wait" && ({ ...args, ...rest }).ms === undefined;
    if (!receipt && !args?.receipt && (waits || !NEEDS_NONE.has(name))) return true;
  }
  return false;
}

const RECEIPT = /^[\w-]{24,}$/;
const list = (tabs) => tabs.map(({ name, where }) => `\n  ${name}  ${where}`).join("");

/** The tab that somebody calls by its name, or by a receipt that a tool gave out. */
function tabCalled(name, tabs) {
  const tab = tabs.find((one) => one.name === name);
  if (!tab && RECEIPT.test(name)) return { name: "", receipt: name, where: "" };
  if (!tab) throw new Stop("TAB", tabs.length ? `There is no tab ${name}. These are open:${list(tabs)}` : `There is no tab ${name}. None is open.`);
  if (!tab.receipt && tabs.length > 1) {
    throw new Stop("TAB", `The extension did not open ${name}, so nothing tells it from your other tabs.`, "safari-mcp close --all, and one tab at a time until safari-mcp doctor finds the extension connected");
  }
  return tab;
}

function onlyTab(tabs, flags) {
  if (tabs.length === 1) return tabs[0];
  if (tabs.length) throw new Stop("TAB", `Which tab?${list(tabs)}`, "add -t and its name");
  // Some agents start a shell for every command, and then none of them finds the tab of the one before.
  throw new Stop("TAB", "No tab is open.", `safari-mcp open <url>${nameGiven(flags) ? "" : ". A tab that another shell opened needs the same --as <name> in both commands"}`);
}

/** The tab that a command works in, or null. Names stand for receipts wherever a call may have one. */
function placeOf(call, flags, tabs) {
  const { tab: wanted } = flags;
  if (call.url) {
    if (wanted) throw wrong("This opens a tab of its own, so leave --tab out.");
    return null;
  }
  const unnamed = (holder) => { if (typeof holder?.receipt === "string") holder.receipt = tabCalled(holder.receipt, tabs).receipt; };
  for (const step of call.steps || []) [step, step?.args].forEach(unnamed);
  if (wanted || call.receipt) return tabCalled(wanted || call.receipt, tabs);
  if (tabs.length !== 1 && !needsTab(call.steps || [])) return null;
  return onlyTab(tabs, flags);
}

// ---------- what is printed ----------

// A page must not be able to send a terminal commands, which begin with a control character.
// eslint-disable-next-line no-control-regex
const plain = (text) => String(text).replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, "");

/** What was printed for a tool is for an agent, which works with receipts. A shell has names. */
const named = (text, tabs) => tabs.reduce((so, { name, receipt }) => (receipt ? so.replaceAll(receipt, name) : so), text)
  .replace(/("receipt"\s*:\s*)"[\w-]{24,}"/g, '$1"(private)"');

/** Puts a picture in the file it was given, in the format of its name, or in a private one. */
function keep(data, file) {
  const bytes = Buffer.from(data, "base64");
  const png = pngSize(bytes);
  const { width, height } = png || jpegSize(bytes) || {};
  if (!file) return { file: savePicture(bytes, png ? "png" : "jpg"), width, height };
  writeFileSync(file, bytes);
  const wanted = /\.png$/i.test(file) ? "png" : "jpeg";
  if ((wanted === "png") !== Boolean(png)) execFileSync("/usr/bin/sips", ["-s", "format", wanted, file, "--out", file], { stdio: "ignore" });
  return { file, width, height };
}

const say = (line) => { process.stdout.write(`${plain(line)}\n`); };
const tell = (line) => { process.stderr.write(`${plain(line)}\n`); };

/** Prints what came of a command, and returns the number it ends with. */
function report(result, { json: asJson = false, quiet = false } = {}) {
  const { ok, tab, url, title, seconds, answers = [], notes = [], code, message, next } = result;
  const number = ok ? 0 : EXIT[code] ?? 1;
  if (asJson) {
    process.stdout.write(`${JSON.stringify({ ...result, exit: number, answers: answers.map(({ picture, text }) => picture || text) })}\n`);
    return number;
  }
  if (url && !quiet) say([[tab, url].filter(Boolean).join(" "), title && `"${title}"`, `${seconds.toFixed(1)}s`].filter(Boolean).join(" · "));
  for (const { text, picture } of answers) say(picture ? `picture ${picture.file} (${picture.width}x${picture.height})` : text);
  notes.forEach((note) => tell(`note: ${note}`));
  if (!ok) tell(`safari-mcp: ${message}`);
  if (next) tell(`next: ${next}`);
  return number;
}

// ---------- one command ----------

async function close(words, flags, { names, ask }) {
  const open = names.tabs();
  const wanted = flags.all ? open : words.length || flags.tab ? (words.length ? words : [flags.tab]).map((name) => tabCalled(name, open)) : [onlyTab(open, flags)];
  const closed = [];
  const notes = [];
  for (const { name, receipt } of wanted) {
    const reply = await ask({ receipt: receipt || undefined, steps: [{ do: "close_tab" }] });
    const gone = !reply.ok && reply.held.some(({ was, closed: how }) => was === receipt && how); // and not only refused
    notes.push(...names.sync(reply, reply.ok || gone ? name : "").told, ...(gone ? [`${name || "That tab"} was closed already.`] : []));
    if (!reply.ok && !gone) return { ok: false, code: reply.code, ran: reply.ran, message: reply.message, notes, closed };
    closed.push(name || "the tab");
  }
  return { ok: true, answers: [{ text: closed.length ? `closed ${closed.join(" ")}` : "no tab is open" }], notes, closed };
}

async function work(command, words, flags, { names, ask }) {
  const { file, patient, ...call } = await command.call(words, flags);
  const place = command.tabless ? null : placeOf(call, flags, names.tabs());
  const began = Date.now();
  const reply = await ask({ ...call, receipt: place?.receipt || undefined, page: !command.tabless }, patient);
  const seconds = (Date.now() - began) / 1000;
  const { name, told } = names.sync(reply);
  const tabs = names.tabs();
  let unnamed = file;
  const answers = reply.answer.map(({ text, picture }) => {
    if (!picture) return { text: named(text, tabs) };
    const kept = keep(picture, unnamed);
    unnamed = ""; // the first picture is the one that was given a name
    return { picture: kept };
  });
  const { ok, done, code, ran, message, page } = reply;
  const tab = command.tabless ? null : tabs.find((one) => one.name === name) || place;
  return {
    ok, done, tab: tab?.name || undefined, url: page?.url || (ok && tab?.where) || undefined, title: page?.title || undefined, seconds,
    answers, notes: [...told, ...reply.notes.map((note) => named(note, tabs))],
    ...(ok ? {} : { code, ran, message: named(message, tabs) }),
  };
}

/** One command. `root` is the folder of the package, for its manual. It returns the number that the process ends with. */
export async function main(argv, { root }) {
  let flags = { json: argv.includes("--json") };
  let sent = false;
  try {
    const { verb, command, words, flags: given } = parse(argv);
    flags = given;
    if (verb === "help" || verb === "guide") {
      say(verb === "help" ? help(words[0]) : readFileSync(join(root, "skills/safari/references/cli.md"), "utf8").trimEnd());
      return 0;
    }
    const port = portOf(flags);
    const caller = callerOf(flags, port);
    const names = tabNames(join(OWN_FOLDER, "cli"), caller);
    const agent = process.env.CLAUDECODE ? "claude" : (flags.as || process.env.SAFARI_MCP_AS || "").slice(0, 80);
    const ask = (call, patient) => {
      const wanted = flags.timeout || Number(call.timeout) / 1000 || SECONDS;
      const seconds = Math.min(wanted + (patient ? 5 : 0), MOST_SECONDS);
      const known = names.tabs().map(({ receipt }) => receipt).filter(Boolean);
      sent = true;
      return send(port, { task: flags.task, ...call, v: 1, agent, caller, known, timeout: seconds * 1000 }, seconds);
    };
    if (verb === "tabs") {
      const { told } = names.sync(await ask({}));
      const tabs = names.tabs().map(({ name, where: url }) => ({ name, url }));
      return report({ ok: true, answers: [{ text: tabs.map(({ name, url }) => `${name} ${url}`).join("\n") || "no tab is open" }], notes: told, tabs }, flags);
    }
    if (verb === "close") return report(await close(words, flags, { names, ask }), flags);
    const result = await work(command, words, flags, { names, ask });
    if (verb === "open" && flags.quiet && result.tab) result.answers.unshift({ text: result.tab });
    return report(result, flags);
  } catch (error) {
    const known = error instanceof Stop;
    const before = !sent || error.code === "NO_SERVER" ? "Nothing ran. " : "";
    return report({ ok: false, code: known ? error.code : "FAILED", ran: before ? "no" : "maybe", message: `${before}${error.message}`, next: known ? error.next : "" }, flags);
  }
}
