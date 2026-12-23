#!/usr/bin/env node
/**
 * What safari_type_text is given is what stands there. A filter with quotes, a piece of JSON, a command: they arrived with
 * curly quotes and a long dash, because macOS replaces them by itself wherever somebody types and the spelling is checked.
 * One page, through every way into it.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { inEveryWay } from "./hand-lab.mjs";
import { likeAMac } from "./typing-lab.mjs";

const TEXT = `{"name": "Dana"} --amend`;
const LONG = `${TEXT} `.repeat(10); // goes in as one piece

test("quotes and dashes stand there as they were typed, and the page keeps its own spelling check", async () => {
  await inEveryWay(`<input id="field"><textarea id="area" spellcheck="true"></textarea><div id="editor" contenteditable tabindex="0"></div>`, async (lab) => {
    likeAMac(lab.window);
    for (const [selector, own] of [["#field", null], ["#area", "true"], ["#editor", null]]) {
      const el = lab.$(selector), heard = [];
      for (const type of ["beforeinput", "input"]) el.addEventListener(type, (event) => heard.push(`${type} ${event.inputType}`));
      for (const text of [TEXT, LONG]) {
        const before = el.value ?? el.textContent;
        assert.match(await lab.run("type_text", { selector, text }), new RegExp(`^Typed ${text.length} chars`));
        assert.equal(el.value ?? el.textContent, before + text, selector);
      }
      assert.equal(el.getAttribute("spellcheck"), own, `${selector} has its own spellcheck again`);
      assert.deepEqual([...new Set(heard)], ["beforeinput insertText", "input insertText"]);
    }
  });
});

test("a field that makes a tag of each word and is empty again has taken them", async () => {
  await inEveryWay(`<input id="tags">`, async (lab) => {
    likeAMac(lab.window);
    const field = lab.$("#tags"), tags = [];
    field.addEventListener("keydown", (event) => {
      if (event.key !== ",") return;
      event.preventDefault();
      tags.push(field.value);
      field.value = "";
    });
    assert.match(await lab.run("type_text", { selector: "#tags", text: "red,blue," }), /^Typed 9 chars/);
    assert.deepEqual(tags, ["red", "blue"]);
    field.addEventListener("input", () => { field.value = ""; }); // and one that refuses each letter has not
    assert.match(await lab.run("type_text", { selector: "#tags", text: "abc" }), /^The field took nothing/);
  }, ["the bridge", "a frame"]);
});

test("a paragraph that asks for the spelling check itself, and a key after the text", async () => {
  await inEveryWay(`<div id="editor" contenteditable tabindex="0"><p spellcheck="true"></p></div>`, async (lab) => {
    likeAMac(lab.window);
    const editor = lab.$("#editor"), line = editor.firstChild;
    lab.window.getSelection().setPosition(line, 0);
    await lab.run("type_text", { selector: "#editor", text: `"x" --` });
    await lab.run("press_key", { key: " " });
    assert.equal(line.textContent.trimEnd(), `"x" --`);
    assert.equal(line.getAttribute("spellcheck"), "true");
  }, ["the bridge"]);
});
