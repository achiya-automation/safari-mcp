/**
 * A picture without an `alt` is a fault of its page. One with an empty `alt` is right: it is decorative, and a screen reader
 * passes over it. Three tools reported both as missing, so a page that had followed the advice was told the same again.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { pageLab } from "./page-lab.mjs";

const PAGE = '<body><img id="told" src="/a.png" alt="A cat"><img id="decorative" src="/b.png" alt=""><img id="missing" src="/c.png"></body>';

for (const asOneLine of [false, true]) {
  const { window, tools } = pageLab(PAGE, ["extractImages", "getAccessibilityTree", "analyzePage"], { asOneLine });
  Object.defineProperty(window.HTMLElement.prototype, "innerText", { get() { return this.textContent; } }); // jsdom has none

  test(`an empty alt is told from a missing one (${asOneLine ? "AppleScript" : "extension"})`, async () => {
    assert.deepEqual(JSON.parse(await tools.extractImages({})).map((image) => image.alt), ["A cat", "", "(missing)"]);
    const tree = JSON.parse(await tools.getAccessibilityTree({}));
    assert.deepEqual(tree.children.map((node) => [node.id, node.alt]), [["told", "A cat"], ["decorative", ""], ["missing", "(missing)"]]);
    assert.deepEqual(JSON.parse(await tools.analyzePage({})).images, { total: 3, withoutAlt: 1, decorative: 1 });
  });
}
