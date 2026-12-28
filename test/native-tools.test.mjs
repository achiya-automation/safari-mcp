#!/usr/bin/env node
/**
 * safari_native_click, safari_native_hover, safari_native_type and safari_native_keyboard on a Mac
 * where Safari does not let AppleScript run page scripts, as every new Mac does.
 *
 * They read and prepare the page through the extension and send real input. macOS hands real input
 * to a window, so what these tests hold is where it ends up: in the session's tab, or nowhere. The
 * whole of safari.js runs here over the Safari of fake-mac.mjs, which delivers input as macOS does.
 *
 * Run:  node --test --test-force-exit test/native-tools.test.mjs
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { shownInside } from "../src/blocked-hosts.js";
import { lineError, noAnswer } from "../src/lane.js";
import { calls, COPIED, mac, OURS, PAUSED, SHOP, tab } from "./fake-mac.mjs";
import { wholeSafari } from "./whole-safari.mjs";

const TOOLS = {
  native_click: { call: (s) => s.nativeClick({ selector: "#go" }), lands: ["press BUTTON in 7"], nothing: "Nothing was clicked" },
  native_hover: { call: (s) => s.nativeHover({ selector: "#go" }), lands: ["hover in 7"], nothing: "Nothing was hovered" },
  "native_type into a field": { call: (s) => s.nativeType({ selector: "#email", value: "X" }), lands: ["value INPUT in 7"], nothing: "Nothing was typed" },
  "native_type into an editor": { call: (s) => s.nativeType({ selector: "#note", value: "X" }), lands: ["key cmd+9 in 7"], nothing: "Nothing was typed", keys: true },
  native_keyboard: { call: (s) => s.nativeKeyboard({ key: "enter" }), lands: ["key 36 in 7"], nothing: "No key was sent", keys: true },
  "native_click that copies": { call: (s) => s.nativeClick({ selector: "#go", copies: true }), lands: ["press BUTTON in 7"], nothing: "Nothing was clicked" },
  "native_keyboard that copies": { call: (s) => s.nativeKeyboard({ key: "c", modifiers: ["cmd"] }), lands: ["key cmd+8 in 7"], nothing: "No key was sent", keys: true },
};
const EACH = Object.entries(TOOLS);
const KEYS = EACH.filter(([, tool]) => tool.keys);
const NAMED = EACH.filter(([, tool]) => !tool.keys); // these name their window or their element

const settled = () => new Promise(setImmediate); // what a call leaves running has run
const refusal = async (promise) => {
  let said;
  try { said = await promise; } catch (err) { return err.message; }
  assert.fail(`it was not refused, and said: ${said}`);
};
const switches = (app) => app.log.filter((line) => /^(select|give back \d)/.test(line));
function untouched(app, name) {
  assert.deepEqual(app.events, [], `${name} sent something`);
  assert.deepEqual(app.shows(), app.shownBefore, `${name} left another tab on show`);
  assert.equal(app.clipboard, COPIED, `${name} left something on the clipboard`);
}

// ---------- it reaches the session's tab ----------

for (const profile of ["", "Work"]) {
  test(`${profile ? "in a profile" : "without a profile"}, each tool acts in the session's tab, and the user's tab is on show again`, async () => {
    for (const [name, tool] of EACH) {
      const app = mac({ profile });
      await app.call(tool.call);
      assert.deepEqual(app.events, tool.lands, name);
      assert.deepEqual(switches(app), ["select 2 in 11", "give back 1 in 11"], name);
      assert.deepEqual(app.shows(), app.shownBefore, name);
      assert.equal(app.clipboard, COPIED, name);
    }
  });
}

test("a session's tab that is on show stays there, and nothing is switched", async () => {
  for (const [name, tool] of EACH) {
    const app = mac();
    app.window(11).current = 2;
    await app.call(tool.call);
    assert.deepEqual(app.events, tool.lands, name);
    assert.deepEqual([switches(app), app.shows()], [[], { 11: 2, 22: 1 }], name);
  }
});

test("with another window in front, a click, a hover and a field's text still reach the session's tab", async () => {
  // The window in front shows a page with the same ids. A press goes to the first element that has
  // the id, so with the page's own id it would land there.
  for (const [name, tool] of NAMED) {
    const app = mac({ front: 22 });
    await app.call(tool.call);
    assert.deepEqual(app.events, tool.lands, name);
    assert.equal(app.front, 22, "the user's window stays in front");
  }
});

test("the page's own handlers see the id they know, and it stays", async () => {
  const app = mac();
  const { document } = app.window(11).tabs[1].page;
  const seen = [];
  for (const type of ["mousedown", "click", "beforeinput", "input"]) document.addEventListener(type, (e) => seen.push(`${type} ${e.target.id}`), true);
  await app.call((s) => s.nativeClick({ selector: "#go" }));
  await app.call((s) => s.nativeType({ selector: "#email", value: "X" }));
  assert.deepEqual(seen, ["mousedown go", "click go", "beforeinput email", "input email"]);
  assert.deepEqual([...document.querySelectorAll("[id]")].map((el) => el.id), ["go", "email", "note"]);

  // No event arrived at all: the id goes back anyway.
  app.denied = "ax-dom-not-found (visited 90 nodes)";
  assert.match(await refusal(app.call((s) => s.nativeClick({ selector: "#go" }))), /^Nothing was clicked: Safari's accessibility tree does not hold this element/);
  await settled();
  assert.deepEqual([...document.querySelectorAll("[id]")].map((el) => el.id), ["go", "email", "note"]);
});

test("a click that opens another page does not keep the user's tab away until that page answers", async () => {
  const app = mac();
  app.after(/^press$/, () => { app.gone = true; });
  assert.match(await app.call(TOOLS.native_click.call), /^Native clicked: BUTTON "Buy"/);
  assert.deepEqual([app.events, app.shows()], [["press BUTTON in 7"], app.shownBefore]);
});

test("text goes in at the caret, and the caret ends up behind it", async () => {
  const app = mac();
  const field = app.window(11).tabs[1].page.document.getElementById("email");
  field.setSelectionRange(1, 1);
  await app.call((s) => s.nativeType({ selector: "#email", value: "-X-" }));
  assert.deepEqual([field.value, field.selectionStart, field.selectionEnd], ["a-X-b", 4, 4]);
});

test("an element is found by its ref, its text or a point as well", async () => {
  for (const target of [{ ref: "3_1" }, { text: "Buy" }, { x: 15, y: 25 }]) {
    const app = mac();
    app.window(11).tabs[1].page.document.getElementById("go").setAttribute("data-mcp-ref", "3_1");
    assert.match(await app.call((s) => s.nativeClick(target)), /^Native clicked: BUTTON "Buy"/);
    assert.deepEqual(app.events, ["press BUTTON in 7"], JSON.stringify(target));
  }
});

// ---------- nothing is sent ----------

test("a key is not sent while another window is in front, and the clipboard is left alone", async () => {
  for (const [name, tool] of KEYS) {
    const app = mac({ front: 22 });
    const said = await refusal(app.call(tool.call));
    assert.ok(said.startsWith(`${tool.nothing}: another Safari window (id 22) is in front of this session's (id 11)`), said);
    assert.match(said, /safari_press_key/);
    untouched(app, name);
    assert.deepEqual(app.copies, [], `${name} put the text on the clipboard`);
  }
});

test("each tool's description says what the person sees, what it needs, and when it is refused", async () => {
  // The descriptions said that everything stays in the background and that no window matters. What is true of a tool is
  // what it does here, so its words are held against that.
  const source = readFileSync(new URL("../index.js", import.meta.url), "utf8");
  const describes = (tool) => JSON.parse(source.match(new RegExp(`"safari_${tool}",\\n  ("(?:[^"\\\\]|\\\\.)*"),`))[1]);
  const about = {};
  for (const [name, tool] of EACH) {
    const behind = mac();
    const reply = await behind.call(tool.call);
    const covered = mac({ front: 22 });
    const refused = await covered.call(tool.call).then(() => false, (err) => /another Safari window/.test(err.message));
    assert.doesNotMatch(reply, /background|focus|restored/, `${name} says more than it knows`);
    const seen = about[name.split(" ")[0]] ||= {};
    seen.shown ||= switches(behind).length > 0;
    seen.copies ||= behind.copies.length > 0;
    seen.refused ||= refused;
  }
  for (const [tool, { shown, copies, refused }] of Object.entries(about)) {
    const words = describes(tool);
    assert.equal(/The person sees this tab in its window for a moment, then their own tab again/.test(words), shown, tool);
    assert.equal(/while another Safari window is in front of the one with this tab/.test(words), refused, tool);
    assert.equal(/clipboard/.test(words), copies, tool);
    assert.match(words, /Needs the macOS permissions Automation and Accessibility\./, tool);
    assert.match(words, /On a locked screen it \w+ (?:with )?page events instead/, tool);
    assert.doesNotMatch(words, /WAF|bot|steal|background|WITHOUT|always/, tool);
  }
  assert.deepEqual(Object.keys(about), ["native_click", "native_hover", "native_type", "native_keyboard"]);
});

test("nothing is sent when the user picks another tab right before it, and their choice stays", async () => {
  const last = { native_click: "stamp", "native_type into a field": "stamp", native_hover: "measure 11", "native_type into an editor": "measure 11", native_keyboard: "measure 11", "native_keyboard that copies": "measure 11", "native_click that copies": "stamp" };
  for (const [name, tool] of EACH) {
    const app = mac();
    app.after(new RegExp(`^${last[name]}$`), () => { app.window(11).current = 3; });
    const said = await refusal(app.call(tool.call));
    assert.ok(said.startsWith(`${tool.nothing}: another tab is selected in this session's window`), said);
    assert.deepEqual([app.events, app.shows()], [[], { 11: 3, 22: 1 }], name);
    assert.equal(app.clipboard, COPIED, name);
  }
});

test("a tab that moved to another window after the question is followed, and a key is held back there", async () => {
  for (const [name, tool] of EACH) {
    const app = mac();
    app.after(/^list/, () => { app.window(22).tabs.push(...app.window(11).tabs.splice(1, 1)); });
    if (tool.keys) {
      assert.match(await refusal(app.call(tool.call)), /another Safari window \(id 11\) is in front of this session's \(id 22\)/, name);
      untouched(app, name);
    } else {
      await app.call(tool.call);
      assert.deepEqual([app.events, app.shows()], [tool.lands, app.shownBefore], name);
    }
  }
});

test("two windows with the same page and nothing to tell them apart: nothing is switched or sent", async () => {
  const twin = (id, other, mine) => ({ id, current: 1, tabs: [tab(other, "https://mail.example/", "Mail"), tab(mine, SHOP, "Cart")] });
  for (const [name, tool] of EACH) {
    const app = mac({ windows: [twin(11, 1, 5), twin(22, 2, OURS)] });
    const said = await refusal(app.call(tool.call));
    assert.ok(said.startsWith(`${tool.nothing}: two Safari windows show this page`), said);
    untouched(app, name);
    assert.deepEqual(switches(app), [], name);
  }
});

test("on a locked screen nothing happens at all, before the page is touched", async () => {
  for (const [name, tool] of EACH) {
    const app = mac({ locked: true });
    assert.match(await refusal(app.call(tool.call)), /^SCREEN_LOCKED/, name);
    untouched(app, name);
    assert.deepEqual(app.log, [], name);
  }
});

test("what is wrong with the call itself is said while the user's tab is still in place", async () => {
  const wrong = [
    [(s) => s.nativeClick({ selector: "#gone" }), "Nothing was clicked: Element not found: #gone"],
    [(s) => s.nativeHover({ ref: "9_9" }), "Nothing was hovered: Element not found: ref=9_9"],
    [(s) => s.nativeType({ selector: "#gone", value: "X" }), "Nothing was typed: Element not found: #gone"],
    [(s) => s.nativeKeyboard({ key: "hyper" }), 'No key was sent: nativeKeyboard: unsupported key "hyper"'],
    [(s) => s.nativeClick({}), "Nothing was clicked: it needs a selector, text, ref, or x/y coordinates"],
  ];
  for (const [call, starts] of wrong) {
    const app = mac();
    const said = await refusal(app.call(call));
    assert.ok(said.startsWith(starts), said);
    untouched(app, starts);
    assert.deepEqual(switches(app), [], starts);
  }
});

test("a key that would quit, close, hide or put away the person's Safari is not sent", async () => {
  const sent = async (key, modifiers) => {
    const app = mac();
    const said = await refusal(app.call((s) => s.nativeKeyboard({ key, modifiers }))).catch(() => "sent");
    if (said !== "sent") untouched(app, key);
    return said;
  };
  assert.equal(await sent("q", ["cmd"]), "No key was sent: Command-Q would quit the person's Safari. " +
    "For a shortcut of the page itself, safari_press_key gives the keys to the page alone.");
  assert.equal(await sent("W", ["shift", "Cmd"]), "No key was sent: Command-W would close a tab or a window of the person's Safari. " +
    "safari_close_tab closes this tab.");
  for (const [key, ...modifiers] of [["h", "cmd"], ["h", "alt", "cmd"], ["m", "cmd"], ["m", "cmd", "ctrl"], ["w", "cmd", "alt"], ["q", "ctrl", "cmd"]]) {
    assert.match(await sent(key, modifiers), /^No key was sent: Command-[QWHM] would /, `${modifiers}+${key}`);
  }
  for (const [key, ...modifiers] of [["w"], ["m", "shift"], ["h", "ctrl"], ["b", "cmd"], ["enter", "cmd"]]) {
    assert.equal(await sent(key, modifiers), "sent", `${modifiers}+${key}`);
  }
});

test("without the permission for real input it says who can give it, and gives the tab back", async () => {
  const app = mac();
  app.denied = "accessibility-not-granted";
  assert.match(await refusal(app.call(TOOLS.native_click.call)), /^Nothing was clicked: macOS does not allow real clicks and key presses yet\. .*turn on the program that started Safari MCP \(the AI app, the terminal, or node\), .* and turn on safari-helper too if it is in the list\./);
  assert.deepEqual(switches(app), ["select 2 in 11", "give back 1 in 11"]);
  assert.deepEqual(app.shows(), app.shownBefore);
});

// ---------- the clipboard ----------

// Both paste: the one in a section that is open already, the other in its own.
const EDITOR = TOOLS["native_type into an editor"].call;
const FRAME = (s) => s.typeText({ text: "X" }); // into another site's frame, where no script can write
function withFrame(app = mac()) {
  const { document } = app.window(11).tabs[1].page;
  document.body.insertAdjacentHTML("beforeend", "<iframe></iframe>");
  document.querySelector("iframe").focus();
  return app;
}

test("the page has read the text before the user's tab and what they had copied come back", async () => {
  for (const paste of [EDITOR, FRAME]) {
    const app = withFrame();
    assert.match(await app.call(paste), /^Typed 1 chars/);
    assert.deepEqual(app.took, ["X in 7"]);
    assert.deepEqual([app.clipboard, app.shows()], [COPIED, app.shownBefore]);
  }
});

test("nothing is on the clipboard while a paste waits for its turn, and two do not wait for each other", async () => {
  const app = withFrame();
  await app.call(FRAME);
  assert.deepEqual(app.log.filter((line) => /clipboard|^select|^give/.test(line)),
    ["hold the clipboard", "select 2 in 11", "lend the clipboard", "give back 1 in 11", "give back the clipboard"]);
  await Promise.all([FRAME, EDITOR, FRAME].map((paste) => app.call(paste)));
  assert.deepEqual([app.took, app.clipboard], [["X in 7", "X in 7", "X in 7", "X in 7"], COPIED]);
});

test("a clipboard that could not be put back is left alone, and its error keeps its words for index.js", async () => {
  for (const paste of [EDITOR, FRAME]) {
    const app = Object.assign(withFrame(), { kept: "CLIPBOARD_KEPT: nothing was done. The clipboard holds more than 20 MB." });
    assert.equal(await refusal(app.call(paste)), app.kept);
    untouched(app, String(paste));
    if (paste === FRAME) assert.deepEqual(switches(app), []); // known before the user's tab was taken away
  }
});

test("what a real key or a page's own Copy button copies is in the reply, and what the user had copied comes back", async () => {
  for (const name of ["native_keyboard that copies", "native_click that copies"]) {
    const app = mac();
    assert.match(await app.call(TOOLS[name].call),
      /^Native (key: cmd\+c|clicked: BUTTON "Buy").*\nCopied for you, 11 characters\. What the person had copied is on their clipboard again\. The text:\nmarked in 7$/, name);
    assert.deepEqual([app.copies, app.clipboard, app.shows()], [["marked in 7"], COPIED, app.shownBefore], name);
  }
});

test("a paste that nobody reads is not called typed", async () => {
  const app = Object.assign(mac(), { busy: true });
  assert.match(await refusal(app.call(EDITOR)),
    /^It is not certain whether this reached the page \(native paste timeout: nobody read the text from the clipboard within 5 s\)\. Look at the page first/);
  await settled();
  assert.equal(app.clipboard, COPIED);
});

// ---------- the user pauses the agents ----------

test("a pause that comes while the tab is being shown sends nothing, and the call behind it does not show its tab", async () => {
  for (const [name, tool] of EACH) {
    const app = mac().after(/^select/, (now) => { now.paused = true; });
    const said = await Promise.all([refusal(app.call(tool.call)), refusal(app.call(tool.call))]);
    assert.deepEqual(said, [PAUSED, PAUSED], name);
    assert.deepEqual(switches(app), ["select 2 in 11", "give back 1 in 11"], name);
    untouched(app, name);
  }
});

test("a pause that comes while the clipboard makes a paste wait sends no key, and what the user had copied comes back", async () => {
  for (const paste of [EDITOR, FRAME]) {
    for (const step of ["hold", "lend"]) {
      const app = withFrame().after(new RegExp(`^${step} the clipboard$`), (now) => { now.paused = true; });
      assert.equal(await refusal(app.call(paste)), PAUSED);
      untouched(app, `${step}: ${paste}`);
      assert.deepEqual(app.took, []);
    }
  }
});

test("a pause before the paste into a code editor does not send the text there another way", async () => {
  const app = mac().after(/^lend the clipboard$/, (now) => { now.paused = true; });
  const { page } = app.window(11).tabs[1];
  page.document.body.insertAdjacentHTML("beforeend", '<div class="monaco-editor"><textarea class="inputarea"></textarea></div>');
  const given = [];
  page.monaco = { editor: { getModels: () => [{ setValue: (text) => given.push(text) }] } };
  const text = "a first line\nand another";
  assert.equal(await refusal(app.call((s) => s.replaceEditorContent({ text }))), PAUSED);
  assert.deepEqual([given, app.events, app.took], [[text], ["key cmd+0 in 7"], []], "what came before the pause: the editor's own way, then Cmd+A");
  assert.deepEqual([app.clipboard, app.shows()], [COPIED, app.shownBefore]);
});

test("index.js lets the pause answer before each act of safari.js", () => {
  assert.match(readFileSync(new URL("../index.js", import.meta.url), "utf8"), /^safari\.setPauseCheck\(\(how\) => _control\.beforeAppleScript\(how\)\);$/m);
});

// ---------- the second click of a double click ----------

test("a double click is two presses and the page's dblclick; one that stopped halfway says so", async () => {
  const app = mac();
  const button = app.window(11).tabs[1].page.document.getElementById("go");
  const seen = [];
  for (const type of ["click", "dblclick"]) button.addEventListener(type, (e) => seen.push(`${type} ${e.target.id}`));
  assert.match(await app.call((s) => s.nativeClick({ selector: "#go", doubleClick: true })), /^Native double-clicked: BUTTON/);
  assert.deepEqual(app.events, ["press BUTTON in 7", "press BUTTON in 7"]);
  assert.deepEqual(seen, ["click go", "click go", "dblclick go"]);

  const half = mac();
  half.after(/^press$/, () => { half.window(11).current = 3; });
  const said = await refusal(half.call((s) => s.nativeClick({ selector: "#go", doubleClick: true })));
  assert.match(said, /^One click reached BUTTON, and the double click was not completed: another tab is selected/);
  assert.deepEqual(half.events, ["press BUTTON in 7"]);
});

// ---------- the ways of proof ----------

test("without an answer from the extension the marker proves the tab, where AppleScript may read it", async () => {
  for (const extension of ["off", "old", new Error("extension is busy")]) {
    for (const [name, tool] of EACH) {
      const app = mac({ extension, setting: true });
      await app.call(tool.call);
      assert.deepEqual([app.events, app.shows()], [tool.lands, app.shownBefore], name);
      assert.ok(app.log.includes("select 2 by its marker"), name);
    }
  }
});

test("where it may not, the refusal says what is missing on the extension's side", async () => {
  const says = [["off", /the Safari extension is not connected/], ["old", /too old to say where its tab is. Update the Safari MCP app/], [new Error("extension is busy"), /did not say where this session's tab is \(extension is busy\)/]];
  for (const [extension, what] of says) {
    for (const [name, tool] of EACH) {
      const app = mac({ extension });
      const said = await refusal(app.call(tool.call));
      assert.ok(said.startsWith(`${tool.nothing}: `), said);
      assert.match(said, what);
      untouched(app, name);
      assert.deepEqual([switches(app), app.log.includes("a page script from AppleScript")], [[], false], name);
    }
  }
});

test("an extension that is asleep is told in the words every other tool has for it", async () => {
  const asleep = lineError(noAnswer({ type: "get_tab_locus", dispatched: false, waited: 9500, pollAgo: 60_000 }));
  for (const [name, tool] of EACH) {
    const app = mac({ extension: asleep });
    assert.equal(await refusal(app.call(tool.call)), asleep.message, name);
    untouched(app, name);
  }
});

// The window hands real input to whatever lies there, a frame of that site among it.
test("in a page that shows a site agents are kept out of, nothing real is sent, and no other proof is looked for", async () => {
  const blocked = shownInside("bank.test");
  assert.match(blocked.message, /^BLOCKED: nothing ran\. This page shows bank\.test inside itself, .* Use safari_click, safari_fill or safari_press_key/);
  for (const [name, tool] of EACH) {
    const app = mac({ extension: blocked, setting: true });
    assert.equal(await refusal(app.call(tool.call)), blocked.message, name);
    untouched(app, name);
    assert.deepEqual([switches(app), app.log.filter((line) => /AppleScript|scan/.test(line))], [[], []], name);
  }
  // Without the extension the page says which sites it shows.
  const app = mac({ extension: "off", setting: true });
  app.safari.setKeptOut(() => ["bank.test"]);
  const { document } = app.window(11).tabs[1].page;
  const frame = document.body.appendChild(document.createElement("iframe"));
  frame.src = "https://pay.bank.test/form";
  for (const side of ["offsetWidth", "offsetHeight"]) Object.defineProperty(frame, side, { value: 300 });
  for (const [name, tool] of EACH) {
    assert.equal(await refusal(app.call(tool.call)), blocked.message, name);
    untouched(app, name);
  }
});

test("a receipt whose tab is closed keeps its own words", async () => {
  const app = mac({ extension: new Error("Tab safety: this receipt's tab is closed."), setting: true });
  assert.equal(await refusal(app.call(TOOLS.native_keyboard.call)), "Tab safety: this receipt's tab is closed.");
  untouched(app, "native_keyboard");
});

test("a page script that is refused over the tab keeps its words too, and nothing more is asked of the page", async () => {
  for (const [name, tool] of EACH.filter(([name]) => !/keyboard|copies/.test(name))) { // a key asks the page nothing before it is sent, and a copy holds the clipboard in between
    for (const answered of [0, 1, 2]) {
      const app = mac();
      const refuseAfter = (scripts) => {
        if (scripts) app.after(/^page script$/, () => refuseAfter(scripts - 1));
        else app.refuses = "Tab safety: the receipt is not valid for this origin.";
      };
      refuseAfter(answered);
      assert.equal(await refusal(app.call(tool.call)), app.refuses, name);
      assert.deepEqual(app.log, Array(answered + 1).fill("page script"), name);
      untouched(app, name);
    }
  }
});

// ---------- two sessions at once ----------

test("two sessions that send a key at the same moment each reach their own tab", async () => {
  const app = mac();
  await Promise.all([OURS, 3].map((id) => app.call((s) => s.nativeKeyboard({ key: "enter" }), id)));
  assert.deepEqual(app.events, ["key 36 in 7", "key 36 in 3"]);
  assert.deepEqual(switches(app), ["select 2 in 11", "give back 1 in 11", "select 3 in 11", "give back 1 in 11"]);
});

// ---------- the call in index.js ----------

test("the native tools take a receipt, and the extension is asked where that receipt's tab stands", async () => {
  for (const name of ["safari_native_click", "safari_native_hover", "safari_native_keyboard", "safari_native_type"]) {
    const app = calls();
    const [, schema, handler] = app.asTool(name);
    assert.deepEqual(schema, { key: "a key", receipt: "receipt schema" }, name);
    assert.equal(await handler({ receipt: "R9" }), "done");
    assert.deepEqual(await app.route().locate(5000), { index: 2 }, name);
    const [{ ms, ...question }] = app.sent;
    assert.deepEqual(question, { type: "get_tab_locus", receipt: "token of R9", sessionId: "S:c" }, name);
    assert.ok(ms > 4000 && ms <= 5000, `the question may take what the caller gives it, not ${ms} ms`);
  }
});

test("a page that shows a site agents are kept out of ends the call, but for what only needs the window's size", async () => {
  const ends = async (name, inside) => {
    const app = calls({ reply: { index: 2, inside } });
    await app.asTool(name)[2]({});
    return app.route().locate(5000).then(() => "goes on", ({ code, ran, message }) => (code ? `${code}, ran: ${ran}` : message));
  };
  for (const name of ["native_click", "native_hover", "native_keyboard", "native_type", "screenshot", "screenshot_element", "save_pdf", "upload_file"]) {
    assert.equal(await ends(`safari_${name}`, "bank.test"), "BLOCKED, ran: no", name);
    // Not a refusal: the next try may hear what the page shows.
    assert.match(await ends(`safari_${name}`, null), /^the page let nobody ask which sites it shows inside itself/, name);
  }
  for (const name of ["resize", "emulate", "reset_emulation"]) {
    for (const inside of ["bank.test", null]) assert.equal(await ends(`safari_${name}`, inside), "goes on", name);
  }
});

test("where the tab went to another site, the question for its window follows it as a page script does", async () => {
  const app = calls({ reply: new Error("Tab safety: the receipt is not valid for this origin.") });
  await app.asTool("safari_native_keyboard")[2]({ receipt: "R2" });
  await assert.rejects(app.route().locate(1000), {
    message: "native_keyboard with token of R2: Tab safety: the receipt is not valid for this origin. And this is how to go on.",
  });
});

test("a profile waits for its own extension, and without it no other one is asked", async () => {
  for (const verified of [true, false]) {
    const app = calls({ profile: true, verified });
    await app.asTool("safari_native_click")[2]({});
    const asked = app.route().locate(5000);
    if (verified) assert.deepEqual(await asked, { index: 2 });
    else await assert.rejects(asked, { code: "ASLEEP", ran: "no" }); // before the caller stops listening
    assert.deepEqual([app.waited, app.sent.length], [[4500], verified ? 1 : 0]);
  }
});

// ---------- the switch itself ----------

test("asking Safari whether AppleScript may run page scripts does not open a Safari that is closed", async () => {
  for (const running of [true, false]) {
    const ran = [];
    const { allowed } = wholeSafari({
      running, replaced: "function startHelper() {}\nasync function isSafariRunning() { return running; }",
      give: "allowed: appleScriptJSAllowed", promisify: () => async (command) => { ran.push(command); throw new Error("execution error: Safari got an error (8)"); },
    });
    assert.equal(await allowed(), running ? false : null);
    assert.deepEqual(ran, running ? ["osascript"] : []);
  }
});
