#!/usr/bin/env node
/**
 * `safari-mcp <command>` as a shell sees it: a process for every command, what it prints, and the number it ends with. The
 * server here is a stand-in that answers as endpoint.js does, so that it can also be busy, old, or gone in the middle of a
 * command. How the commands do on the whole server is in command-line.test.mjs.
 *
 * Run:  node --test test/client.test.mjs
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { COMMANDS, EXIT, parse } from "../src/commands.js";
import { jpegSize, pngSize } from "../src/image-size.js";

const CLI = fileURLToPath(new URL("../cli.js", import.meta.url));
const TOKEN = randomBytes(32).toString("hex");
const SHOP = "https://shop.test/basket";
// One pixel, a real JPEG.
const JPEG = "/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AVN//2Q==";
const RECEIPT = /[\w-]{32}/;

const home = mkdtempSync(join(tmpdir(), "safari-mcp-client-"));
const own = join(home, ".safari-mcp");
mkdirSync(own);
writeFileSync(join(home, ".safari-mcp-proxy-token"), `${TOKEN}\n`, { mode: 0o600 });

// ---------- the server ----------

const calls = [];
const open = new Map(); // caller → its tabs
let odd = null; // a test's own way to answer a request
let port = 0;

/** What endpoint.js answers. A script that is one of these words fails in that way. */
const FAILS = {
  BUSY: { ran: "no", message: "Nothing ran: Safari was working for other sessions the whole time." },
  MAYBE_RAN: { ran: "maybe", message: "The page took the script and did not answer." },
  PAUSED_BY_USER: { ran: "no", message: "PAUSED_BY_USER until 14:30. Do not retry." },
  SITE_ACCESS: { ran: "no", message: "SITE_ACCESS_NEEDED: click did not start. Ask the person at this Mac." },
  PAGE_NOT_OPENED: { ran: "yes", message: "PAGE_NOT_OPENED: Safari could not open https://shop.test/ and shows a page of its own there." },
  NO_ANSWER_YET: { ran: "no", message: "NO_ANSWER_YET: nothing ran. No page has come from https://shop.test yet." },
  NO_PAGE: { ran: "no", message: "NO_PAGE: nothing ran. This tab is blank." },
  THREW: { ran: "yes", message: "The script threw Error: no" },
  TIMEOUT: { ran: "yes", message: "The text did not come." },
};
function answer(call) {
  const tabs = open.get(call.caller) || open.set(call.caller, []).get(call.caller);
  let at = tabs.find(({ receipt }) => receipt === call.receipt);
  if (call.url) {
    at = { id: randomBytes(6).toString("hex"), receipt: randomBytes(24).toString("base64url"), url: call.url };
    if (call.keepOpen) tabs.push(at);
  }
  const steps = call.steps || [];
  if (steps[0]?.do === "close_tab") tabs.splice(tabs.indexOf(at), 1);
  const [failure] = steps.map(({ script }) => script).filter((script) => FAILS[script]);
  return {
    ok: !failure, done: failure ? 0 : steps.length, notes: [],
    answer: failure ? [] : steps.map((step) => (step.do === "shot" ? { picture: JPEG } : { text: `[${step.do}]` })),
    ...(failure ? { code: failure, ...FAILS[failure] } : {}),
    ...(at && call.page ? { page: { url: at.url, title: "Basket" } } : {}), ...(at && tabs.includes(at) ? { tab: at.id } : {}),
    tabs, held: call.known.map((was) => ({ was, now: was, closed: tabs.some(({ receipt }) => receipt === was) ? "" : "already" })),
  };
}
const server = createServer((req, res) => {
  let body = "";
  req.on("data", (chunk) => { body += chunk; });
  req.on("end", () => {
    if (odd) return odd(res, body);
    if (req.url !== "/cli" || req.headers["x-local-token"] !== TOKEN) return res.writeHead(403).end();
    calls.push(JSON.parse(body));
    return res.end(JSON.stringify(answer(calls.at(-1))));
  });
});
before(() => new Promise((ready) => { server.listen(0, "127.0.0.1", () => { ({ port } = server.address()); ready(); }); }));
after(() => { server.close(); rmSync(home, { recursive: true, force: true }); });

/** One command, in a process of its own. `as` is who calls, so that tests do not share their tabs. */
const run = (args, { as = "a shell", stdin = "", env = {} } = {}) => new Promise((done) => {
  const child = spawn(process.execPath, [CLI, ...args], { cwd: home, env: { PATH: process.env.PATH, HOME: home, SAFARI_MCP_BRIDGE_PORT: String(port), SAFARI_MCP_AS: as, ...env } });
  let out = "";
  let err = "";
  child.stdout.on("data", (chunk) => { out += chunk; });
  child.stderr.on("data", (chunk) => { err += chunk; });
  child.stdin.end(stdin);
  child.on("close", (code) => done({ code, out: out.trimEnd(), err: err.trimEnd() }));
});
const ran = async (args, options) => {
  const { code, out, err } = await run(args, options);
  assert.equal(code, 0, `${args.join(" ")}: ${err}`);
  return out;
};

// ---------- what a command asks the server for ----------

/** The call that a command makes of its words, as it is sent. */
async function callOf(line) {
  const { command, words, flags } = parse(Array.isArray(line) ? line : line.split(" "));
  return JSON.parse(JSON.stringify(await command.call(words, flags)));
}

test("every command is a few steps of safari_run_script", async () => {
  const script = join(home, "count.js");
  writeFileSync(script, "return 1\n");
  const bare = (step) => ({ return: "bare", steps: [step] });
  const see = { do: "see", interactiveOnly: true };
  const rows = [
    [`look ${SHOP}`, { url: SHOP, steps: [{ do: "read" }] }],
    [`look ${SHOP} --see`, { url: SHOP, steps: [see] }],
    [`look ${SHOP} --wait Total --find Pro|Team --max 900 --shot a.png --width 400 --keep`, {
      url: SHOP, keepOpen: true, file: resolve("a.png"),
      steps: [{ do: "wait", text: "Total" }, { do: "see", find: "Pro|Team", maxChars: 900 }, { do: "shot", maxWidth: 400 }],
    }],
    [["look", SHOP, "--eval", "return 1", "--text"], { url: SHOP, steps: [{ do: "eval", script: "return 1" }, { do: "read" }] }],
    [`look ${SHOP} --shot a.jpg --el h1`, { url: SHOP, file: resolve("a.jpg"), steps: [{ do: "screenshot_element", selector: "h1" }] }],
    [`open ${SHOP} --wait #total`, { url: SHOP, keepOpen: true, steps: [{ do: "wait", selector: "#total" }] }],
    ["see", { steps: [see] }],
    ["see main --all --file", { steps: [{ do: "see", selector: "main", toFile: true }] }],
    ["see --diff", { steps: [{ do: "see", diff: true }] }],
    ["read --offset 20000", { steps: [{ do: "read", offset: 20000 }] }],
    ["read article", { steps: [{ do: "read", selector: "article" }] }],
    [["click", "Sign in", "--see"], { return: "bare", steps: [{ do: "click", text: "Sign in" }, { do: "see", diff: true }] }],
    ["fill 5_12 Dana", bare({ do: "fill", ref: "5_12", value: "Dana" })],
    [["fill", "input", ""], bare({ do: "fill", selector: "input", value: "" })],
    ["type hello", bare({ do: "type_text", text: "hello" })],
    ["key Enter", bare({ do: "press_key", key: "Enter" })],
    ["key Cmd+shift+z", bare({ do: "press_key", key: "z", modifiers: ["cmd", "shift"] })],
    ["key +", bare({ do: "press_key", key: "+" })],
    ["run 1+1", { steps: [{ do: "eval", script: "1+1" }] }],
    [`run @${script}`, { steps: [{ do: "eval", script: "return 1\n" }] }],
    ["run window.ready --until --timeout 30", { patient: true, steps: [{ do: "wait", js: "window.ready", timeout: 30000 }] }],
    ["shot", { steps: [{ do: "shot", maxWidth: 800 }] }],
    ["shot a.jpg --full", { file: resolve("a.jpg"), steps: [{ do: "shot", maxWidth: 800, fullPage: true }] }],
    ["wait 500", { patient: true, steps: [{ do: "wait", ms: 500 }] }],
    [["wait", "url=/thanks", "--timeout", "20"], { patient: true, steps: [{ do: "wait", url: "/thanks", timeout: 20000 }] }],
    [`go ${SHOP}`, { steps: [{ do: "go", url: SHOP }] }],
    ["back", { steps: [{ do: "go_back" }] }],
    ["reload", { steps: [{ do: "reload" }] }],
    ['do [{"do":"read"}]', { steps: [{ do: "read" }] }],
    [["do", JSON.stringify({ url: SHOP, return: "all", steps: [] })], { url: SHOP, return: "all", steps: [] }],
    ['call save_pdf {"path":"/tmp/a.pdf"}', bare({ do: "save_pdf", args: { path: "/tmp/a.pdf" } })],
    ["call safari_list_tabs", bare({ do: "safari_list_tabs", args: {} })],
    ['call run_script {"steps":[{"do":"read"}]}', { steps: [{ do: "read" }] }],
    ["tools pdf", { steps: [{ do: "help", word: "pdf" }] }],
    ["doctor", { steps: [{ do: "doctor" }] }],
  ];
  for (const [line, call] of rows) assert.deepEqual(await callOf(line), call, String(line));
  const shown = new Set(rows.map(([line]) => (Array.isArray(line) ? line : line.split(" "))[0]));
  assert.deepEqual(Object.keys(COMMANDS).filter((verb) => COMMANDS[verb].call && !shown.has(verb)), [], "a command without a row here");
});

test("a word is a ref, a selector, or what a person reads on the page", async () => {
  const kinds = {
    ref: ["5_12", "5_ab1_3"], selector: ["#id", ".price", "[name=q]", "form > button", "css=button"],
    text: ["Sign in", "Save", "5", "Total: 5.00", "text=#1"],
  };
  for (const [kind, words] of Object.entries(kinds)) {
    for (const word of words) assert.deepEqual(Object.keys((await callOf(["click", word])).steps[0]), ["do", kind], word);
  }
  assert.equal((await callOf(["click", "text=#1"])).steps[0].text, "#1");
});

test("a command that is wrong in itself says how it is meant, and is not sent", async () => {
  const wrong = [
    ["opne x", /There is no command opne\. Did you mean open\?/], ["statsu", /Did you mean status\?/], ["frobnicate", /There is no command frobnicate\.$/],
    ["look", /look needs <url>/], [["click", "Sign", "in"], /click takes <text\|ref\|css> and nothing more/, /"Sign in"/],
    [`look ${SHOP} --wiat x`, /look has no flag --wiat\. Did you mean --wait\?/], ["type -hello", /type has no flag -hello/, /comes after --/],
    ["see --find", /--find needs a value: A\|B/], ["read --max many", /--max takes a number, and many is none/], ["see --diff=yes", /--diff is a switch/],
    ["read --timeout 500", /goes up to 110 seconds/], ["shot a.gif", /a \.jpg or a \.png/], ["shot nowhere/a.jpg", /There is no folder .*nowhere/],
    ["shot --el h1 --full", /without --width or --full/], ["run @nowhere.js", /There is no file .*nowhere\.js/], ["do {", /That is not JSON/],
    ["do 5", /neither an object nor a list/], ['do {"steps":5}', /Steps are a list/], [["fill", "text=Mail", "x"], /by its ref or by a selector/, /see --find/],
  ];
  for (const [line, message, next = /./] of wrong) {
    await assert.rejects(callOf(line), (error) => {
      assert.equal(error.code, "USAGE", String(line));
      assert.match(error.message, message);
      assert.match(error.next || ".", next);
      return true;
    });
  }
  // What begins with a dash is a word behind two of them.
  assert.equal((await callOf(["type", "--", "-hello"])).steps[0].text, "-hello");
});

// ---------- the tab ----------

test("look opens, reads and closes in one request, and keeps no name", async () => {
  const before = calls.length;
  assert.match(await ran(["look", SHOP, "--find", "Pay"]), /^https:\/\/shop\.test\/basket · "Basket" · \d+\.\ds\n\[see\]$/);
  assert.equal(calls.length, before + 1);
  assert.ok(!calls.at(-1).keepOpen);
  assert.equal(await ran(["tabs"]), "no tab is open");
});

test("one open tab needs no name, and two do", async () => {
  const as = "two tabs";
  const none = await run(["read"], { as });
  assert.equal(none.code, EXIT.TAB);
  assert.match(none.err, /^safari-mcp: Nothing ran\. No tab is open\.\nnext: safari-mcp open <url>$/);

  assert.match(await ran(["open", SHOP], { as }), /^t1 https:\/\/shop\.test\/basket · "Basket"/);
  await ran(["read"], { as });
  assert.equal(await ran(["open", `${SHOP}/2`, "-q"], { as }), "t2");
  const sent = calls.length;
  const which = await run(["read"], { as });
  assert.equal(which.code, EXIT.TAB);
  assert.match(which.err, /Which tab\?\n {2}t1 {2}https:\/\/shop\.test\/basket\n {2}t2 {2}https:\/\/shop\.test\/basket\/2\nnext: add -t and its name/);
  assert.equal(calls.length, sent, "nothing was sent");

  await ran(["click", "Save", "-t", "t2", "--see"], { as });
  const [first, second] = open.get(calls.at(-1).caller);
  assert.equal(calls.at(-1).receipt, second.receipt);
  // Names stand for receipts inside JSON as well.
  await ran(["do", '[{"do":"read","receipt":"t1"},{"do":"read","args":{"receipt":"t2"}}]', "-t", "t1"], { as });
  assert.deepEqual(calls.at(-1).steps, [{ do: "read", receipt: first.receipt }, { do: "read", args: { receipt: second.receipt } }]);
  const unknown = await run(["read", "-t", "t7"], { as });
  assert.match(unknown.err, /There is no tab t7\. These are open:/);
});

test("callers do not see each other's tabs, and what they keep is private", async () => {
  await ran(["open", SHOP], { as: "one" });
  assert.equal(await ran(["tabs"], { as: "another" }), "no tab is open");
  assert.match(await ran(["tabs"], { as: "another", env: { SAFARI_MCP_AS: "one" } }), /^t1 /);
  assert.match(await ran(["tabs", "--as", "one"], { as: "another" }), /^t1 /);
  const kept = join(own, "cli");
  assert.equal(statSync(kept).mode & 0o777, 0o700);
  for (const file of readdirSync(kept)) assert.equal(statSync(join(kept, file)).mode & 0o777, 0o600, file);
  // The next caller takes away what one left a day ago.
  const [old] = readdirSync(kept);
  utimesSync(join(kept, old), new Date(0), new Date(0));
  await ran(["open", SHOP], { as: "a third" });
  assert.ok(!existsSync(join(kept, old)));
});

test("a script is one caller, also in $(…), in a pipe, in a loop and in another language, where the shell makes a copy of itself", async () => {
  const script = join(home, "basket.sh");
  writeFileSync(script, `mcp() { "${process.execPath}" "${CLI}" "$@"; }
tab=$(mcp open ${SHOP} -q)
mcp read -t "$tab" -q | cat
printf 'Pay\\nPrint\\n' | while read -r word; do mcp click "$word" -q < /dev/null; done
(mcp tabs -q)
LC_ALL=he_IL.UTF-8 mcp tabs -q
echo "$(mcp close | tr a-z A-Z)"
mcp read || echo "ended with $?"
`);
  const env = { PATH: process.env.PATH, HOME: home, SAFARI_MCP_BRIDGE_PORT: String(port) };
  // `detached`: it leads a group of processes, as a script does that is started at a prompt or by launchd.
  const ends = (shell) => new Promise((done) => {
    const child = spawn(shell, [script], { detached: true, env, stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    let err = "";
    child.stdout.on("data", (chunk) => { out += chunk; });
    child.stderr.on("data", (chunk) => { err += chunk; });
    child.on("close", () => done({ out, err }));
  });
  // Two at once, which do not see each other's tabs. The bash of macOS copies itself more often than zsh does.
  for (const { out, err } of await Promise.all([ends("/bin/bash"), ends("/bin/zsh")])) {
    assert.equal(out, `[read]\n[click]\n[click]\nt1 ${SHOP}\nt1 ${SHOP}\nCLOSED T1\nended with ${EXIT.TAB}\n`);
    assert.match(err, /^safari-mcp: Nothing ran\. No tab is open\.\nnext: safari-mcp open <url>\. A tab that another shell opened needs the same --as <name> in both commands\n$/);
  }
});

test("twenty tabs that one caller opens at once get twenty names", async () => {
  const names = await Promise.all(Array.from({ length: 20 }, (_, i) => ran(["open", `${SHOP}/${i}`, "-q"], { as: "twenty" })));
  assert.deepEqual(new Set(names), new Set(Array.from({ length: 20 }, (_, i) => `t${i + 1}`)));
});

test("close takes the name away, and a tab that is gone already is no error", async () => {
  const as = "closing";
  for (const n of [1, 2, 3]) await ran(["open", `${SHOP}/${n}`], { as });
  const tabs = open.get(calls.at(-1).caller);
  assert.equal(await ran(["close", "t2"], { as }), "closed t2");
  assert.match(await ran(["tabs"], { as }), /^t1 \S+\nt3 \S+$/);
  const which = await run(["close"], { as });
  assert.match(which.err, /Which tab\?/);

  odd = (res, body) => res.end(JSON.stringify({ ok: false, answer: [], notes: [], code: "TAB", ran: "no", message: "closed", tabs: tabs.slice(1), held: JSON.parse(body).known.map((was) => ({ was, now: was, closed: was === tabs[0].receipt ? "already" : "" })) }));
  const gone = await run(["close", "t1"], { as });
  odd = null;
  assert.deepEqual(gone, { code: 0, out: "closed t1", err: "note: t1 was closed already." });
  tabs.shift();

  // A tab that the server would not close is still there, under its name.
  odd = (res, body) => res.end(JSON.stringify({ ok: false, answer: [], notes: [], code: "TAB", ran: "no", message: "It is not yours.", tabs, held: JSON.parse(body).known.map((was) => ({ was, now: was, closed: "" })) }));
  const refused = await run(["close", "t3"], { as });
  odd = null;
  assert.deepEqual(refused, { code: EXIT.TAB, out: "", err: "safari-mcp: It is not yours." });
  assert.match(await ran(["tabs"], { as }), /^t3 /);

  assert.equal(await ran(["close", "--all"], { as }), "closed t3");
  assert.equal(await ran(["close", "--all"], { as }), "no tab is open");
  await ran(["open", SHOP], { as });
  assert.match(await ran(["tabs"], { as }), /^t4 /, "a name is never given twice");
});

test("a tab that the server closed is told by its name, and a new receipt takes the old one's place", async () => {
  const as = "moving";
  for (const n of [1, 2]) await ran(["open", `${SHOP}/${n}`], { as });
  const [first, second] = open.get(calls.at(-1).caller);
  const renewed = randomBytes(24).toString("base64url");
  odd = (res) => res.end(JSON.stringify({
    ok: true, answer: [{ text: "read" }], notes: [], done: 1, tab: second.id, page: { url: "https://login.test/sso", title: "Login" },
    tabs: [{ ...second, receipt: renewed }], held: [{ was: first.receipt, now: first.receipt, closed: "4 min ago (nobody used it)" }, { was: second.receipt, now: renewed, closed: "" }],
  }));
  const moved = await run(["read", "-t", "t2"], { as });
  odd = null;
  assert.match(moved.out, /^t2 https:\/\/login\.test\/sso · "Login"/);
  assert.equal(moved.err, "note: t1 was closed 4 min ago (nobody used it).");
  open.get(calls.at(-1).caller).splice(0, 2, { ...second, receipt: renewed });
  await ran(["read"], { as });
  assert.equal(calls.at(-1).receipt, renewed);
});

// ---------- what is said, and the number at the end ----------

test("every way to fail has its number, and says whether anything ran", async () => {
  const as = "failing";
  await ran(["open", SHOP], { as });
  await Promise.all(Object.entries(FAILS).map(async ([word, { message, ran: did }]) => {
    const failed = await run(["run", word], { as });
    assert.deepEqual({ code: failed.code, err: failed.err }, { code: EXIT[word], err: `safari-mcp: ${message}` });
    const { exit, code, ran: said, ok } = JSON.parse((await run(["run", word, "--json"], { as })).out);
    assert.deepEqual({ exit, code, said, ok }, { exit: EXIT[word], code: word, said: did, ok: false });
  }));
});

test("without a server a command says so, and starts none", async () => {
  const { code, out, err } = await run(["look", SHOP], { env: { SAFARI_MCP_BRIDGE_PORT: "1" } });
  assert.deepEqual({ code, out }, { code: 3, out: "" });
  assert.match(err, /^safari-mcp: Nothing ran\. No Safari MCP server is running on port 1\.\nnext: open an agent that uses it/);
});

test("an older server, another version, another account, another program, and a server that ends in the middle", async () => {
  const answers = [
    [(res) => res.writeHead(404).end(), 3, /Nothing ran\. The server on port \d+ does not know the command line, so it is an older one\.\nnext: start the server again/],
    [(res) => res.writeHead(400).end(), 3, /is of another version than this command/],
    [(res) => res.writeHead(403).end(), 3, /did not accept the token of this account/],
    [(res) => res.end("<html>"), 3, /does not answer as a Safari MCP server does \(200\)/],
    [(res) => res.destroy(), 8, /^safari-mcp: The server ended before it answered, and the command may have run\.\nnext: look at the page/],
  ];
  for (const [reply, number, words] of answers) {
    odd = reply;
    const { code, err } = await run(["look", SHOP]);
    odd = null;
    assert.equal(code, number, err);
    assert.match(err, words);
  }
});

test("a value comes from stdin without the line break of echo, and a script as it is", async () => {
  const as = "stdin";
  await ran(["open", SHOP], { as });
  await ran(["fill", "5_1", "-"], { as, stdin: "two\nlines\n" });
  assert.equal(calls.at(-1).steps[0].value, "two\nlines");
  await ran(["run", "-"], { as, stdin: "return 1\n" });
  assert.equal(calls.at(-1).steps[0].script, "return 1\n");
  await ran(["do", "-"], { as, stdin: '[{"do":"read"}]' });
  assert.deepEqual(calls.at(-1).steps, [{ do: "read" }]);
});

test("the time a wait is given is its own, and the call around it gets a little more", async () => {
  const as = "waiting";
  await ran(["open", SHOP], { as });
  assert.equal(calls.at(-1).timeout, 60_000);
  await ran(["read", "--timeout", "20"], { as });
  assert.equal(calls.at(-1).timeout, 20_000);
  await ran(["wait", "Thanks", "--timeout", "20"], { as });
  assert.equal(calls.at(-1).timeout, 25_000);
  await ran(["do", '{"steps":[{"do":"read"}],"timeout":45000}'], { as });
  assert.equal(calls.at(-1).timeout, 45_000);
});

test("a picture goes into the file it was given, in the format of its name, or into a private one", async () => {
  const as = "pictures";
  await ran(["open", SHOP], { as });
  assert.match(await ran(["shot", "a.jpg", "-q"], { as }), /^picture \S+\/a\.jpg \(1x1\)$/);
  assert.deepEqual(jpegSize(readFileSync(join(home, "a.jpg"))), { width: 1, height: 1 });
  await ran(["shot", "a.png"], { as });
  assert.deepEqual(pngSize(readFileSync(join(home, "a.png"))), { width: 1, height: 1 });
  const { answers: [{ file, ...size }] } = JSON.parse(await ran(["shot", "--json"], { as }));
  assert.deepEqual(size, { width: 1, height: 1 });
  assert.ok(file.startsWith(own), file);
  assert.equal(statSync(file).mode & 0o777, 0o600);
});

test("a page cannot send the terminal commands, and no receipt is printed", async () => {
  const as = "careful";
  await ran(["open", SHOP], { as });
  const [{ id, receipt }] = open.get(calls.at(-1).caller);
  const another = randomBytes(24).toString("base64url");
  odd = (res) => res.end(JSON.stringify({
    ok: true, done: 1, notes: [], tab: id, tabs: [{ id, receipt, url: SHOP }], held: [], page: { url: SHOP, title: "Basket\u001b]0;yours\u0007" },
    answer: [{ text: `\u001b[2Jcolumn\tcolumn\n{"receipt": "${receipt}"}\n{"receipt": "${another}"}` }],
  }));
  const { out } = await run(["read"], { as });
  odd = null;
  assert.match(out, /"Basket\]0;yours" · \d\.\ds\n\[2Jcolumn\tcolumn\n\{"receipt": "t1"\}\n\{"receipt": "\(private\)"\}$/);
});

test("--json is one object, and -q only the answer", async () => {
  const as = "json";
  await ran(["open", SHOP], { as });
  const text = await ran(["read", "--json"], { as });
  assert.doesNotMatch(text, RECEIPT);
  const { seconds, ...rest } = JSON.parse(text);
  assert.equal(typeof seconds, "number");
  assert.deepEqual(rest, { ok: true, done: 1, tab: "t1", url: SHOP, title: "Basket", answers: ["[read]"], notes: [], exit: 0 });
  assert.equal(await ran(["read", "-q"], { as }), "[read]");
  assert.deepEqual(JSON.parse(await ran(["tabs", "--json"], { as })).tabs, [{ name: "t1", url: SHOP }]);
  const typo = JSON.parse((await run(["raed", "--json"], { as })).out);
  assert.deepEqual({ ok: typo.ok, code: typo.code, ran: typo.ran, exit: typo.exit }, { ok: false, code: "USAGE", ran: "no", exit: 2 });
});

test("the server hears who calls, and for what", async () => {
  await ran(["look", SHOP, "--task", "Compare the prices"], { as: "nightly" });
  const { task, agent, caller, v } = calls.at(-1);
  assert.deepEqual({ task, agent, v }, { task: "Compare the prices", agent: "nightly", v: 1 });
  assert.equal(caller, createHash("sha256").update(`${port}|nightly`).digest("hex").slice(0, 16));
  // Inside Claude Code every shell of a session is the same caller, and it is Claude who is working.
  await ran(["look", SHOP], { env: { SAFARI_MCP_AS: "", CLAUDECODE: "1", CLAUDE_CODE_SESSION_ID: "session-1" } });
  assert.equal(calls.at(-1).agent, "claude");
  assert.equal(calls.at(-1).caller, createHash("sha256").update(`${port}|session-1`).digest("hex").slice(0, 16));
});

test("a command finds the server that drives a Safari profile", async () => {
  const says = (number, profile, pid = process.pid) => writeFileSync(join(own, `host-${number}.json`), JSON.stringify({ port: number, profile, pid, version: "1" }));
  const none = { env: { SAFARI_MCP_BRIDGE_PORT: "" } };
  const gone = spawn(process.execPath, ["-e", ""]);
  await new Promise((done) => { gone.on("close", done); });
  says(port, "Automation");
  says(2, "Work", gone.pid); // it has ended without taking its file away
  await ran(["look", SHOP], none); // the only one that is running
  await ran(["look", SHOP, "--profile", "Automation"], none);
  const other = await run(["look", SHOP, "--profile", "Work"], none);
  assert.equal(other.code, 3);
  assert.match(other.err, /No server that is running drives the Safari profile Work\. There is one for Automation\./);
  says(2, "Work");
  const which = await run(["look", SHOP], none);
  assert.equal(which.code, 3);
  assert.match(which.err, /Several servers are running: .*2 for the profile Work.*\nnext: name one with --profile or --port/);
  await ran(["look", SHOP, "--port", String(port)], none);
});
