#!/usr/bin/env node
/**
 * A rich text editor (Draft.js on X, Slate on Discord, Lexical, Quill, ProseMirror, CKEditor) keeps
 * a text of its own beside the one on the page. safari_fill wrote into the page, said "Filled", and
 * the site went on seeing an empty box: its button stayed off, or what was sent was the old text.
 *
 * The real command code of background.js and the real bridge of command-content.js run here against
 * a small editor that is made like those: it draws what it holds, learns of the selection a moment
 * later, takes a paste and a cut, and hears nothing of a text that is only put into the page.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";
import { openRefBook } from "../src/snapshot-refs.js";

const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");
const BACKGROUND = read("../extension/background.js");
const HAND = read("../extension/hand.js");
const COMMAND_CONTENT = HAND + read("../extension/command-content.js");

function cut(source, name) {
  const at = source.search(new RegExp(`^(?:async )?function ${name}\\(`, "m"));
  assert.ok(at >= 0, `${name} is there`);
  return source.slice(at, source.indexOf("\n}\n", at) + 2);
}
function commandCase(from, to) {
  const start = BACKGROUND.indexOf(`case "${from}": `), end = BACKGROUND.indexOf(`case "${to}": `, start);
  assert.ok(start > 0 && end > start, `${from} is there`);
  return BACKGROUND.slice(start, end);
}

// What jsdom does not have of a page that can be edited.
function editable(window) {
  const { document } = window;
  Object.defineProperty(window.HTMLElement.prototype, "isContentEditable", {
    get() { return !!this.closest('[contenteditable]:not([contenteditable="false"])'); },
  });
  window.DataTransfer = class {
    #data = {};
    setData(type, text) { this.#data[type] = text; }
    getData(type) { return this.#data[type] ?? ""; }
    get types() { return Object.keys(this.#data); }
  };
  window.ClipboardEvent = class extends window.Event {
    constructor(type, init) { super(type, init); this.clipboardData = init.clipboardData; }
  };
  window.MessageChannel = MessageChannel;
  window.commands = [];
  document.execCommand = (command, _ui, text) => {
    window.commands.push([command, text]);
    const at = document.activeElement;
    if ("value" in at) {
      at.value += text;
      return true;
    }
    if (command === "selectAll") { window.getSelection().selectAllChildren(at); return true; }
    const range = window.getSelection().rangeCount && window.getSelection().getRangeAt(0);
    if (!range) return false;
    range.deleteContents();
    if (command === "insertText") range.insertNode(document.createTextNode(text));
    range.collapse(false);
    at.dispatchEvent(new window.InputEvent("input", { bubbles: true, inputType: command === "delete" ? "deleteContentBackward" : "insertText", data: text }));
    return true;
  };
}

// lateCut: Draft.js lets the browser cut, and draws what is left of its text a moment later.
function editorOn(el, { text = "", lateCut = false } = {}) {
  const { document } = el.ownerDocument.defaultView, window = el.ownerDocument.defaultView;
  const editor = { text, pastes: 0, all: false };
  const draw = () => { el.innerHTML = ""; for (const line of editor.text.split("\n")) el.append(Object.assign(document.createElement("p"), { textContent: line })); };
  document.addEventListener("selectionchange", () => {
    const { anchorNode, anchorOffset, focusOffset, isCollapsed } = window.getSelection();
    editor.all = !isCollapsed && anchorNode === el && !anchorOffset && focusOffset === el.childNodes.length;
  });
  el.addEventListener("paste", (e) => {
    e.preventDefault();
    editor.pastes++;
    const more = e.clipboardData.getData("text/plain");
    editor.text = editor.all ? more : editor.text + more;
    editor.all = false;
    setTimeout(draw, 5);
  });
  el.addEventListener("cut", (e) => {
    if (!lateCut) e.preventDefault();
    if (!editor.all) return;
    setTimeout(() => { editor.text = ""; draw(); }, 5);
  });
  draw();
  return editor;
}

function extension(html, { url = "https://social.example/", frame = "", bridge = true } = {}) {
  const open = (body, at) => new JSDOM(`<!doctype html><body>${body}</body>`, { url: at, runScripts: "outside-only", pretendToBeVisual: true }).window;
  const top = open(html, url), inner = open(frame, "https://frame.example/");
  for (const window of [top, inner]) editable(window);
  // To the end of the text: the only move of the caret that is asked for here, and jsdom knows none.
  for (const { Selection, document } of [top, inner]) Selection.prototype.modify = function () { this.collapse(document.activeElement, document.activeElement.childNodes.length); };
  top.browser = {
    runtime: { connect: () => ({ postMessage() {}, disconnect() {}, onDisconnect: { addListener() {} } }), onMessage: { addListener() {}, removeListener() {} }, sendMessage: async () => ({}) },
    storage: { local: { get: async () => ({ mcpEnabled: false }), set: async () => {} }, onChanged: { addListener() {}, removeListener() {} } },
  };
  top.eval(COMMAND_CONTENT);
  const frames = [{ frameId: 0, window: top }, { frameId: 3, window: inner }];
  const browser = {
    tabs: {
      get: async (id) => ({ id, status: "complete", url }),
      sendMessage: (_tab, message) => new Promise((done, fail) => {
        // As in a tab that was there before an update of the extension.
        if (!bridge) return fail(new Error("Could not establish connection. Receiving end does not exist."));
        if (!top.__mcpContentCommandState.listener(message, {}, done)) done(undefined);
      }),
    },
    scripting: {
      executeScript: async ({ target, world, func, args = [] }) => Promise.all(frames
        .filter(({ frameId }) => target.allFrames || (target.frameIds || [0]).includes(frameId))
        .map(async ({ frameId, window }) => {
          window.world = world;
          const seen = world === "ISOLATED"
            ? new Proxy(window, { get: (real, key) => (String(key).startsWith("__mcp") ? undefined : Reflect.get(real, key)) })
            : window;
          return { frameId, result: await window.eval(`(function (window) { return (${func}); })`)(seen)(...args) };
        })),
    },
  };
  const deps = {
    browser, tabId: 1, targetTab: { id: 1, url }, MAIN_WORLD_INJECT_MS: 3000, _PAGE_ANSWER_MS: 10000,
    _PAGE_SILENT: "(the page is not answering)", _helpersInjected: new Map(), _injectionBlockedTabs: new Set(), waitForTabLoad: async () => {},
    sleep: (ms) => new Promise((done) => setTimeout(done, ms)), getActiveTab: async () => ({ id: 1 }), _ask: (question) => question(),
    console: { ...console, warn() {} }, _keptOut: [],
  };
  const functions = ["_scriptArgs", "_withInjectionDeadline", "sendContentCommand", "_contentBridgeListening", "execInTab", "execInTabIsolated", "_runInFrames", "_executeInFrames",
    "_executeAllFrames", "execInFirstMatchingFrameMutating", "_chooseInList", "chooseInTab", "_fillEditor", "_fillCodeMirror", "fillEditorInTab", "_typeText", "_fillMedium", "_byHand", "_deepQueryScript"];
  const cases = [commandCase("fill", "type_text"), commandCase("type_text", "extract_links"), commandCase("clear_field", "select_option"),
    commandCase("fill_form", "scroll_to"), commandCase("replace_editor", "get_element")];
  const run = new Function(...Object.keys(deps),
    `${HAND}\n${functions.map((name) => cut(BACKGROUND, name)).join("\n")}\nreturn async (type, payload) => { switch (type) { ${cases.join("\n")} } };`)(...Object.values(deps));
  return { top, inner, run, $: (selector) => top.document.querySelector(selector) };
}
const BOX = '<div id="box" contenteditable="true"></div>';
const soon = () => new Promise((done) => setTimeout(done, 40));

for (const lateCut of [false, true]) {
  for (const bridge of [true, false]) {
    test(`safari_fill reaches the editor itself${lateCut ? ", one that lets the browser cut" : ""}${bridge ? "" : ", in a tab from before an update"}`, async () => {
      const { run, $ } = extension(BOX, { bridge });
      const editor = editorOn($("#box"), { text: "a draft of before", lateCut });
      assert.equal(await run("fill", { selector: "#box", value: "5 < 7 & \"so\" on" }), "Filled the editor: 15 chars");
      assert.equal(editor.text, "5 < 7 & \"so\" on", "in place of what it held");
      assert.equal(await run("fill", { selector: "#box", value: "one\ntwo" }), "Filled the editor: 7 chars");
      assert.equal(editor.text, "one\ntwo");
      assert.equal(await run("fill", { selector: "#box", value: "" }), "Emptied the editor");
      await soon();
      assert.equal(editor.text, "");
      assert.equal(editor.pastes, 2, "a text is given to it once");
    });
  }
}

test("an editable element that no editor looks after gets the text from the browser", async () => {
  const { run, $, top } = extension('<div id="box" contenteditable="true">old <b>text</b></div>');
  let heard = 0;
  $("#box").addEventListener("input", () => { heard++; });
  assert.equal(await run("fill", { selector: "#box", value: "new" }), "Filled the editor: 3 chars");
  assert.equal($("#box").textContent, "new");
  assert.equal(heard, 1);
  top.document.execCommand = () => false; // the browser does not take it either
  assert.equal(await run("fill", { selector: "#box", value: "newer" }), "Filled contenteditable: 5 chars");
  assert.equal($("#box").textContent, "newer");
  assert.equal(heard, 2);
});

test("a page that takes the paste and shows none of it is not called filled", async () => {
  const { run, $ } = extension('<div id="box" contenteditable="true">old</div>');
  $("#box").addEventListener("paste", (e) => e.preventDefault());
  assert.equal(await run("fill", { selector: "#box", value: "new" }),
    'The text was given to the editor, which now shows "old". Look at the page before you go on');
});

test("an editor in a frame is filled there", async () => {
  const { run, inner } = extension("<p>around it</p>", { frame: BOX });
  const editor = editorOn(inner.document.querySelector("#box"), { text: "old" });
  assert.equal(await run("fill", { selector: "#box", value: "in the frame" }), "Filled the editor: 12 chars");
  assert.equal(editor.text, "in the frame");
});

test("a ref leads to the editor that has it, and not to a copy that took its mark", async () => {
  const { run, $, top } = extension(`<div>${BOX}</div>`);
  const editor = editorOn($("#box"), { text: "old" });
  const ref = top.eval(`(${openRefBook})(3, "")`)($("#box"));
  const copy = $("#box").cloneNode(true);
  copy.id = "copy";
  $("#box").before(copy);
  const beside = editorOn(copy, { text: "old" });
  for (const [command, more, text] of [["clear_field", {}, ""], ["type_text", { text: "one\ntwo" }, "one\ntwo"], ["fill", { value: "new" }, "new"]]) {
    copy.setAttribute("data-mcp-ref", ref);
    $("#box").removeAttribute("data-mcp-ref");
    await run(command, { selector: `[data-mcp-ref="${ref}"]`, ...more });
    await soon();
    assert.deepEqual([editor.text, beside.text], [text, "old"], command);
  }
});

test("safari_fill_form fills an editor among the other fields, in their order", async () => {
  const { run, $ } = extension(`<input id="title">${BOX}<select id="to"><option>All</option><option>Friends</option></select><input id="tag">`);
  const editor = editorOn($("#box"));
  const said = await run("fill_form", { fields: [
    { selector: "#title", value: "Hello" }, { selector: "#box", value: "a post" }, { selector: "#to", value: "Friends" }, { selector: "#tag", value: "x" },
  ] });
  assert.deepEqual(said.split("\n").map((line) => line.split(/[:"]/)[0].trim()), ["Filled", "Filled the editor", "Selected", "Filled"]);
  assert.deepEqual([$("#title").value, editor.text, $("#to").value, $("#tag").value], ["Hello", "a post", "Friends", "x"]);
});

test("safari_clear_field and safari_replace_editor go the same way", async () => {
  const { run, $ } = extension(BOX);
  const editor = editorOn($("#box"), { text: "old" });
  assert.equal(await run("clear_field", { selector: "#box" }), "Emptied the editor");
  await soon();
  assert.equal(editor.text, "");
  $("#box").tabIndex = 0;
  $("#box").focus();
  assert.equal(await run("replace_editor", { text: "all new" }), "Filled the editor: 7 chars");
  assert.equal(editor.text, "all new");
});

// A line break in the middle of insertText took the whole composer of Draft.js off the page.
test("safari_type_text adds a text of several lines as one paste", async () => {
  const { run, $, top } = extension(BOX);
  const editor = editorOn($("#box"), { text: "first " });
  assert.equal(await run("type_text", { selector: "#box", text: "one\ntwo" }), "Typed 7 chars");
  assert.equal(editor.text, "first one\ntwo");
  assert.deepEqual(top.commands, []);
});

// So did any text in an empty line of it: insertText takes away the <br> that Draft.js draws there and removes itself.
test("safari_type_text gives an empty line of Draft.js its text as a paste", async () => {
  const { run, $, top } = extension(BOX);
  const editor = editorOn($("#box"));
  $("#box p").innerHTML = '<span><br data-text="true"></span>';
  assert.equal(await run("type_text", { selector: "#box", text: "Hello" }), "Typed 5 chars");
  assert.deepEqual([editor.text, editor.pastes, top.commands], ["Hello", 1, []]);
  await run("type_text", { text: " there" });
  assert.deepEqual([editor.pastes, top.commands], [1, [["insertText", " there"]]], "where some text is, the browser types as before");
  $("#box").innerHTML = '<p><span data-text="true">One</span></p><p><span data-text="true">Two</span></p>';
  top.getSelection().selectAllChildren($("#box"));
  await run("type_text", { text: "Over all" });
  assert.deepEqual([editor.pastes, top.commands.length], [2, 1], "a text over marked lines is a paste too");
});

// CodeMirror 6, as n8n has it. Behind another tab it puts its own caret back a moment after a script has marked its text, so
// what was pasted then stood behind the old text, under "Filled the editor". Of a long text the page holds a part only.
function codeMirrorOn(el, text, { readOnly = false, oneLine = false } = {}) {
  const asText = (lines) => ({ length: lines.length, toString: () => lines });
  const view = {
    state: { doc: asText(text), readOnly, toText: asText }, focus: () => el.focus(), posAtDOM: () => view.state.doc.length,
    dispatch({ changes: { from, to = from, insert } }) {
      const all = String(view.state.doc), next = all.slice(0, from) + insert + all.slice(to);
      if (!oneLine || !next.includes("\n")) view.state.doc = asText(next);
      el.textContent = String(view.state.doc).split("\n")[0];
    },
  };
  el.textContent = text.split("\n")[0];
  return view;
}
const CODE = '<div class="cm-editor"><div class="cm-content" id="code" contenteditable="true"></div></div>';

test("safari_fill, safari_clear_field and several typed lines write into the whole text of CodeMirror", async () => {
  for (const name of ["cmView", "cmTile"]) {
    const { run, $ } = extension(CODE), view = codeMirrorOn($("#code"), "const a = 1;\nreturn a;");
    $("#code")[name] = { view };
    assert.equal(await run("fill", { selector: "#code", value: "one\ntwo" }), "Filled the editor: 7 chars");
    assert.equal(String(view.state.doc), "one\ntwo", "in place of all of it");
    assert.equal(await run("type_text", { selector: "#code", text: "\nthree" }), "Typed 6 chars");
    assert.equal(String(view.state.doc), "one\ntwo\nthree");
    assert.equal(await run("clear_field", { selector: "#code" }), "Emptied the editor");
    assert.equal(String(view.state.doc), "");
  }
});

// On a site that refuses scripts the extension does it alone. It looked for the view on the box around the lines, where there
// is none, and answered "No code editor found on page", or put the text into the one that happened to come last.
test("safari_replace_editor writes into the CodeMirror with the caret, else into the last one that takes a text", async () => {
  const { run, $ } = extension(`<button id="b">Elsewhere</button>${CODE}${CODE.replace('id="code"', 'id="last"')}${CODE.replace('id="code"', 'id="fixed"')}`);
  const [one, last, fixed] = [codeMirrorOn($("#code"), "one"), codeMirrorOn($("#last"), "two\nlines"), codeMirrorOn($("#fixed"), "three", { readOnly: true })];
  $("#code").cmView = { view: one };
  $("#last").cmTile = { view: last };
  $("#fixed").cmTile = { view: fixed };
  const held = () => [one, last, fixed].map((view) => String(view.state.doc));
  assert.equal(await run("replace_editor", { text: "a();\nb();" }), "CodeMirror6: replaced 2 lines");
  assert.deepEqual(held(), ["one", "a();\nb();", "three"]);
  $("#code").focus();
  assert.equal(await run("replace_editor", { text: "here" }), "CodeMirror6: replaced 1 lines");
  assert.deepEqual(held(), ["here", "a();\nb();", "three"]);
  $("#b").focus();
  one.state.readOnly = last.state.readOnly = true;
  assert.equal(await run("replace_editor", { text: "no" }), "No code editor found on page that takes a text: the one there is read-only");
  assert.deepEqual(held(), ["here", "a();\nb();", "three"]);
});

test("a CodeMirror in a frame is written into by its own view as well", async () => {
  const { run, inner } = extension("", { frame: CODE }), el = inner.document.getElementById("code"), view = codeMirrorOn(el, "old\ntext");
  // What a page puts on its elements is seen in its own world only.
  Object.defineProperty(el, "cmTile", { get: () => (inner.world === "ISOLATED" ? undefined : { view }) });
  assert.equal(await run("fill", { selector: "#code", value: "new" }), "Filled the editor: 3 chars");
  assert.equal(String(view.state.doc), "new");
});

test("a CodeMirror that does not take the text is not called filled", async () => {
  const one = extension(CODE), view = codeMirrorOn(one.$("#code"), "old", { oneLine: true });
  one.$("#code").cmTile = { view };
  assert.match(await one.run("fill", { selector: "#code", value: "a\nb" }), /^The text was given to the editor, which now shows "old"/);
  const locked = extension(CODE), fixed = codeMirrorOn(locked.$("#code"), "old", { readOnly: true });
  locked.$("#code").cmTile = { view: fixed };
  await locked.run("fill", { selector: "#code", value: "new" });
  assert.equal(String(fixed.state.doc), "old", "nobody can type into it, and nothing goes past that");
});

test("Medium's editor is typed into, and what it holds is left alone", async () => {
  const { run, $, top } = extension(BOX, { url: "https://medium.com/new-story" });
  let pasted = 0;
  $("#box").addEventListener("paste", () => { pasted++; });
  $("#box").tabIndex = 0;
  assert.match(await run("fill", { selector: "#box", value: "ab" }), /Closure char-by-char, 2 chars/);
  assert.deepEqual(top.commands, [["insertText", "a"], ["insertText", "b"]]);
  $("#box").textContent = "a story";
  assert.match(await run("fill", { selector: "#box", value: "new" }), /^ERROR: Closure\/Medium/);
  assert.equal($("#box").textContent, "a story");
  assert.equal(pasted, 0);
});

test("a field that is switched off is not filled, and the reply says so", async () => {
  const { run, $ } = extension('<input id="off" disabled value="old"><div id="box" contenteditable="true" aria-disabled="true">old</div>');
  for (const selector of ["#off", "#box"]) assert.match(await run("fill", { selector, value: "new" }), /^Element is DISABLED/);
  assert.equal($("#off").value, "old");
  assert.equal($("#box").textContent, "old");
});
