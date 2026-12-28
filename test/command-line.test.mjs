#!/usr/bin/env node
/**
 * The command line on the whole server: cli.js in a process of its own, POST /cli, the steps and the tools behind it, down to
 * the scripted extension of fake-extension.mjs. What a shell sees when the server is busy, old or gone is in client.test.mjs.
 *
 * Run:  node --test test/command-line.test.mjs
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { controlKey } from "../src/control.js";
import { jpegSize } from "../src/image-size.js";
import { signedClient } from "./control-harness.mjs";
import { sleep, startSafari } from "./fake-extension.mjs";

const SHOP = "https://shop.test/basket";
const NEWS = "https://news.test/today";
const LOGIN = "https://login.test/sso";
const LONG = "https://long.test/book";
const sites = () => ({
  [SHOP]: {
    title: "Shop", text: "Your basket\nPay now", vars: { total: 42 },
    elements: {
      "#buy": { tag: "BUTTON", text: "Buy" },
      "#mail": { tag: "INPUT", value: "" },
      "#leave": { tag: "BUTTON", text: "Leave", click: (tab, safari) => safari.load(tab, LOGIN) },
      "#sign-in": { tag: "BUTTON", text: "Sign in", popup: LOGIN },
    },
  },
  [NEWS]: { title: "News", text: "Today" },
  [LOGIN]: { title: "Login", text: "Who are you?" },
  [LONG]: { title: "Book", text: "A line of a long book.\n".repeat(40_000) },
});

/** A shell in the test's own home. `as` tells one from another. */
const shell = (s, as = "a shell") => (args, { stdin = "", port = s.port, stopAfter = null } = {}) => new Promise((done) => {
  const child = spawn(process.execPath, [join(s.root, "app/cli.js"), ...args], {
    cwd: s.root, env: { PATH: process.env.PATH, HOME: join(s.root, "home"), SAFARI_MCP_BRIDGE_PORT: String(port), SAFARI_MCP_AS: as },
  });
  let out = "";
  let err = "";
  child.stdout.on("data", (chunk) => { out += chunk; });
  child.stderr.on("data", (chunk) => { err += chunk; });
  child.stdin.end(stdin);
  void stopAfter?.then(() => child.kill("SIGINT"));
  child.on("close", (code) => done({ code, out: out.trimEnd(), err: err.trimEnd() }));
});
async function withSafari(options, work) {
  const s = await startSafari({ sites: sites(), ...options });
  try { await work(s, shell(s)); } finally { await s.close(); }
}
const lines = (text) => text.split("\n");

const SERVERS = [["with a profile", { profile: "Automation" }], ["without a profile", {}], ["on the shared daemon", { profile: "Automation", http: true }]];
for (const [kind, options] of SERVERS) {
  test(`${kind}: a shell looks at a page, works in a tab, and leaves nothing open`, () => withSafari(options, async (s, run) => {
    const looked = await run(["look", SHOP, "--text", "--eval", "return total", "--shot", "page.jpg"]);
    assert.equal(looked.code, 0, looked.err);
    const [about, ...answers] = lines(looked.out);
    assert.match(about, /^https:\/\/shop\.test\/basket · "Shop" · \d+\.\ds$/);
    assert.deepEqual([answers[0], ...answers.slice(-2)], ["42", "Your basket", "Pay now"]);
    assert.ok(jpegSize(readFileSync(join(s.root, "page.jpg"))));
    assert.equal(s.safari.opened.length, 0, "the page that was looked at is closed");

    assert.match((await run(["open", SHOP])).out, /^t1 https:\/\/shop\.test\/basket · "Shop"/);
    assert.match((await run(["see"])).out, /<button ref="\d+_\d+">Buy/);
    assert.match((await run(["click", "Buy", "--see"])).out, /\nClicked: BUTTON\n/);
    assert.equal((await run(["fill", "#mail", "-"], { stdin: "dana@shop.test\n" })).code, 0);
    assert.equal(s.safari.element(s.safari.opened[0], "#mail").value, "dana@shop.test");
    assert.match((await run(["go", NEWS])).out, /^t1 https:\/\/news\.test\/today · "News"/);
    assert.equal((await run(["read", "-q"])).out, "Today");
    // The server says in a file which port it holds, so a command finds it without being told. And a look at the address
    // that t1 went to leaves t1 a tab of this shell, which can close it.
    const found = await run(["look", NEWS, "-q", ...(options.profile ? ["--profile", options.profile] : [])], { port: "" });
    assert.equal(found.out, "Today", found.err);
    assert.equal((await run(["close"])).out, "closed t1");
    assert.equal(s.safari.opened.length, 0);
    assert.ok(!s.called().includes("osascript"), "Safari itself was left alone");
  }));
}

test("the page a shell left open closes with the app whose server it came through, and stays when the shared daemon ends", async () => {
  for (const [http, open] of [[false, 0], [true, 1]]) {
    await withSafari({ http }, async (s, run) => {
      assert.equal((await run(["open", SHOP])).code, 0);
      await s.quit();
      assert.equal(s.safari.opened.length, open, `http: ${http}`);
    });
  }
});

test("a tab that goes on to another site and a window that a click opens keep their names", () => withSafari({ profile: "Automation" }, async (s, run) => {
  await run(["open", SHOP]);
  const popup = await run(["call", "click_and_open_popup", '{"selector":"#sign-in"}']);
  assert.equal(popup.code, 0, popup.err);
  assert.equal((await run(["tabs"])).out, `t1 ${SHOP}\nt2 ${LOGIN}`);
  assert.equal((await run(["read", "-t", "t2", "-q"])).out, "Who are you?");
  const left = await run(["click", "Leave", "-t", "t1"]);
  assert.match(left.out, /^t1 https:\/\/login\.test\/sso · "Login"/);
  assert.equal(left.err, "note: The tab had moved from https://shop.test to https://login.test/sso.");
  assert.equal((await run(["read", "-t", "t1", "-q"])).out, "Who are you?");
  const { out } = await run(["call", "list_tabs", "-q"]);
  assert.deepEqual(JSON.parse(out).map(({ receipt }) => receipt), [undefined, "t1", "t2"], "receipts are not printed, and the names stand for them");
}));

test("a command that fails ends with its number and says what ran", () => withSafari({ profile: "Automation" }, async (s, run) => {
  await run(["open", SHOP]);
  const fails = async (args, code, says) => {
    const failed = await run(args);
    assert.equal(failed.code, code, `${args.join(" ")}: ${failed.err}`);
    assert.match(failed.err, says);
  };
  await fails(["click", "Nope"], 1, /^safari-mcp: Element not found: Nope \(looked for it for 3 s.*safari-mcp see --find\)\.$/);
  await fails(["run", "throw new Error('no')"], 6, /^safari-mcp: The script threw: no\./);
  await fails(["wait", "Never", "--timeout", "1"], 124, /The text "Never" did not appear/);
  await fails(["call", "extract_nothing"], 2, /Nothing ran\. Step 1 \(extract_nothing\) names no action there is\. safari-mcp tools lists them all\.$/);
  await fails(["call", "evaluate", "{}"], 2, /Nothing ran\./);
  await fails(["look", "shop.test"], 2, /Nothing ran\. `url` has to be a whole web address/);
  // The script of the second step fails, so the third did not run and the first did.
  await fails(["do", '[{"do":"read"},{"do":"eval","script":"throw 1"},{"do":"click","selector":"#leave"}]'], 6, /^safari-mcp: Step 2 of 3 \(eval\): The script threw: 1\..* Step 1 ran; step 3 did not\.$/);
  assert.equal(s.safari.opened[0].url, SHOP);
  // The person closes the tab.
  s.safari.tabs = s.safari.tabs.filter((tab) => !tab.session);
  await fails(["read"], 5, /closed/);
  assert.equal((await run(["tabs"])).out, "no tab is open");
}));

const notGiven = (what, tool) => `safari-mcp: Nothing ran. ${what} needs ${tool}, which the person at this Mac did not give you (SAFARI_MCP_TOOLS): do without it, or ask them to add it.`;

test("a shell holds to the person's list of tools, and may always ask what is wrong and close what it opened", () => withSafari({ profile: "Automation", env: { SAFARI_MCP_TOOLS: "safari_new_tab, safari_snapshot" } }, async (s, run) => {
  assert.match((await run(["open", SHOP])).out, /^t1 /);
  assert.match((await run(["see"])).out, /Buy/);
  s.safari.commands.length = 0;
  for (const [args, what, tool] of [
    [["read"], "Step 1 (read)", "safari_read_page"], // the name that goes into the setting, not the command's
    [["click", "Buy", "--see"], "Step 1 (click)", "safari_click"],
    [["run", "return 1"], "Step 1 (eval)", "safari_evaluate"],
    [["look", NEWS, "--see", "--shot", "page.jpg"], "Step 2 (shot)", "safari_screenshot"],
    [["call", "get_cookies"], "Step 1 (get_cookies)", "safari_get_cookies"],
  ]) {
    const refused = await run(args);
    assert.deepEqual([refused.code, refused.out, refused.err], [10, "", notGiven(what, tool)]);
  }
  assert.deepEqual([s.safari.commands, s.safari.effects], [[], []]);
  assert.equal((await run(["doctor", "-q"])).code, 0);
  assert.equal((await run(["close"])).out, "closed t1");
}));

test("a person who gave no tool that opens a page is not passed by with a shell", () => withSafari({ profile: "Automation", env: { SAFARI_MCP_TOOLS: "safari_read_page" } }, async (s, run) => {
  for (const args of [["open", SHOP], ["look", SHOP]]) {
    const refused = await run(args);
    assert.deepEqual([refused.code, refused.err], [10, notGiven("Opening a page", "safari_new_tab")]);
  }
  assert.deepEqual(s.safari.opened, []);
}));

test("a shell and an agent have tabs of their own, and a receipt hands one over", () => withSafari({ profile: "Automation" }, async (s, run) => {
  const [, receipt] = (await s.call("safari_new_tab", { url: NEWS })).text.match(/"receipt":\s*"([^"]+)"/);
  assert.equal((await run(["tabs"])).out, "no tab is open");
  const none = await run(["read"]);
  assert.equal(none.code, 5);
  assert.match(none.err, /Nothing ran\. No tab is open\./);
  await run(["open", SHOP]);
  assert.match((await s.call("safari_read_page")).text, /Today/, "the agent is still in its own tab");
  assert.match((await shell(s, "another")(["tabs"])).out, /no tab is open/);
  assert.equal((await run(["read", "-t", receipt, "-q"])).out, "Today");
}));

test("a seventh tab closes the oldest, which is told by its name", () => withSafari({ profile: "Automation" }, async (s, run) => {
  for (let n = 1; n <= 6; n++) await run(["open", `${SHOP}?n=${n}`]);
  const seventh = await run(["open", `${SHOP}?n=7`]);
  assert.match(seventh.out, /^t7 /);
  assert.match(seventh.err, /^note: t1 was closed .* ago \(.+\)\.$/);
  assert.deepEqual(lines((await run(["tabs"])).out).map((line) => line.split(" ")[0]), ["t2", "t3", "t4", "t5", "t6", "t7"]);
  assert.equal((await run(["close", "--all"])).out, "closed t2 t3 t4 t5 t6 t7");
  assert.equal(s.safari.opened.length, 0);
}));

test("what may be a secret in an address is not printed", () => withSafari({ profile: "Automation" }, async (s, run) => {
  const { out } = await run(["open", `${SHOP}?token=5up3r-s3cret&page=2`]);
  assert.doesNotMatch(out, /5up3r/);
  assert.doesNotMatch((await run(["tabs"])).out, /5up3r/);
  assert.equal(s.safari.opened[0].url, `${SHOP}?token=5up3r-s3cret&page=2`);
}));

/** What the toolbar's button and the Mac app are told, and what they send: `person(s)("POST ask/a1/done")`. */
function person(s) {
  const send = signedClient(s.port, controlKey(readFileSync(join(s.root, "home/.safari-mcp-bridge-token"), "utf8").trim()));
  return async (line = "GET status") => (await send(line.replace(" ", " /control/v1/"))).body;
}

test("the person reads what a command is for, also when its tab was open before", () => withSafari({ profile: "Automation" }, async (s, run) => {
  const jobs = async () => (await person(s)()).jobs.map(({ agent, host, task }) => [agent, host, task]);
  assert.equal((await run(["open", SHOP])).code, 0);
  assert.deepEqual(await jobs(), [["a shell", "shop.test", null]]);
  assert.equal((await run(["click", "Buy", "--task", "Ordering a keyboard"])).code, 0);
  assert.deepEqual(await jobs(), [["a shell", "shop.test", "Ordering a keyboard"]]);
}));

test("what a shell asks the person stays open between its commands, also without a tab", () => withSafari({ profile: "Automation" }, async (s, run) => {
  const ask = () => run(["call", "safari_ask_person", JSON.stringify({ what: "Plug in the scanner" }), "--timeout", "2"]);
  const tell = person(s);
  assert.notEqual((await ask()).code, 0, "nobody has answered");
  const [first] = (await tell()).asks;
  assert.equal(first?.what, "Plug in the scanner");
  await ask();
  assert.deepEqual((await tell()).asks, [first], "it is the same question, and the person is not called again");
  assert.deepEqual((await tell(`POST ask/${first.id}/done`)).asks, []);
  assert.match((await ask()).out, /^done: the person says it is taken care of/m);
}));

test("Ctrl-C in the shell stops the steps that are still to come", () => withSafari({ profile: "Automation" }, async (s, run) => {
  await run(["open", SHOP]);
  let began;
  const running = new Promise((resolve) => { began = resolve; });
  s.safari.before = (type) => { if (type === "wait_for") began(); };
  await run(["do", '[{"do":"wait","text":"Never","timeout":2000},{"do":"click","selector":"#leave"}]'], { stopAfter: running });
  await sleep(2500);
  assert.equal(s.safari.sent("click").length, 0);
  s.safari.before = null;
  assert.equal((await run(["read", "-q"])).code, 0, "the tab is there for the next command");
}));

test("a pipe that closes early is no error", () => withSafari({ profile: "Automation" }, async (s, run) => {
  await run(["open", LONG]);
  const child = spawn("/bin/sh", ["-c", `"$NODE" "$CLI" read -q --max 1000000 | head -1`], {
    env: { PATH: process.env.PATH, HOME: join(s.root, "home"), SAFARI_MCP_BRIDGE_PORT: String(s.port), SAFARI_MCP_AS: "a shell", NODE: process.execPath, CLI: join(s.root, "app/cli.js") },
  });
  let said = "";
  child.stdout.on("data", (chunk) => { said += chunk; });
  child.stderr.on("data", (chunk) => { said += chunk; });
  await new Promise((done) => { child.on("close", done); });
  assert.equal(said, "A line of a long book.\n");
}));
