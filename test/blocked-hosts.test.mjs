#!/usr/bin/env node
/**
 * ~/.safari-mcp/blocked-hosts: the sites that the person keeps agents out of. First how the file is read and written, then
 * the wall: what a reply may still tell, and the whole server (fake-extension.mjs) at each of its three doors, which are a
 * tool, a step of safari_run_script, and a command from a shell.
 *
 * Run:  node --test test/blocked-hosts.test.mjs
 */
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { AsyncLocalStorage } from "node:async_hooks";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { blockedBy, blockedHosts, createWall } from "../src/blocked-hosts.js";
import { sleep, startSafari } from "./fake-extension.mjs";

// ---------- the file ----------

const folder = mkdtempSync(join(tmpdir(), "safari-mcp-blocked-"));
after(() => rmSync(folder, { recursive: true, force: true }));
const listOf = (text) => {
  writeFileSync(join(folder, "list"), text);
  return blockedHosts(join(folder, "list"));
};

test("a line is a site with everything under it, however the person writes it", () => {
  const hosts = listOf("\uFEFFbank.example\r\n*.Mail.Example   # my mail\n\nhttps://dana@pay.example:8443/a?b#c\nbücher.example\nlocalhost:3000\n# nothing\nhttps://www.shop.example/login\nwww.com");
  assert.deepEqual(hosts, ["bank.example", "mail.example", "pay.example", "xn--bcher-kva.example", "localhost", "shop.example", "www.com"]);
  const inside = ["https://bank.example/", "http://BANK.example.:81/x", "https://a.b.mail.example", "blob:https://pay.example/1", "https://bücher.example/", "http://localhost:9/", "https://online.shop.example/"];
  const outside = ["https://notbank.example/", "https://bank.example.evil.test/", "https://evil.test/?to=bank.example", "https://other.com/", "about:blank", "", undefined];
  for (const address of inside) assert.notEqual(blockedBy(address, hosts), "", address);
  for (const address of outside) assert.equal(blockedBy(address, hosts), "", address);
});

test("without a file nothing is blocked, and one that cannot be understood stops everything", () => {
  assert.deepEqual(blockedHosts(join(folder, "none")), []);
  assert.throws(() => listOf("good.example\nbank example\n"), { code: "BLOCKED", ran: "no", message: /^BLOCKED: nothing ran\. Line 2 of .* names no site/ });
  assert.throws(() => listOf("bank.example,shop.example"), /Line 1/);
  assert.throws(() => blockedHosts(folder), { code: "BLOCKED", message: /cannot be read \(EISDIR\)/ });
});

/** `safari-mcp block …` for a person whose list says `text`, or who has none. */
async function blocking(text, ...words) {
  const home = mkdtempSync(join(folder, "home-"));
  const list = join(home, ".safari-mcp/blocked-hosts");
  if (text !== null) {
    mkdirSync(join(home, ".safari-mcp"));
    writeFileSync(list, text);
  }
  const ended = await new Promise((done) => {
    execFile(process.execPath, [fileURLToPath(new URL("../cli.js", import.meta.url)), "block", ...words], { env: { PATH: process.env.PATH, HOME: home } },
      (error, out, err) => done({ code: error ? error.code : 0, out, err }));
  });
  let now = null;
  try { now = readFileSync(list, "utf8"); } catch { /* there is still none */ }
  return { ...ended, now, list };
}

test("safari-mcp block puts a site on the list, whatever the list looks like", async () => {
  const first = await blocking(null, "https://www.Bank.example/login?a=1", "mail.example");
  assert.deepEqual([first.code, first.now, first.err], [0, "bank.example\nmail.example\n", ""]);
  assert.equal(statSync(first.list).mode & 0o777, 0o600);
  assert.match(first.out, /^No agent can open bank\.example or mail\.example, or anything under it, from now on\./);

  // Typed by hand, without a line break at the end: a second site in that line would make both of them another one.
  const typed = await blocking("# mine\nintranet.example", "mail.example");
  assert.equal(typed.now, "# mine\nintranet.example\nmail.example\n");

  const known = await blocking("bank.example\n", "pay.bank.example");
  assert.deepEqual([known.code, known.now], [0, "bank.example\n"]);
  assert.match(known.out, /The list had it already/);

  const shown = await blocking("bank.example\n");
  assert.deepEqual([shown.code, shown.out.split("\n")[1]], [0, "  bank.example"]);
});

test("safari-mcp block changes nothing when it is not clear which site is meant", async () => {
  for (const words of [["gmail"], ["bank.example", "bank.example,shop.example"], ["#"], ["the bank"]]) {
    const ended = await blocking(null, ...words);
    assert.deepEqual([ended.code, ended.out, ended.now], [2, "", null], words.join(" "));
    assert.match(ended.err, /^safari-mcp: Nothing was changed\. ".*" is not the address of a site\./);
  }
  const broken = await blocking("the bank\n", "bank.example");
  assert.deepEqual([broken.code, broken.now], [2, "the bank\n"]);
  assert.match(broken.err, /Nothing was changed\. Line 1 of ~\/\.safari-mcp\/blocked-hosts names no site\. Correct that first/);
});

// ---------- what a reply may tell ----------

test("a reply tells nothing of a page on such a site, and every other reply is left as it is", async () => {
  const context = new AsyncLocalStorage();
  const behind = (text) => {
    writeFileSync(join(folder, "list"), text);
    const { guard } = createWall({ file: join(folder, "list"), context, addressOf: () => "https://shop.example/" });
    return async (name, given, args = {}) => {
      const reply = { content: [{ type: "text", text: typeof given === "string" ? given : JSON.stringify(given) }, { type: "text", text: "a note" }] };
      const { content } = await guard(name, async () => reply)(args);
      assert.deepEqual(content[1], reply.content[1]);
      return typeof given === "string" ? content[0].text : JSON.parse(content[0].text);
    };
  };
  const bank = { title: "Dana's account", safeUrl: "https://www.bank.example/account" };
  const shop = { title: "Shop", safeUrl: "https://shop.example/" };
  const hidden = { blocked: "bank.example" };
  const told = behind("bank.example");
  assert.deepEqual(await told("safari_list_tabs", [{ index: 1, ...shop }, { index: 2, ...bank, receipt: "r" }]), [{ index: 1, ...shop }, { index: 2, receipt: "r", ...hidden }]);
  for (const name of ["safari_new_tab", "safari_switch_tab", "safari_click_and_open_popup"]) {
    assert.deepEqual(await told(name, { ...bank, receipt: "r" }), { receipt: "r", ...hidden }, name); // the tab can still be closed
    assert.deepEqual(await told(name, { ...shop, receipt: "r" }), { ...shop, receipt: "r" }, name);
  }
  const ended = { title: "Dana's account", url: "https://www.bank.example/account" };
  const led = { code: "BLOCKED", ran: "yes", message: /^BLOCKED: this call was led to a site where it had to stop\. The person at this Mac keeps agents out of bank\.example\./ };
  for (const name of ["safari_navigate", "safari_navigate_and_read", "safari_click_and_read", "safari_click_and_wait", "safari_fill_and_submit", "safari_go_back", "safari_go_forward", "safari_reload"]) {
    await assert.rejects(told(name, ended), led, name);
    assert.deepEqual(await told(name, { ...ended, url: shop.safeUrl }), { ...ended, url: shop.safeUrl }, name);
  }
  // The older form of safari_run_script: a list of what its steps gave.
  assert.deepEqual(await told("safari_run_script", [{ action: "listTabs", result: [bank, shop] }, { action: "readPage", result: "text" }]),
    [{ action: "listTabs", result: [hidden, shop] }, { action: "readPage", result: "text" }]);
  await assert.rejects(told("safari_run_script", [{ action: "navigate", result: JSON.stringify(ended) }]), led);
  // What a page or a script says is not about where a tab is.
  for (const [name, given] of [["safari_evaluate", ended], ["safari_read_page", { ...shop, text: bank.safeUrl }], ["safari_run_script", "A page"], ["safari_navigate", "Loaded"]]) {
    assert.deepEqual(await told(name, given), given, name);
  }

  // The person edits the list while a call is under way. What it did is not called "nothing".
  const broken = behind("the bank");
  assert.equal(await broken("safari_close_tab", "Tab closed"), "Tab closed");
  await assert.rejects(broken("safari_list_tabs", [shop]), { code: "BLOCKED", ran: "yes", message: /^BLOCKED: this call had to stop\. Line 1 / });
});

// ---------- the whole server ----------

const SHOP = "https://shop.test/basket";
const BANK = "https://www.bank.test/account";
const LEADS = "https://shop.test/pay"; // and its page sends the tab on to the bank
const SECRET = "Balance: 1,204";
const sites = {
  [SHOP]: { title: "Shop", text: "Your basket" },
  [BANK]: { title: "Dana's account", text: SECRET, elements: { "#send": { tag: "BUTTON", text: "Send money" } } },
  [LEADS]: { redirect: BANK },
};
const NOT_THERE = /^BLOCKED: nothing ran\. The person at this Mac keeps agents out of bank\.test\. Do not look for another way in/;
const LED_THERE = /BLOCKED: this call was led to a site where it had to stop\. The person at this Mac keeps agents out of bank\.test\./;

/** The server with its Safari. `block` writes the person's list, and `shell` runs a command of the command line. */
async function withSafari(options, work) {
  const s = await startSafari({ sites, ...options });
  const home = join(s.root, "home");
  const block = (text = "bank.test\n") => { mkdirSync(join(home, ".safari-mcp"), { recursive: true }); writeFileSync(join(home, ".safari-mcp/blocked-hosts"), text); };
  const shell = (...args) => new Promise((done) => {
    execFile(process.execPath, [join(s.root, "app/cli.js"), ...args], {
      env: { PATH: process.env.PATH, HOME: home, SAFARI_MCP_BRIDGE_PORT: String(s.port), SAFARI_MCP_AS: "a shell" },
    }, (error, out, err) => done({ code: error ? error.code : 0, out, err }));
  });
  try { await work({ ...s, block, shell }); } finally { await s.close(); }
}
/** Nothing of the bank came back, and nothing was sent to it. */
function kept({ safari, called }, replies) {
  assert.ok(!JSON.stringify(replies).includes(SECRET), "what the page shows came back");
  const reached = safari.commands.filter(({ type }) => !["new_tab", "close_tab", "list_tabs", "get_tab_receipt"].includes(type));
  assert.deepEqual(reached, [], "a command reached the page");
  assert.ok(!called().includes("osascript"), "AppleScript was tried instead");
}
const receiptIn = ({ text }) => JSON.parse(text).receipt;

for (const [kind, options] of [["with a profile", { profile: "Automation" }], ["without a profile", {}]]) {
  test(`${kind}: no door leads to a blocked site`, () => withSafari(options, async (s) => {
    s.block();
    const replies = [
      await s.call("safari_new_tab", { url: BANK }),
      await s.call("safari_run_script", { url: BANK }),
      await s.call("safari_run_script", { url: BANK, keepOpen: true, steps: [{ do: "shot" }] }),
      await s.call("safari_run_script", { steps: [{ action: "newTab", args: { url: BANK } }, { action: "readPage" }] }),
    ];
    for (const reply of replies.slice(0, 3)) {
      assert.ok(reply.isError);
      assert.match(reply.text, NOT_THERE);
    }
    assert.match(replies[3].text, /BLOCKED: nothing ran/);
    const looked = await s.shell("look", BANK);
    assert.deepEqual([looked.code, looked.out], [10, ""]);
    assert.match(looked.err, /^safari-mcp: BLOCKED: nothing ran\./);
    assert.equal(s.safari.opened.length, 0);
    kept(s, [...replies, looked]);

    // The rest of the web is as it was, and a tab that is elsewhere stays there.
    const receipt = receiptIn(await s.call("safari_new_tab", { url: SHOP }));
    assert.match((await s.call("safari_read_page", { receipt })).text, /Your basket/);
    for (const [name, args] of [
      ["safari_navigate", { url: BANK, receipt }],
      ["safari_navigate_and_read", { url: BANK, receipt }],
      ["safari_run_script", { receipt, steps: [{ do: "go", url: BANK }, { do: "read" }] }],
    ]) assert.match((await s.call(name, args)).text, /BLOCKED: nothing ran/, name);
    assert.equal(s.safari.opened[0].url, SHOP);
  }));

  test(`${kind}: a tab that is on a site when it is blocked can be left, and nothing else`, () => withSafari(options, async (s) => {
    const receipt = receiptIn(await s.call("safari_new_tab", { url: BANK }));
    assert.match((await s.call("safari_read_page", { receipt })).text, /Balance/);
    await s.shell("open", BANK);
    s.safari.commands.length = 0;
    s.block("*.bank.test");
    const replies = [];
    for (const [name, args] of [
      ["safari_read_page", {}], ["safari_snapshot", {}], ["safari_screenshot", {}], ["safari_evaluate", { script: "document.body.innerText" }],
      ["safari_click", { selector: "#send" }], ["safari_get_cookies", {}], ["safari_save_pdf", { path: join(s.root, "page.pdf") }],
      ["safari_run_script", { steps: [{ do: "read" }] }], ["safari_run_script", { steps: [{ do: "wait", js: "document.body.innerText" }] }],
      ["safari_run_script", { steps: [{ do: "wait", text: "Balance" }] }],
    ]) {
      const reply = await s.call(name, { receipt, ...args });
      assert.ok(reply.isError, name);
      assert.match(reply.text, /BLOCKED: nothing ran/, name);
      replies.push(reply);
    }
    for (const args of [["read"], ["run", "document.title"], ["shot"], ["wait", "Balance"]]) {
      const reply = await s.shell(...args);
      assert.equal(reply.code, 10, `${args.join(" ")}: ${reply.err}`);
      replies.push(reply);
    }
    const looked = await s.shell("look", BANK, "--json");
    assert.deepEqual([looked.code, JSON.parse(looked.out).tab], [10, undefined], "it opened nothing, and the tab from before is not what it is about");
    replies.push(looked);
    const listed = await s.call("safari_list_tabs");
    assert.deepEqual(JSON.parse(listed.text).filter((tab) => tab.blocked).map(({ blocked, title, safeUrl }) => ({ blocked, title, safeUrl })), Array(2).fill({ blocked: "bank.test", title: undefined, safeUrl: undefined }));
    kept(s, [...replies, listed]);

    assert.equal((await s.shell("close")).code, 0);
    assert.match((await s.call("safari_navigate", { receipt, url: SHOP })).text, /Shop/);
    assert.match((await s.call("safari_read_page", { receipt })).text, /Your basket/);
    assert.ok(!(await s.call("safari_close_tab", { receipt })).isError);
    assert.equal(s.safari.opened.length, 0);
  }));

  test(`${kind}: a page that leads to a blocked site is where the call ends`, () => withSafari(options, async (s) => {
    s.block();
    const looked = await s.call("safari_run_script", { url: LEADS });
    assert.match(looked.text, /BLOCKED/);
    const asked = await s.shell("open", LEADS);
    assert.equal(asked.code, 10, asked.err);
    assert.equal((await s.shell("close")).code, 0);
    assert.equal(s.safari.opened.length, 0);

    const receipt = receiptIn(await s.call("safari_new_tab", { url: SHOP }));
    const read = await s.call("safari_navigate_and_read", { receipt, url: LEADS });
    assert.match(read.text, LED_THERE);
    assert.match((await s.call("safari_navigate", { receipt, url: LEADS })).text, LED_THERE);
    const then = await s.call("safari_read_page", { receipt });
    assert.match(then.text, NOT_THERE);
    assert.ok(![looked, asked, read, then].some((reply) => JSON.stringify(reply).includes(SECRET)));
    assert.ok(!(await s.call("safari_close_tab", { receipt })).isError);
    assert.equal(s.safari.opened.length, 0);
  }));
}

test("a wait whose tab went over other sites to a blocked one ends there, and does not say what is in the tab", () => withSafari({ profile: "Automation", sites: { ...sites, "https://login.test/": { title: "Login", text: "Who are you?" } } }, async (s) => {
  s.block();
  const receipt = receiptIn(await s.call("safari_new_tab", { url: SHOP }));
  const tab = s.safari.opened.at(-1);
  s.safari.load(tab, "https://login.test/");
  s.safari.before = (type) => {
    if (type !== "get_tab_receipt") return;
    s.safari.before = null;
    setTimeout(() => s.safari.load(tab, BANK), 200);
  };
  const reply = await s.call("safari_wait_for", { receipt, text: "Your order", timeout: 1000 });
  assert.match(reply.text, NOT_THERE);
  assert.ok(!/www\.bank\.test|Dana/.test(reply.text));
}));

test("a new tab at such a site is left alone, whoever opened it", () => withSafari({ profile: "Automation" }, async (s) => {
  s.block();
  await s.call("safari_new_tab", { url: SHOP });
  const waiting = s.call("safari_wait_for_new_tab", { timeout: 5000 });
  for (const began = Date.now(); !s.safari.sent("list_tabs").length && Date.now() - began < 5000;) await sleep(20);
  s.safari.open(BANK);
  const reply = await waiting;
  assert.match(reply.text, LED_THERE);
  assert.ok(!reply.text.includes("Dana"));
  assert.equal(s.safari.sent("switch_tab").length, 0);
}));

test("the tab in front of the person is read when it is elsewhere, and not when it is on a blocked site", () => withSafari({ profile: "Automation" }, async (s) => {
  s.block();
  assert.match((await s.call("safari_read_page")).text, /user\.test/);
  s.safari.load(s.safari.tabs[0], BANK);
  const reply = await s.call("safari_snapshot");
  assert.match(reply.text, NOT_THERE);
  assert.ok(!JSON.stringify(reply).includes("Send money"));
}));

test("a receipt from before the server was started tells its site before it is used", () => withSafari({ profile: "Automation" }, async (s) => {
  s.block();
  const [bank, shop] = [BANK, SHOP].map((url) => s.safari.issue(s.safari.open(url, "an earlier server")));
  assert.match((await s.call("safari_read_page", { receipt: bank })).text, NOT_THERE);
  assert.match((await s.call("safari_read_page", { receipt: shop })).text, /Your basket/);
  assert.equal(s.safari.sent("read_page").length, 1);
}));

test("the extension gets the list with every command, because it alone sees what a page shows inside itself", () => withSafari({ profile: "Automation" }, async (s) => {
  const receipt = receiptIn(await s.call("safari_new_tab", { url: SHOP }));
  const sites = async (text) => {
    s.block(text);
    s.safari.commands.length = 0;
    await s.call("safari_read_page", { receipt });
    return s.safari.sent("read_page").map(({ payload }) => payload.keptOut);
  };
  assert.deepEqual(await sites("bank.test\n*.mail.test # mine\n"), [["bank.test", "mail.test"]]);
  assert.deepEqual(await sites("# nobody\n"), [undefined]);
}));

test("a list that cannot be understood stops what reaches a page, and no more than that", () => withSafari({ profile: "Automation" }, async (s) => {
  const receipt = receiptIn(await s.call("safari_new_tab", { url: SHOP }));
  s.block("the bank\n");
  assert.match((await s.call("safari_read_page", { receipt })).text, /^BLOCKED: nothing ran\. Line 1 of ~\/\.safari-mcp\/blocked-hosts names no site/);
  assert.match((await s.call("safari_new_tab", { url: SHOP })).text, /Line 1/);
  assert.ok(!(await s.call("safari_close_tab", { receipt })).isError);
}));

test("while the person has stopped the agents, a call hears that first, and no page is asked where it is", () => withSafari({ profile: "Automation" }, async (s) => {
  s.block();
  const receipt = receiptIn(await s.call("safari_new_tab", { url: SHOP }));
  assert.equal((await s.shell("open", SHOP)).code, 0);
  const unknown = s.safari.issue(s.safari.open(BANK, "an earlier server"));
  writeFileSync(join(s.root, "home/.safari-mcp/control.json"), JSON.stringify({ v: 1, rev: 1, holds: { user: { until: null, at: Date.now() } } }));
  await sleep(500); // the record is looked at four times a second
  s.safari.commands.length = 0;
  for (const [name, args] of [
    ["safari_new_tab", { url: BANK }], ["safari_navigate", { receipt, url: BANK }], ["safari_read_page", { receipt: unknown }], ["safari_read_page", {}],
  ]) assert.match((await s.call(name, args)).text, /^PAUSED_BY_USER until the user resumes\. The user paused browser agents; nothing was done\./, name);
  for (const args of [["read"], ["go", BANK], ["look", SHOP], ["wait", "basket"]]) {
    const { code, out, err } = await s.shell(...args);
    assert.deepEqual([code, out], [10, ""], args.join(" "));
    assert.match(err, /^safari-mcp: .*PAUSED_BY_USER/, args.join(" "));
  }
  assert.deepEqual(s.safari.commands, []);

  // How things stand can still be asked, and an agent can still close what it opened.
  const looked = await s.shell("doctor");
  assert.equal(looked.code, 0, looked.err);
  assert.match(looked.out, /Pause: ON, until the user resumes/);
  assert.equal((await s.shell("close")).code, 0);
  assert.ok(!(await s.call("safari_close_tab", { receipt })).isError);
  assert.deepEqual(s.safari.opened.map(({ url }) => url), [BANK]);
}));
