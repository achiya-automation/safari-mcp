#!/usr/bin/env node
/**
 * safari_replace_editor in CodeMirror 6. Its view hangs on the element that holds the lines (.cm-content), as `cmView`, and
 * since 6.39 as `cmTile`. It was looked for on the box around that (.cm-editor), where there is none, so the text went in
 * as a paste into whatever could be edited, or nowhere.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { pageLab } from "./page-lab.mjs";

const editor = (text, readOnly = false) => {
  const view = {
    state: { doc: { length: text.length, toString: () => text }, readOnly },
    dispatch({ changes: { from, to, insert } }) { text = text.slice(0, from) + insert + text.slice(to); },
  };
  return { view, holds: () => text };
};

for (const [name, asOneLine] of [["cmView", false], ["cmTile", false], ["cmView", true]]) {
  test(`the text goes to the view behind ${name}, in the last editor of the page${asOneLine ? " (through AppleScript)" : ""}`, async () => {
    const { document, tools } = pageLab(`<div class="cm-editor"><div class="cm-content" contenteditable="true">one</div></div>
      <div class="cm-editor"><div class="cm-content" contenteditable="true">two</div></div>`, ["replaceEditorContent"], { asOneLine });
    const [first, last] = [editor("one"), editor("two")];
    const [one, two] = document.querySelectorAll(".cm-content");
    one[name] = first;
    two[name] = last;
    assert.equal(await tools.replaceEditorContent({ text: "if ready:\n  go('\\\\n')" }), "CodeMirror6: replaced 2 lines");
    assert.deepEqual([first.holds(), last.holds()], ["one", "if ready:\n  go('\\\\n')"]);
  });
}

test("the editor with the caret comes first, and one that nobody may write in is passed over", async () => {
  const lines = (id) => `<div class="cm-editor"><div class="cm-content" id="${id}" contenteditable="true" tabindex="0">${id}</div></div>`;
  const { document, tools } = pageLab(lines("one") + lines("two") + lines("three"), ["replaceEditorContent"]);
  const [one, two, three] = [editor("one"), editor("two"), editor("three", true)];
  for (const [id, view] of [["one", one], ["two", two], ["three", three]]) document.getElementById(id).cmTile = view;
  await tools.replaceEditorContent({ text: "last" });
  document.getElementById("one").focus();
  await tools.replaceEditorContent({ text: "first" });
  assert.deepEqual([one, two, three].map((view) => view.holds()), ["first", "last", "three"]);
});
