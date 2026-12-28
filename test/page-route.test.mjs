#!/usr/bin/env node
/**
 * The page tools (cookies, storage, console, network, metadata, uploads and the rest of
 * _PAGE_TOOLS in index.js) run their page scripts through the Safari extension.
 *
 * They used to go through AppleScript only, which needs "Allow JavaScript from Apple Events": a
 * switch in Safari's hidden Developer settings, off on every new Mac. There all of them failed with
 * "Tab tracking lost during runJS", on any page, for a user who had done everything the README asks
 * for except that switch (22.12.26).
 *
 * Part 1 runs every page tool of the real safari.js inside a route and checks that each of its
 * scripts reaches the route, that none goes to osascript, and that each is an expression: the
 * extension runs it through eval, or, where a page refuses eval, as `return (<script>)`.
 * Part 2 runs the real routing code of index.js against a fake extension.
 *
 * Run:  node --test test/page-route.test.mjs
 */
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import vm from "node:vm";
import "./no-pause.mjs";
import { serverCopy } from "./server-lab.mjs";
import { isFinal } from "../src/lane.js";

// A stand-in osascript that records that it was called, and answers as Safari does while the
// switch is off. In place before safari.js loads. The native helper beside safari.js is a way to
// Safari too, so a copy is loaded that has a stand-in for it: this test once read the cookies of
// the page in front of whoever ran it.
const dir = mkdtempSync(join(tmpdir(), "safari-mcp-page-route-"));
const osascriptCalls = join(dir, "calls");
writeFileSync(join(dir, "osascript"), `#!/bin/sh\nprintf "%s\n" "$2" >> "${osascriptCalls}"\necho "execution error: Safari got an error (8)" >&2\nexit 1\n`, { mode: 0o755 });
process.env.PATH = `${dir}:${process.env.PATH}`;
after(() => rmSync(dir, { recursive: true, force: true }));
const picture = join(dir, "dot.png");
writeFileSync(picture, Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64"));

const safari = await import(pathToFileURL(join(serverCopy(null, { home: join(dir, "home") }), "safari.js")).href);
const INDEX = readFileSync(new URL("../index.js", import.meta.url), "utf8");
const cut = (start, end) => {
  const from = INDEX.indexOf(start);
  const to = INDEX.indexOf(end, from + start.length);
  assert.ok(from >= 0 && to > from, `index.js has no ${start}`);
  return INDEX.slice(from, to);
};
const PAGE_TOOLS = vm.runInNewContext(`${cut("const _PAGE_TOOLS = new Map(", "\n}));")}\n}));_PAGE_TOOLS`, {});

// ---------- 1. what the tools of safari.js send ----------

const CALLS = {
  handle_dialog: () => safari.handleDialog({ action: "accept" }),
  start_console: () => safari.startConsoleCapture(),
  get_console: () => safari.getConsoleMessages(),
  clear_console: () => safari.clearConsoleCapture(),
  console_filter: () => safari.getConsoleByLevel({ level: "error" }),
  mock_route: () => safari.mockNetworkRoute({ urlPattern: "/api/it's", response: { status: 200, body: "{\"a\":\"b\\n\"}" } }),
  clear_mocks: () => safari.clearNetworkMocks(),
  start_network_capture: () => safari.startNetworkCapture(),
  network_details: () => safari.getNetworkDetails({ limit: 5 }),
  clear_network: () => safari.clearNetworkCapture(),
  throttle_network: () => safari.throttleNetwork({ profile: "slow-3g" }),
  override_geolocation: () => safari.overrideGeolocation({ latitude: 32.08, longitude: 34.78 }),
  verify_state: () => safari.verifyState({ selector: "#a'b", expected: "x\"y" }),
  react_select_set: () => safari.reactSelectSet({ selector: "#s", value: "A" }),
  react_select_list_options: () => safari.reactSelectListOptions({ selector: "#s" }),
  network: () => safari.getNetworkRequests({ limit: 5 }),
  performance_metrics: () => safari.getPerformanceMetrics(),
  css_coverage: () => safari.getCSSCoverage(),
  webkit_compat: () => safari.checkWebKitCompat(),
  inspect_viewport: () => safari.inspectViewport(),
  safe_area_insets: () => safari.getSafeAreaInsets(),
  check_pwa: () => safari.checkPWA(),
  accessibility_snapshot: () => safari.getAccessibilityTree({}),
  analyze_page: () => safari.analyzePage(),
  detect_forms: () => safari.detectForms(),
  get_computed_style: () => safari.getComputedStyles({ selector: "h1", properties: ["color"] }),
  extract_tables: () => safari.extractTables({ limit: 2 }),
  extract_meta: () => safari.extractMeta(),
  extract_images: () => safari.extractImages({ limit: 3 }),
  list_indexed_dbs: () => safari.listIndexedDBs(),
  get_indexed_db: () => safari.getIndexedDB({ dbName: "d", storeName: "s" }),
  drag: () => safari.drag({ sourceSelector: "#a", targetSelector: "#b" }),
  select_option: () => safari.selectOption({ selector: "select", value: "x'y" }),
  upload_file: () => safari.uploadFile({ selector: "input[type=file]", filePath: picture }),
  paste_image: () => safari.pasteImageFromFile({ filePath: picture }),
  fill_and_submit: () => safari.fillAndSubmit({ fields: [{ selector: "#q", value: "it's \"x\"" }], submitSelector: "#go" }),
  fill_form: () => safari.fillForm({ fields: [{ selector: "#q", value: "it's \"x\"" }] }),
  get_cookies: () => safari.getCookies(),
  local_storage: () => safari.getLocalStorage({ key: "k'1" }),
  session_storage: () => safari.getSessionStorage({}),
  export_storage: () => safari.exportStorageState(),
  set_cookie: () => safari.setCookie({ name: "a", value: "b;c'" }),
  delete_cookies: () => safari.deleteCookies({ name: "a" }),
  import_storage: () => safari.importStorageState({ state: JSON.stringify({ cookies: "", localStorage: { a: "'\"\\" }, sessionStorage: {} }) }),
  set_local_storage: () => safari.setLocalStorage({ key: "k", value: "line\nbreak" }),
  delete_local_storage: () => safari.deleteLocalStorage({}),
  set_session_storage: () => safari.setSessionStorage({ key: "k", value: "v" }),
  delete_session_storage: () => safari.deleteSessionStorage({ key: "k" }),
};

test("every page tool is called below, and nothing else is", () => {
  assert.deepEqual(Object.keys(CALLS).sort(), [...PAGE_TOOLS.keys()].sort());
});

for (const [op, call] of Object.entries(CALLS)) {
  test(`safari_${op} sends its page scripts to the route, each one an expression`, async () => {
    rmSync(osascriptCalls, { force: true });
    const scripts = [];
    let failure = null;
    const run = async (script) => { scripts.push(script); return "{}"; };
    // What a tool makes of the reply "{}" is not the question here, so its own error is kept aside.
    await Promise.race([
      safari.withPageRoute({ run }, call).catch((err) => { failure = err; }),
      new Promise((resolve) => setTimeout(resolve, 1500).unref()),
    ]);
    assert.ok(scripts.length > 0, `no script reached the route (${failure?.message || "no error"})`);
    assert.doesNotMatch(String(failure?.message || ""), /Tab tracking lost|osascript|Apple Events/);
    for (const script of scripts) {
      assert.doesNotThrow(() => new vm.Script(script), "it does not parse as eval runs it");
      // The helpers other scripts call: loaded before them, and their reply is dropped.
      if (script.includes("window.__mcpVersion !== ")) continue;
      assert.doesNotThrow(() => new vm.Script(`(function(){return (${script.replace(/[\s;]+$/, "")}\n);})`),
        `not an expression, so a page that refuses eval would give no reply: ${script.slice(0, 120)}`);
    }
    assert.equal(existsSync(osascriptCalls) ? readFileSync(osascriptCalls, "utf8") : "", "", "it went to osascript");
  });
}

/** What the page of the next two tests answers to the look for a place, which give-file.test.mjs runs in a real one. */
const FIELD = JSON.stringify({ how: "itself", on: "INPUT", field: "INPUT", accept: "", off: false, had: [] });

// One script of several MB took the extension seconds, and at 10 MB the bridge refused it.
test("a large file goes to the page in parts, and the page puts the same file together", async () => {
  const large = join(dir, "large.bin");
  const bytes = Buffer.alloc(2_600_000, (i) => i).map((_, i) => (i * 7 + (i >> 9)) & 255);
  writeFileSync(large, bytes);
  const page = vm.createContext({});
  vm.runInContext("var window = globalThis", page);
  let whole = null;
  const sizes = [];
  const run = async (script) => {
    sizes.push(script.length);
    if (script.includes("placeForFile")) return FIELD;
    const file = /,(\(function\(\)\{var all=window\.__mcpFileParts.*?\}\)\(\))\);/.exec(script);
    if (!file) return String(vm.runInContext(script, page));
    whole = vm.runInContext(file[1], page);
    return JSON.stringify({ holds: 1, before: { pictures: 0, names: 0 }, shown: null });
  };
  assert.equal(await safari.withPageRoute({ run }, () => safari.uploadFile({ selector: "input", filePath: large })),
    "Uploaded: large.bin (2.5 MB) is in INPUT (verified 1 file(s)).");
  assert.ok(sizes.length > 3 && Math.max(...sizes) < 1_100_000, `scripts of ${sizes.join(", ")} characters`);
  assert.ok(Buffer.from(whole, "base64").equals(bytes), "the page got another file");
  assert.deepEqual(vm.runInContext("Object.keys(window.__mcpFileParts)", page).length, 0, "the parts stayed in the page");
});

test("a page replaced while a large file is on its way gets no half of it", async () => {
  const large = join(dir, "large.bin");
  let calls = 0;
  const run = async (script) => { calls++; return script.includes("placeForFile") ? FIELD : "1"; }; // the second part finds no first one
  await assert.rejects(safari.withPageRoute({ run }, () => safari.uploadFile({ selector: "input", filePath: large })), /page was replaced .* nothing was uploaded/);
  assert.equal(calls, 3);
});

test("AppleScript itself runs outside the route, and so does a call beside the routed one", async () => {
  const seen = [];
  const outside = [];
  const reply = await safari.withPageRoute({
    run: async (script, viaAppleScript) => {
      seen.push(script);
      // The way out hands the same script to runJS again: inside the route that would never end.
      if (seen.length === 1) return viaAppleScript().catch((err) => { outside.push(String(err.message)); return "{}"; });
      return "again";
    },
  }, () => safari.getCookies());
  assert.equal(reply, "{}");
  assert.equal(seen.length, 1, "the AppleScript way came back into the route");
  assert.equal(outside.length, 1);
  rmSync(osascriptCalls, { force: true });
});

test("whether Safari lets AppleScript run page scripts is read from the error's number", async () => {
  assert.equal(await safari.appleScriptJSAllowed({ fresh: true }), false);
  const calls = readFileSync(osascriptCalls, "utf8").trim().split("\n").length;
  assert.equal(await safari.appleScriptJSAllowed(), false);
  assert.equal(readFileSync(osascriptCalls, "utf8").trim().split("\n").length, calls, "asked again within the minute");
  rmSync(osascriptCalls, { force: true });
});

// ---------- 2. what index.js does with them ----------

const ROUTING = `async function _waitForExtensionToWake() { _extensionConnected = wakes(); }
${cut("// ========== A TAB THAT MOVED ON", "\n// Try the profile-verified extension first.")}
${cut("function _pageRefusedScripts(", "\n// The cookie / localStorage / sessionStorage tools")}
${cut("const _PAGE_TOOLS = new Map(", "\n// SAFARI_MCP_TOOLS (idea from PR #204")}
return { _asPageTool, _pageTool, _PAGE_TOOLS, _WINDOW_TOOLS };`;
const CSP = "Error: CSP blocked all strategies - the script did not run. Falling back to AppleScript.";

function routing({ replies, allowed = false, connected = true, profile = true, owned = true, receipt = "active", wakes = () => false } = {}) {
  const sent = [];
  const aliases = new Map(); // a renewed receipt keeps its old name
  const answers = [...(replies || [])];
  const env = {
    _RECEIPT_PARAM: "receipt schema",
    _explicitReceipt: (args) => (args?.receipt ? { receipt: args.receipt } : {}),
    _refuseUnnamedTab() {},
    _assertTabOwnership() {},
    _getActiveReceipt: () => receipt,
    _aliasReceipt: (from, to) => { aliases.set(from, to); },
    _receiptToken: (value) => aliases.get(value) || value || "",
    _receiptOrigins: new Map([["old", "https://a.test"], ["active", "https://a.test"]]),
    _sanitizeTabResult: (value) => value,
    _closedTabs: new Map(),
    sessionCtx: { getStore: () => undefined },
    _untilExtensionIsBack: async () => {},
    wakes,
    _preferAppleScript: profile,
    _extensionConnected: connected,
    _profileExtensionVerified: connected,
    _commandTimeouts: { evaluate: 30000 },
    _noOwnershipCheck: new Set(["extract_meta"]),
    _onlyReads: (op) => op === "extract_meta",
    SESSION_ID: "S",
    currentSessionId: () => "c",
    safari: {
      withPageRoute: (route, tool) => tool(route.run),
      hasOwnedTab: () => owned,
      isTabFromExtension: () => true,
      setActiveTabFromExtension() {},
      appleScriptJSAllowed: async () => allowed,
    },
    sendToExtension: async (type, payload) => {
      sent.push({ type, ...payload });
      const answer = answers.shift();
      if (answer instanceof Error) throw answer;
      return answer;
    },
    extensionOrFallback: {},
    isFinal,
    console: { error() {} },
  };
  const { _pageTool, _PAGE_TOOLS, _WINDOW_TOOLS, _asPageTool } = new Function(...Object.keys(env), ROUTING)(...Object.values(env));
  const call = (op, scripts = ["document.title"], args = {}) => _pageTool(op, args, async (run) => {
    if (!run) return { content: [{ type: "text", text: "no route" }] };
    let last;
    for (const script of scripts) last = await run(script, async () => `AppleScript ran ${script}`);
    return { content: [{ type: "text", text: last }] };
  }, _PAGE_TOOLS.get(op) || _WINDOW_TOOLS.get(op));
  return { call, sent, aliases, _asPageTool };
}

test("a page script goes to the extension, in the tab the call names", async () => {
  const h = routing({ replies: ["{}"] });
  await h.call("extract_meta", ["(function(){})()"], { receipt: "mine" });
  assert.equal(h.sent.length, 1);
  assert.equal(h.sent[0].type, "evaluate");
  assert.equal(h.sent[0].receipt, "mine");
  assert.equal(h.sent[0].sessionId, "S:c");
  assert.equal(h.sent[0].script, "/*window*/(function(){})()", "the prefix keeps a refused script out of a Worker, which has no page");
});

test("the agent's pointer hears once what a tool acts on, and never what it writes", async () => {
  const pointed = async (op, args) => {
    const h = routing({ replies: ["one", "two"] });
    await h.call(op, ["first", "second"], args);
    assert.equal("point" in h.sent[1], false, `${op}: it is there already`);
    assert.doesNotMatch(JSON.stringify(h.sent[0].point ?? {}), /SECRET/, op);
    return h.sent[0].point && JSON.parse(JSON.stringify(h.sent[0].point));
  };
  const fields = [{ selector: "#a", value: "SECRET" }, { selector: "#b", value: "SECRET" }];
  for (const [op, args, expected] of [
    ["drag", { sourceSelector: "#card", targetSelector: "#done" }, { how: "press", selector: "#card" }],
    ["drag", { sourceX: 10, sourceY: 20, targetX: 30, targetY: 40 }, { how: "press", x: 10, y: 20 }],
    ["fill_and_submit", { fields, submitSelector: "#go" }, { how: "write", fields: ["#a", "#b"] }],
    ["fill_form", { fields }, { how: "write", fields: ["#a", "#b"] }],
    ["upload_file", { ref: "4_7", filePath: "/tmp/SECRET.png" }, { how: "write", ref: "4_7" }],
    ["react_select_set", { selector: "#size", value: "SECRET" }, { how: "write", selector: "#size" }],
    ["paste_image", { filePath: "/tmp/SECRET.png" }, { how: "write", focused: true }],
    ["native_click", { ref: "4_7" }, { how: "press", ref: "4_7" }],
    ["native_click", { x: 5, y: 6, doubleClick: true }, { how: "twice", x: 5, y: 6 }],
    ["native_hover", { text: "Menu" }, { how: "over", text: "Menu" }],
    ["native_type", { value: "SECRET", selector: "#note" }, { how: "write", selector: "#note" }],
    ["native_type", { value: "SECRET" }, { how: "write", focused: true }],
    ["extract_meta", {}, undefined],
  ]) assert.deepEqual(await pointed(op, args), expected, op);
});

test("where the page refuses scripts, a tool of the DOM runs beside the page and stays there", async () => {
  const h = routing({ replies: [CSP, "one", "two"] });
  const reply = await h.call("extract_meta", ["first", "second"]);
  assert.equal(reply.content[0].text, "two");
  assert.deepEqual(h.sent.map((c) => [c.script, c.frame]), [["/*window*/first", undefined], ["/*window*/first", 0], ["/*window*/second", 0]]);
});

test("where the page refuses scripts, a tool of the page's own JavaScript says that nothing was done", async () => {
  const h = routing({ replies: [CSP] });
  await assert.rejects(h.call("mock_route"), /safari_mock_route: this page's Content-Security-Policy refuses every script .* nothing was done/);
  assert.equal(h.sent.length, 1);
  const allowed = routing({ replies: [CSP], allowed: true });
  assert.equal((await allowed.call("mock_route")).content[0].text, "AppleScript ran document.title", "with the Safari switch on, AppleScript can do it");
});

test("an error the script itself threw is an error of the call, unless the reply is the page's own data", async () => {
  await assert.rejects(routing({ replies: ["Error: x is null"] }).call("extract_meta"), /^Error: safari_extract_meta: x is null$/);
  const raw = await routing({ replies: ["Error: saved by the page"] }).call("local_storage");
  assert.equal(raw.content[0].text, "Error: saved by the page");
});

test("a script that may have run is never run again; one that only reads may be", async () => {
  const lost = () => Object.assign(new Error("Extension timeout"), { dispatched: true });
  await assert.rejects(routing({ replies: [lost()], allowed: true }).call("set_cookie"), /safari_set_cookie: Extension timeout/);
  assert.equal((await routing({ replies: [lost()], allowed: true }).call("extract_meta")).content[0].text, "AppleScript ran document.title");
  // The page keeps the script in line and runs it when it frees up; AppleScript would fill, and send, a second time.
  for (const op of ["fill_form", "fill_and_submit"]) for (const profile of [true, false]) {
    const busy = new Error("execInTab failed: (the page is not answering)");
    await assert.rejects(routing({ profile, replies: [busy], allowed: true }).call(op), { message: `safari_${op}: ${busy.message}` });
  }
});

test("what the person does not allow or has stopped, and a tab without a page, are not tried another way", async () => {
  for (const code of ["SITE_ACCESS", "PAUSED_BY_USER", "BLOCKED", "PAGE_NOT_OPENED", "NO_ANSWER_YET", "NO_PAGE"]) {
    for (const profile of [true, false]) {
      const refused = Object.assign(new Error("ask the person"), { code, ran: "no", dispatched: false });
      await assert.rejects(routing({ profile, replies: [refused], allowed: true }).call("extract_meta"), { code, message: "ask the person" });
    }
  }
});

const MOVED = () => new Error("Tab safety: receipt is not valid for this origin.");
const RENEWED = { receipt: "fresh", safeUrl: "https://b.test/" };

test("a tool that sends the tab to another site returns the tab's new receipt", async () => {
  const h = routing({ replies: ["clicked", MOVED(), RENEWED, "{\"title\":\"B\"}"] });
  const reply = await h.call("fill_and_submit", ["submit", "read"], { receipt: "old" });
  assert.deepEqual(JSON.parse(reply.content[0].text), { title: "B", receipt: "fresh" });
  assert.deepEqual(h.sent.map((c) => [c.type, c.receipt]), [["evaluate", "old"], ["evaluate", "old"], ["get_tab_receipt", "old"], ["evaluate", "fresh"]]);
  assert.deepEqual([...h.aliases], [["old", "fresh"]]);
});

test("a tool that only reads goes on where the tab is now", async () => {
  const h = routing({ replies: [MOVED(), RENEWED, "{\"title\":\"B\"}"] });
  assert.equal((await h.call("extract_meta", undefined, { receipt: "old" })).content[0].text, "{\"title\":\"B\"}");
  assert.deepEqual(h.sent.map((c) => c.receipt), ["old", "old", "fresh"]);
});

test("a tool that changes something does not do it on another site: the caller hears that nothing ran", async () => {
  const h = routing({ replies: [MOVED(), RENEWED] });
  await assert.rejects(h.call("set_cookie"), (err) => err.code === "TAB" && err.ran === "no" &&
    /^Tab safety: nothing ran\. The tab moved from https:\/\/a\.test to https:\/\/b\.test\/ since your last call .* Your receipt works again/.test(err.message));
  assert.deepEqual(h.sent.map((c) => c.type), ["evaluate", "get_tab_receipt"]);
});

test("a tool that was already at work when the tab moved says that it ran in part, and does not go on", async () => {
  const h = routing({ replies: ["half", MOVED(), RENEWED] });
  await assert.rejects(h.call("import_storage", ["first", "second"]), (err) => err.ran === "maybe" &&
    /^Tab safety: safari_import_storage ran only in part\. The tab moved from https:\/\/a\.test to https:\/\/b\.test\/ while it was at work\./.test(err.message));
  assert.deepEqual(h.sent.map((c) => c.type), ["evaluate", "evaluate", "get_tab_receipt"]);
});

test("a tab only AppleScript knows stays with AppleScript", async () => {
  const h = routing({ replies: [], receipt: "", owned: false });
  assert.equal((await h.call("extract_meta")).content[0].text, "no route");
  assert.equal(h.sent.length, 0);
});

test("without a profile, an extension that sleeps is woken before AppleScript gets the script", async () => {
  const asleep = { profile: false, connected: false, receipt: "mine" };
  const woken = routing({ ...asleep, replies: ["{}"], wakes: () => true });
  assert.equal((await woken.call("extract_meta")).content[0].text, "{}");
  assert.deepEqual(woken.sent.map((c) => c.receipt), ["mine"]);

  const gone = routing(asleep);
  assert.equal((await gone.call("extract_meta")).content[0].text, "no route", "AppleScript does it, as before");
  assert.equal(gone.sent.length, 0);

  const awake = routing({ profile: false, replies: ["{}"], wakes: () => { throw new Error("nobody sleeps"); } });
  await awake.call("extract_meta");
  assert.equal(awake.sent.length, 1);
});

test("every page tool, and no other tool, gets the receipt parameter", () => {
  const { _asPageTool } = routing();
  assert.deepEqual(_asPageTool("safari_extract_meta", ["d", { a: 1 }, () => {}])[1], { a: 1, receipt: "receipt schema" });
  const plain = ["d", { a: 1 }, () => {}];
  assert.deepEqual(_asPageTool("safari_doctor", plain), plain);
});
