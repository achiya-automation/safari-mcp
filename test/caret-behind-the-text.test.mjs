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

test("what is no field gets nothing, and neither does the field that had the caret", async () => {
  await inEveryWay(PAGE, async (lab) => {
    likeAMac(lab.window);
    lab.$("#name").focus();
    assert.match(await lab.run("type_text", { selector: "#box", text: "secret" }), /^Nothing was typed: #box is not a field/);
    assert.equal(lab.$("#name").value, "Dana");
  });
});
