#!/usr/bin/env node
/**
 * Where the caret is after the tool gave a field the focus: behind the text, as after a person's click. It stood before
 * the text of a text area and an editor, and marked all of a field, so that the next key wiped it.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { inEveryWay } from "./hand-lab.mjs";
import { likeAMac } from "./typing-lab.mjs";

const PAGE = `<input id="name" value="Dana"><textarea id="mail">Dear all,</textarea><input id="count" type="number" value="4">
  <div id="doc" contenteditable tabindex="0"><p id="first">One</p><p>Two</p></div><button id="other">Other</button><div id="box">no field</div>`;
const holds = (lab, id) => lab.$(id).value ?? lab.$(id).textContent;

test("typed text and a key after a click go behind what is there", async () => {
  await inEveryWay(PAGE, async (lab) => {
    likeAMac(lab.window);
    for (const [id, text, after] of [["#name", " Levi", "Dana Levi"], ["#mail", " good day", "Dear all, good day"], ["#count", "2", "42"], ["#doc", " three", "OneTwo three"]]) {
      await lab.run("type_text", { selector: id, text });
      assert.equal(holds(lab, id), after);
    }
  });
  await inEveryWay(PAGE, async (lab) => {
    likeAMac(lab.window);
    await lab.run("click", { selector: "#name" });
    const { selectionStart, selectionEnd } = lab.$("#name");
    assert.deepEqual([selectionStart, selectionEnd], [4, 4]);
  });
});

test("a caret and a selection that the page has set stay, and a paragraph gets the text that is meant for it", async () => {
  await inEveryWay(PAGE, async (lab) => {
    likeAMac(lab.window);
    const name = lab.$("#name"), mail = lab.$("#mail");
    name.setSelectionRange(1, 3);
    await lab.run("type_text", { selector: "#name", text: "i" });
    assert.equal(name.value, "Dia");
    mail.addEventListener("focus", () => mail.select());
    await lab.run("type_text", { selector: "#mail", text: "x" });
    assert.equal(mail.value, "x", "a page that marks the text when its field gets the focus wants it replaced");
  });
  await inEveryWay(PAGE, async (lab) => {
    likeAMac(lab.window);
    await lab.run("type_text", { selector: "#first", text: " more" });
    assert.deepEqual([...lab.$("#doc").children].map((line) => line.textContent), ["One more", "Two"]);
  }, ["the bridge", "a frame", "AppleScript"]);
});

// The press lands on the word in the middle of the text. What is typed next belongs behind what the agent has named.
test("a press that lands on a word leaves the caret behind the text of what was named", async () => {
  const text = `<input id="mail"><div id="doc" contenteditable tabindex="0" data-box="0 0 300 100"><p id="first" data-box="0 0 300 100">One <b id="word" data-box="100 40 100 20">dear</b> day.</p> <p>Two.</p></div>`;
  for (const [named, wanted] of [["#doc", "One dear day. Two.!"], ["#first", "One dear day.! Two."], ["#word", "One dear! day. Two."]]) {
    await inEveryWay(text, async (lab, way) => {
      likeAMac(lab.window);
      await lab.run("fill", { selector: "#mail", value: "x" });
      await lab.run("click", { selector: named });
      await lab.run("type_text", { text: "!" });
      assert.equal(holds(lab, "#doc"), wanted, `${named}, ${way}`);
    }, ["the bridge", "AppleScript"]);
  }
});

test("an editor that is the whole of its frame is typed into, by its name and where the caret is", async () => {
  await inEveryWay("<p>Hello</p>", async (lab) => {
    likeAMac(lab.window);
    const { body } = lab.window.document;
    Object.assign(body, { id: "rich", tabIndex: 0 }).setAttribute("contenteditable", "true");
    assert.equal(await lab.run("type_text", { selector: "#rich", text: " there" }), "Typed 6 chars");
    lab.window.frameElement.focus(); // which a browser does by itself
    assert.equal(await lab.run("type_text", { text: ", Dana" }), "Typed 6 chars");
    assert.equal(await lab.run("press_key", { key: "!" }), "Pressed: ! (typed)");
    assert.equal(body.textContent, "Hello there, Dana!");
  }, ["a frame"]);
});

test("an editor keeps its caret while a button of its tool bar has the focus, and a field beside it gets its own text", async () => {
  await inEveryWay(`<button id="bold">Bold</button><input id="title"><div id="text" class="ProseMirror" contenteditable>Hello</div>`, async (lab) => {
    likeAMac(lab.window);
    const text = lab.$("#text"), view = { state: { tr: { insertText: (words) => words } }, dispatch: (words) => text.append(words), focus() {} };
    text.pmViewDesc = { view };
    await lab.run("click", { selector: "#bold" });
    assert.equal(await lab.run("type_text", { text: " world" }), "Typed 6 chars (ProseMirror API)");
    await lab.run("type_text", { selector: "#title", text: "News" });
    assert.deepEqual([text.textContent, lab.$("#title").value], ["Hello world", "News"]);
  }, ["the bridge", "the bridge is gone"]);
});

test("a field that does not show is told apart from what is no field", async () => {
  await inEveryWay(`<div hidden><textarea id="code"></textarea></div>`, async (lab) => {
    likeAMac(lab.window);
    lab.$("#code").focus = () => {}; // Safari gives no focus to what it does not draw
    assert.match(await lab.run("type_text", { selector: "#code", text: "x" }), /^Nothing was typed: #code does not show, .*safari_fill$/);
  }, ["the bridge", "a frame"]);
});

test("what is no field gets nothing, and neither does the field that had the caret", async () => {
  await inEveryWay(PAGE, async (lab) => {
    likeAMac(lab.window);
    lab.$("#name").focus();
    assert.match(await lab.run("type_text", { selector: "#box", text: "secret" }), /^Nothing was typed: #box is not a field/);
    assert.equal(lab.$("#name").value, "Dana");
  });
});
