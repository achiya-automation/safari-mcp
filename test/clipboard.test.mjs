/**
 * What the person had copied, while Safari MCP uses the clipboard for a text of its own (clipboard.js). It came back only
 * when it was text: a copied picture or file was gone after a paste into an editor and after safari_clipboard_write.
 *
 * These are real pasteboards of macOS, each with a name of its own. The person's, which has none, is never touched: the
 * programs that safari.js starts are found in a folder of stand-ins, and those know only the pasteboard of this test.
 *
 * Run:  node --test --test-force-exit test/clipboard.test.mjs
 */
import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, test } from "node:test";
import { promisify } from "node:util";
import { holdClipboard, readClipboard, takesText } from "../src/clipboard.js";
import { pageLab } from "./page-lab.mjs";
import { wholeSafari } from "./whole-safari.mjs";

const TEXT = "typed by the agent: שלום 👋\n\"second\" line \\ and a 'quote'";

// ---------- pasteboards for a test ----------

/* global $, ObjC -- what osascript gives the function below. */

/** An app of the person's: it copies something, pastes, or looks what is on the pasteboard. */
function app([name, does, what]) {
  const board = $.NSPasteboard.pasteboardWithName(name);
  const items = (all) => $(all.map((types) => {
    const item = $.NSPasteboardItem.alloc.init;
    for (const [type, data] of Object.entries(types)) item.setDataForType($.NSData.alloc.initWithBase64EncodedStringOptions(data, 0), type);
    return item;
  }));
  if (does === "copy") {
    board.clearContents;
    board.writeObjects(items(JSON.parse(what)));
  } else if (does === "promise") { // it says that it has a picture, and does not give it to anybody
    ObjC.registerSubclass({ name: "Promises", protocols: ["NSPasteboardItemDataProvider"], methods: {
      "pasteboard:item:provideDataForType:": { types: ["void", ["id", "id", "id"]], implementation() {} },
    } });
    const item = $.NSPasteboardItem.alloc.init;
    item.setDataProviderForTypes($.Promises.alloc.init, $(["public.tiff"]));
    board.clearContents;
    board.writeObjects($([item]));
    $.NSFileHandle.fileHandleWithStandardOutput.writeData($("ready").dataUsingEncoding($.NSUTF8StringEncoding));
    $.NSRunLoop.currentRunLoop.runUntilDate($.NSDate.dateWithTimeIntervalSinceNow(300)); // it may outlive a test that was stopped
  } else if (does === "pbcopy") {
    board.clearContents;
    board.setDataForType($.NSFileHandle.fileHandleWithStandardInput.readDataToEndOfFile, "public.utf8-plain-text");
  } else if (does === "paste") {
    return ObjC.unwrap(board.stringForType("public.utf8-plain-text")) ?? "";
  } else if (does === "release") {
    return board.releaseGlobally;
  }
  const all = board.pasteboardItems;
  const content = (data) => (data.isNil() ? null : ObjC.unwrap(data.base64EncodedStringWithOptions(0)));
  return JSON.stringify({
    count: Number(board.changeCount),
    items: Array.from({ length: all.isNil() ? 0 : Number(all.count) }, (_, i) => all.objectAtIndex(i))
      .map((item) => Object.fromEntries(ObjC.deepUnwrap(item.types).map((type) => [type, content(item.dataForType(type))]))),
  });
}

const bin = mkdtempSync(join(tmpdir(), "safari-mcp-clipboard-"));
const APP = join(bin, "app.js");
writeFileSync(APP, `ObjC.import("AppKit");\n${app}\nfunction run(argv) { return app(argv); }`);
const used = new Set();
const fresh = () => { const name = `safari-mcp-test-${randomUUID()}`; used.add(name); return name; };
const run = promisify(execFile);
const does = async (name, what, more = "") => (await run("/usr/bin/osascript", ["-l", "JavaScript", APP, name, what, more])).stdout.replace(/\n$/, "");
const copy = async (name, items) => JSON.parse(await does(name, "copy", JSON.stringify(items)));
const look = async (name) => JSON.parse(await does(name, "look"));
/** Something on the pasteboard that cannot be read, until the answer is called. */
async function unreadable(name) {
  const itsApp = spawn("/usr/bin/osascript", ["-l", "JavaScript", APP, name, "promise"], { stdio: ["ignore", "pipe", "ignore"] });
  await once(itsApp.stdout, "data");
  return () => itsApp.kill();
}

// What a program finds that asks for the clipboard of the person: osascript with no name for it, pbpaste and pbcopy.
const PERSON = fresh();
for (const [name, script] of Object.entries({
  osascript: `for arg; do shift; set -- "$@" "\${arg:-${PERSON}}"; done\nexec /usr/bin/osascript "$@"`,
  pbpaste: `exec /usr/bin/osascript -l JavaScript "${APP}" ${PERSON} paste`,
  pbcopy: `exec /usr/bin/osascript -l JavaScript "${APP}" ${PERSON} pbcopy`,
})) {
  writeFileSync(join(bin, name), `#!/bin/sh\n${script}\n`);
  chmodSync(join(bin, name), 0o755);
}
process.env.PATH = `${bin}:/bin`;
process.env.HOME = bin; // the lock of the person's clipboard lies in it
delete process.env.LANG; // as under launchd, where text once came back as mojibake
delete process.env.LC_ALL;

const skip = process.platform !== "darwin" ? "pasteboards are a part of macOS"
  : await copy(PERSON, [{ "public.utf8-plain-text": "" }]).then(({ items }) => !items.length, () => true) && "this session of macOS has no pasteboard";
after(async () => {
  if (!skip) await Promise.all([...used].map((name) => does(name, "release")));
  for (const name of used) rmSync(join(tmpdir(), `${name}.lock`), { force: true });
  rmSync(bin, { recursive: true, force: true });
});

const data = (content) => Buffer.from(content).toString("base64");
const PICTURE = [{ "public.png": data(Buffer.alloc(3000, "png")), "public.tiff": data(Buffer.alloc(9000, "tiff")), "public.url": data("https://example.com/cat.png") }];
const THINGS = {
  "a picture": PICTURE,
  "two files": [{ "public.file-url": data("file:///etc/hosts") }, { "public.file-url": data("file:///etc/shells") }],
  "text and how it looks": [{ "public.utf8-plain-text": data("שלום 👋"), "public.html": data("<b>שלום 👋</b>") }],
  "what only its own app understands": [{ "com.example.private": data("\0\x01\xff") }],
  "a password": [{ "public.utf8-plain-text": data("correct horse"), "org.nspasteboard.ConcealedType": "" }],
  nothing: [],
};

// Every program here takes its time on a busy Mac, more than the tools allow it. None of these tests is about that.
const PATIENT = 60_000;
/** The clipboard as every tool holds it, and with patience. `reads` is how long it waits for somebody to read the text. */
async function hold({ reads = PATIENT, ...options } = {}) {
  const held = await holdClipboard({ answerMs: PATIENT, ...options });
  return { ...held, taken: (ms = reads) => held.taken(ms), giveBack: (late) => held.giveBack(late && PATIENT) };
}
/** What every tool does: it keeps what the person has copied, and puts a text there. */
async function lend(text, options) {
  const held = await hold(options);
  await held.lend(text);
  return held;
}
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
/** What is on the pasteboard once the picture is there again, or after five seconds. */
async function back(name) {
  for (let i = 0; i < 100 && !("public.png" in ((await look(name)).items[0] || {})); i++) await pause(50);
  return (await look(name)).items;
}

// ---------- it comes back ----------

describe("what the person had copied", { skip, concurrency: 4 }, () => {
  for (const [what, items] of Object.entries(THINGS)) {
    test(`${what}: every item comes back, with every type`, async () => {
      const board = fresh();
      await copy(board, items);
      const held = await lend(TEXT, { board });
      assert.equal(await does(board, "paste"), TEXT);
      await held.taken();
      await held.giveBack();
      assert.deepEqual((await look(board)).items, items);
    });
  }

  test("nothing is touched before the text comes, and what the person copies until then comes back too", async () => {
    const board = fresh();
    const before = await copy(board, PICTURE);
    const held = await hold({ board });
    assert.deepEqual(await look(board), before);
    await copy(board, THINGS["two files"]);
    await held.lend(TEXT);
    assert.equal(await does(board, "paste"), TEXT);
    await held.giveBack();
    assert.deepEqual((await look(board)).items, THINGS["two files"]);
  });

  test("what the person copies in the meantime stays", async () => {
    const board = fresh();
    await copy(board, PICTURE);
    const held = await lend(TEXT, { board });
    const { count } = await copy(board, THINGS["two files"]);
    await held.giveBack();
    assert.deepEqual(await look(board), { count, items: THINGS["two files"] });
  });

  test("it comes back when this process is killed, and when nobody gives it back", async () => {
    const board = fresh();
    await copy(board, PICTURE);
    const server = spawn(process.execPath, ["--input-type=module", "-e", `
      import { holdClipboard } from ${JSON.stringify(new URL("../src/clipboard.js", import.meta.url).href)};
      const held = await holdClipboard({ board: ${JSON.stringify(board)} });
      await held.lend("the agent's");
      console.log("lent");
      setInterval(() => {}, 1000);`], { stdio: ["ignore", "pipe", "inherit"], detached: true });
    await once(server.stdout, "data");
    assert.equal(await does(board, "paste"), "the agent's");
    process.kill(-server.pid, "SIGKILL"); // with everything it started that is still its own, as Ctrl+C does
    assert.deepEqual(await back(board), PICTURE);

    await lend("forgotten", { board, loanMs: 4000 });
    assert.deepEqual(await back(board), PICTURE);
  });

  test("clipboard managers are asked to pass over the text", async () => {
    const board = fresh();
    const held = await lend(TEXT, { board });
    const [lent] = (await look(board)).items;
    assert.ok("org.nspasteboard.TransientType" in lent && "org.nspasteboard.AutoGeneratedType" in lent, Object.keys(lent).join());
    await held.giveBack();
  });

  test("a second server waits until the first has given back, and does not take its text for the person's", async () => {
    const board = fresh();
    await copy(board, PICTURE);
    const first = await lend("of the first", { board });
    let lent = false;
    const second = lend("of the second", { board }).then((held) => { lent = true; return held; });
    await pause(600);
    assert.equal(await does(board, "paste"), "of the first");
    assert.equal(lent, false);
    await first.giveBack();
    const held = await second;
    assert.equal(await does(board, "paste"), "of the second");
    await held.giveBack();
    assert.deepEqual((await look(board)).items, PICTURE);
  });

  test("a second server that looks before the first has lent waits for its turn as well", async () => {
    const board = fresh();
    await copy(board, PICTURE);
    const first = await hold({ board });
    const second = hold({ board });
    assert.equal(await Promise.race([second.then(() => "both have the clipboard"), pause(3000).then(() => "it waits")]), "it waits");
    await first.lend("of the first");
    assert.equal(await does(board, "paste"), "of the first");
    await first.giveBack();
    const held = await second;
    await held.lend("of the second");
    assert.equal(await does(board, "paste"), "of the second");
    await held.giveBack();
    assert.deepEqual((await look(board)).items, PICTURE);
  });

  test("a text that was cut in the middle of an emoji is pasted with a mark in its place", async () => {
    const board = fresh();
    const held = await lend("one \ud83d two", { board });
    assert.equal(await does(board, "paste"), "one \ufffd two");
    await held.giveBack();
  });

  test("the text of a server that could not give back is not put back as the person's", async () => {
    const board = fresh();
    await copy(board, [{ "public.utf8-plain-text": data("of an agent"), "com.achiya-automation.safari-mcp.lent-until": data("1") }]);
    const held = await lend(TEXT, { board });
    await held.giveBack();
    assert.deepEqual((await look(board)).items, []);

    // Its program was killed a moment ago, and the lock with it: nobody waits until the time of that loan is over.
    await lend("of an agent", { board });
    const [{ "com.achiya-automation.safari-mcp.lent-until": _until, ...marks }] = (await look(board)).items;
    const other = fresh();
    await copy(other, [{ ...marks, "com.achiya-automation.safari-mcp.lent-until": data(String(Date.now() + 100_000)) }]);
    const next = await Promise.race([lend(TEXT, { board: other }), pause(20_000)]);
    assert.ok(next, "it waited for a server that is gone");
    assert.equal(await does(other, "paste"), TEXT);
    await next.giveBack();
    assert.deepEqual((await look(other)).items, []);
  });

  test("text that nobody reads is not called typed, and stays for a page that wakes up late", async () => {
    const board = fresh();
    await copy(board, PICTURE);
    const held = await lend(TEXT, { board });
    await assert.rejects(held.taken(200), /^Error: native paste timeout: nobody read the text from the clipboard within 0\.2 s$/);
    const given = held.giveBack(PATIENT);
    await pause(300);
    assert.equal(await does(board, "paste"), TEXT);
    await given;
    assert.deepEqual((await look(board)).items, PICTURE);

    const unread = await holdClipboard({ board, answerMs: PATIENT });
    await unread.lend(TEXT);
    await unread.giveBack(300); // it never wakes up
    assert.deepEqual((await look(board)).items, PICTURE);
  });

  test("what cannot be put back is left alone, and the error says so", async () => {
    const board = fresh();
    const kept = async (says, limit = undefined) => {
      const before = await look(board);
      await assert.rejects(hold({ board, limit }), (err) => says.test(err.message));
      assert.deepEqual(await look(board), before); // the same change count: it was not even written again
    };
    await copy(board, PICTURE);
    await kept(/^CLIPBOARD_KEPT: nothing was done\. The clipboard holds more than 20 MB, .*Call again after they have copied something smaller\.$/, 10_000);
    await copy(board, [{ "com.apple.pasteboard.promised-file-url": data("file:///x"), "public.utf8-plain-text": data("x") }]);
    await kept(/^CLIPBOARD_KEPT: nothing was done\. The clipboard holds something that cannot be read whole, .*copied something else\.$/);
    const quit = await unreadable(board);
    await kept(/^CLIPBOARD_KEPT: nothing was done\. The clipboard holds something that cannot be read whole, /);
    quit();
  });
});

test("a clipboard that gives no answer is left alone, and is not asked again until it has given one", { skip }, async () => {
  const board = fresh();
  await copy(board, PICTURE);
  const before = await look(board);
  const NO_ANSWER = /^Error: CLIPBOARD_KEPT: nothing was done\. The clipboard gave no answer in time, .*Call again in a moment\.$/;
  await assert.rejects(holdClipboard({ board, answerMs: 1 }), NO_ANSWER);
  await assert.rejects(holdClipboard({ board }), NO_ANSWER);
  let held;
  for (let i = 0; i < 200 && !held; i++) held = await lend(TEXT, { board }).catch(() => pause(50));
  assert.equal(await does(board, "paste"), TEXT);
  await held.giveBack();
  assert.deepEqual((await look(board)).items, before.items);
});

// ---------- the tools ----------

// A session whose tab is on show in window 11.
const ON_SHOW = `
  function startHelper() {}
  async function isScreenLocked() { return false; }
  async function _assertSessionTabInFront() {}
  async function _getSafariWindowGeometry() { return { windowId: 11 }; }
  async function _helperNativeKeyboardRaw(key, flags) { return keys([...flags, key].join("+")); }`;

/** safari.js with the pasteboard of this test in the place of the person's, and the clock of this process. */
const safari = (more = {}) => wholeSafari({
  replaced: `${ON_SHOW}\n async function runJS() { return answers(); }`,
  give: "clipboardWrite, clipboardRead, _nativeTypeViaClipboard, nativeKeyboard, markedText, pressKey", keys() {}, answers() {},
  within: (promise) => promise, holdClipboard: hold, readClipboard: () => readClipboard({ answerMs: PATIENT }), spawn, promisify, setTimeout, clearTimeout, env: process.env, ...more,
});
/** The same with its two seconds in the hands of the test, which may need longer to read the text: they end with pass(). */
function inTwoSeconds() {
  let putOff;
  const later = (then, ms) => { if (ms === 2000) putOff = then; else setTimeout(then, ms); };
  return { ...safari({ setTimeout: later }), pass: () => putOff() };
}

test("safari_clipboard_write puts a copied picture back after two seconds", { skip }, async () => {
  await copy(PERSON, PICTURE);
  const { clipboardWrite, clipboardRead, pass } = inTwoSeconds();
  assert.equal(await clipboardWrite({ text: TEXT }), `Copied ${TEXT.length} chars to clipboard (will restore in 2s)`);
  assert.equal(await does(PERSON, "paste"), TEXT);
  await pass();
  assert.deepEqual((await look(PERSON)).items, PICTURE);
  await clipboardRead(); // the next in line is let in
});

test("safari_clipboard_write says that it left the clipboard alone, and works again after the next copy", { skip }, async () => {
  const { clipboardWrite, pass } = inTwoSeconds();
  const quit = await unreadable(PERSON);
  await assert.rejects(clipboardWrite({ text: TEXT }), /^Error: CLIPBOARD_KEPT: nothing was done\./);
  quit();
  await copy(PERSON, PICTURE);
  await clipboardWrite({ text: TEXT });
  assert.equal(await does(PERSON, "paste"), TEXT);
  await pass();
});

test("an editor gets the text even when its page is busy, and the picture comes back after that", { skip }, async () => {
  const board = fresh();
  await copy(board, PICTURE);
  let pasted;
  const { _nativeTypeViaClipboard } = safari({
    holdClipboard: () => hold({ board }),
    keys(pressed) {
      assert.equal(pressed, "cmd+9");
      pasted = pause(700).then(() => does(board, "paste"));
    },
  });
  assert.equal(await _nativeTypeViaClipboard(TEXT), `Typed ${TEXT.length} chars (native paste into iframe)`);
  assert.equal(await pasted, TEXT);
  assert.deepEqual((await look(board)).items, PICTURE);
});

test("a program that reads every new copy is not taken for the page, which may be busy", { skip }, async () => {
  const board = fresh();
  await copy(board, PICTURE);
  let free, pasted;
  const busy = new Promise((done) => { free = done; });
  const { _nativeTypeViaClipboard } = safari({
    holdClipboard: () => hold({ board }),
    keys() { pasted = busy.then(() => does(board, "paste")); },
    answers: () => pasted, // one thing after the other: what it is asked behind the key comes behind the paste
  });
  const typed = _nativeTypeViaClipboard(TEXT);
  while (await does(board, "paste") !== TEXT); // the other program
  await pause(1500);
  free();
  assert.equal(await typed, `Typed ${TEXT.length} chars (native paste into iframe)`);
  assert.equal(await pasted, TEXT);
  assert.deepEqual((await look(board)).items, PICTURE);
});

test("a page that is too busy to say whether it has had its turn keeps the text for ten seconds more, whoever has read it", { skip }, async () => {
  const board = fresh();
  await copy(board, PICTURE);
  let tenSeconds;
  const { _nativeTypeViaClipboard } = safari({
    holdClipboard: () => hold({ board }),
    within: async () => { throw new Error("no answer within 5 s"); },
    keys() { void does(board, "paste"); }, // the other program
    setTimeout: (then, ms) => { if (ms === 10_000) tenSeconds = then; else setTimeout(then, ms); },
  });
  await assert.rejects(_nativeTypeViaClipboard(TEXT), /^Error: native paste timeout: the page has been too busy for 5 s to say whether it took the text$/);
  assert.equal(await does(board, "paste"), TEXT);
  tenSeconds();
  assert.deepEqual(await back(board), PICTURE);
});

test("a page that wakes up after the tool has given up gets the text, and not the picture", { skip }, async () => {
  const board = fresh();
  await copy(board, PICTURE);
  let key;
  const { _nativeTypeViaClipboard } = safari({
    keys: () => key(),
    holdClipboard: () => hold({ board, reads: 100 }),
  });
  key = () => { throw new Error("native keyboard timeout"); }; // it may have been sent
  await assert.rejects(_nativeTypeViaClipboard(TEXT), /^Error: native keyboard timeout/);
  assert.equal(await does(board, "paste"), TEXT);
  assert.deepEqual(await back(board), PICTURE);

  key = () => {};
  await assert.rejects(_nativeTypeViaClipboard(TEXT), /^Error: native paste timeout/);
  assert.equal(await does(board, "paste"), TEXT);
  assert.deepEqual(await back(board), PICTURE);

  key = () => { throw new Error("Tab safety: another tab is in front"); }; // no key was sent
  await assert.rejects(_nativeTypeViaClipboard(TEXT), /^Error: Tab safety/);
  assert.deepEqual((await look(board)).items, PICTURE);
});

// ---------- what the agent copies ----------

const COPY = { key: "c", modifiers: ["cmd"] };
const WORDS = "marked in the page: שלום 👋\u2028\"two\" lines\nand \\ three";

test("a real Cmd+C gives the agent the text, and the person's picture comes back; the agent's next Cmd+V pastes the text", { skip }, async () => {
  const board = fresh();
  await copy(board, PICTURE);
  let pasted;
  const { nativeKeyboard } = safari({
    holdClipboard: () => hold({ board }),
    keys(pressed) {
      if (pressed === "cmd+9") pasted = does(board, "paste");
      else void copy(board, [{ "public.html": data("<b>marked</b>"), "public.utf8-plain-text": data(WORDS) }]);
    },
    answers: () => pasted ?? new Promise(() => {}), // one thing after the other, as above; the copy comes without it
  });
  assert.equal(await nativeKeyboard(COPY),
    `Native key: cmd+c (sent to window 11)\nCopied for you, ${WORDS.length} characters. What the person had copied is on their clipboard again. The text:\n${WORDS}`);
  assert.deepEqual((await look(board)).items, PICTURE);
  assert.match(await nativeKeyboard({ key: "v", modifiers: ["cmd"] }), /^Native key: cmd\+v \(the \d+ characters that you copied;/);
  assert.equal(await pasted, WORDS);
  assert.deepEqual((await look(board)).items, PICTURE);
});

test("a Cmd+C that copies nothing says so and changes nothing, and one that the person asked for stays", { skip }, async () => {
  const board = fresh();
  const before = await copy(board, PICTURE);
  const { nativeKeyboard } = safari({ holdClipboard: () => hold({ board }) });
  assert.equal(await nativeKeyboard(COPY), "Native key: cmd+c (sent to window 11)\nNothing was copied: nothing is marked.");
  assert.deepEqual(await look(board), before);
  const theirs = safari({ holdClipboard: () => assert.fail("it was held"), keys: () => {} });
  assert.match(await theirs.nativeKeyboard({ ...COPY, keep: true }), /^Native key: cmd\+c \(sent to window 11;/);
  assert.match(await theirs.nativeKeyboard({ key: "c", modifiers: ["ctrl"] }), /^Native key: ctrl\+c \(sent to window 11;/); // stops a program in a terminal

  await copy(PERSON, PICTURE);
  const { clipboardWrite } = safari();
  assert.equal(await clipboardWrite({ text: TEXT, keep: true }), `Copied ${TEXT.length} chars: they stay on the person's clipboard, in place of what they had copied`);
  assert.equal(await does(PERSON, "paste"), TEXT);
});

test("safari_clipboard_read says what is there when it is no text, and never reads what another server has lent", { skip }, async () => {
  const { clipboardRead } = safari();
  for (const [what, says] of [
    ["a picture", "(The clipboard holds a picture and no text: public.png, public.tiff, public.url)"],
    ["two files", "(The clipboard holds 2 files, and no text of its own: /etc/hosts, /etc/shells)"],
    ["text and how it looks", "שלום 👋"],
    ["what only its own app understands", "(The clipboard holds something and no text: com.example.private)"],
    ["nothing", "(The clipboard is empty.)"],
  ]) {
    await copy(PERSON, THINGS[what]);
    assert.equal(await clipboardRead(), says);
  }
  await copy(PERSON, [{ "public.utf8-plain-text": data("the person's") }]);
  const other = await lend("of another agent");
  const read = clipboardRead();
  await pause(1000);
  await other.giveBack();
  assert.equal(await read, "the person's");
});

test("Cmd+C and Cmd+X as page events hand over the marked text, and the page never writes to the clipboard", async () => {
  for (const asOneLine of [false, true]) {
    const { window, document, tools } = pageLab(`<p id="words">Order 4711 is on its way</p><input id="name" value="Dana Levi">
      <input id="secret" type="password" value="hunter2"><input id="card" autocomplete="cc-number" value="4111"><div id="grid" tabindex="0">A1</div>`,
    ["markedText", "pressKey"], { asOneLine, async osascript() { assert.fail("it asked for what the person had copied"); } });
    const written = [];
    window.navigator.clipboard = { writeText: async (text) => { written.push(text); } };
    window.DataTransfer = class { #given = ""; setData(_type, text) { this.#given = text; } getData() { return this.#given; } };
    window.ClipboardEvent = class extends window.Event { constructor(type, init) { super(type, init); this.clipboardData = init.clipboardData; } };
    document.execCommand = (command) => {
      const at = document.activeElement;
      if (command === "delete") at.setRangeText("");
      return command === "delete" && at.id === "name";
    };
    const press = async (key) => { await tools.pressKey({ key, modifiers: ["cmd"] }); return tools.markedText({ key }); };
    const mark = (id, from, to) => { document.getElementById(id).focus(); document.getElementById(id).setSelectionRange(from, to); };
    const STAYS = "What the person has copied stays on their clipboard. The text:";

    assert.equal(await press("c"), "Nothing was copied: nothing is marked.");
    window.getSelection().selectAllChildren(document.getElementById("words"));
    assert.equal(await press("c"), `Copied for you, 24 characters. ${STAYS}\nOrder 4711 is on its way`);
    mark("name", 0, 5);
    assert.equal(await press("x"), `Cut for you, 5 characters. ${STAYS}\nDana `);
    assert.equal(document.getElementById("name").value, "Levi");
    for (const id of ["secret", "card"]) {
      mark(id, 0, 4);
      assert.equal(await press("c"), "This field holds a password, a code or a card's number, so nothing was copied from it.");
    }
    // A sheet that draws its own cells says what is copied.
    const grid = document.getElementById("grid");
    grid.addEventListener("copy", (event) => { event.clipboardData.setData("text/plain", "A1\tB1"); event.preventDefault(); });
    grid.focus();
    assert.equal(await press("c"), `Copied for you, 5 characters. ${STAYS}\nA1\tB1`);
    assert.deepEqual(written, []);
  }
});

test("the reply to such a key holds the text apart, where a script passes it on, and any other key's reply is as it was", async () => {
  const source = readFileSync(new URL("../index.js", import.meta.url), "utf8");
  const cut = (name) => source.slice(source.indexOf(`function ${name}(`)).split("\n}\n", 1)[0] + "\n}";
  let marked = async () => "Copied for you, 3 characters. The text:\na\nb";
  const page = { asked: [] };
  const { withCopied, copyApart } = new Function("takesText", "_pageTool", "safari", `async ${cut("_withCopied")}\n${cut("_copyApart")}
    return { withCopied: _withCopied, copyApart: _copyApart };`)(takesText, async (op, args, run) => { page.asked.push(args.receipt); return run(); }, { markedText: () => marked() });
  const reply = async (args, pressed) => copyApart(args, { content: [{ type: "text", text: await withCopied(args, pressed) }] }).content.map(({ text }) => text);

  assert.deepEqual(await reply({ ...COPY, receipt: "R1" }, "Pressed: c"), ["Pressed: c", "Copied for you, 3 characters. The text:\na\nb"]);
  assert.deepEqual(page.asked, ["R1"]);
  for (const [args, pressed] of [[COPY, "Pressed: c (the page handled it)"], [{ key: "enter" }, "Pressed: Enter"], [{ key: "c" }, "Pressed: c (typed)"],
    [{ key: "c", modifiers: ["cmd", "shift"] }, "Pressed: c"]]) assert.deepEqual(await reply(args, pressed), [pressed]);
  assert.equal(page.asked.length, 1);
  marked = async () => { throw new Error("the page is busy"); };
  assert.deepEqual(await reply(COPY, "Pressed: c"), ["Pressed: c", "What is marked could not be read: the page is busy"]);
});

test("where the clipboard is left alone, safari_fill and safari_replace_editor go on without it and say so", async () => {
  const sent = [];
  const { window, document, tools } = pageLab(`
    <div role="dialog"><div id="post" class="ProseMirror" contenteditable="true" tabindex="0">old</div></div>
    <input id="name" value="old"><div class="monaco-editor"><textarea class="inputarea"></textarea></div>`,
  ["fill", "replaceEditorContent"], {
    replaced: ON_SHOW, keys: (pressed) => sent.push(pressed),
    async holdClipboard() { throw new Error("CLIPBOARD_KEPT: nothing was done. The clipboard holds more than 20 MB"); },
  });
  const [post, name] = ["post", "name"].map((id) => document.getElementById(id));
  Object.defineProperty(post, "isContentEditable", { value: true });
  document.execCommand = (_command, _ui, text) => { document.activeElement[document.activeElement === post ? "textContent" : "value"] = text; };
  name.addEventListener("input", (event) => { if (event.inputType === "insertReplacementText") name.value = "old"; }); // as some frameworks do

  const FILLED = "Filled (what is on the clipboard could not be put back: page editing commands, not native paste; clipboard untouched)";
  assert.equal(await tools.fill({ selector: "#post", value: "new" }), FILLED);
  assert.equal(await tools.fill({ selector: "#name", value: "new" }), FILLED);
  assert.deepEqual([post.textContent, name.value, sent], ["new", "new", []]);

  // An editor whose own component does not follow, so the text would be pasted into it.
  const model = { setValue(text) { this.text = text; } };
  window.monaco = { editor: { getModels: () => [model] } };
  assert.match(await tools.replaceEditorContent({ text: "the first line\ntwo" }),
    /^Monaco\(model\): replaced 2 lines \(what is on the clipboard could not be put back, so this was no real paste: look whether the page kept it\)$/);
  assert.equal(model.text, "the first line\ntwo");
});
