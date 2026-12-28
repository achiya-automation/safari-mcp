#!/usr/bin/env node
/**
 * An order for a point of the window is carried out at that point: the fifth star of a row, a place on a map, a quarter of
 * a video's bar. It went to the middle of what stands there, and a click on a frame pressed nothing in it.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { handLab, inEveryWay } from "./hand-lab.mjs";

const POINTED = { click: "click", double_click: "dblclick", right_click: "contextmenu", hover: "mousemove" };

test("a click, a double click, a right click and a hover by x and y act at that point", async () => {
  await inEveryWay(`<canvas id="map" data-box="0 0 400 200"></canvas>`, async (lab) => {
    const heard = [];
    for (const type of Object.values(POINTED)) lab.$("#map").addEventListener(type, (event) => heard.push([type, event.clientX, event.clientY]));
    for (const [command, type] of Object.entries(POINTED)) {
      heard.length = 0;
      await lab.run(command, { x: 30, y: 40 });
      assert.deepEqual(heard.filter(([name]) => name === type), [[type, 30, 40]], command);
    }
    await lab.run("double_click", { selector: "#map" });
    assert.deepEqual(heard.at(-1), ["dblclick", 200, 100], "with a selector it is the middle");
    assert.match(await lab.run("hover", { x: 5000, y: 5 }), /^No element at \(5000, 5\)/);
  }, ["the bridge", "the bridge is gone", "AppleScript"]);
});

test("a point on a frame is a point of the page in it", async () => {
  await inEveryWay(`<button id="pay" data-box="10 10 100 40">Pay</button>`, async (lab) => {
    lab.window.frameElement.setAttribute("data-box", "50 60 300 200");
    const heard = [];
    lab.$("#pay").addEventListener("click", (event) => heard.push([event.clientX, event.clientY]));
    assert.match(await lab.run("click", { x: 70, y: 80 }), /^Clicked \(iframe\): BUTTON "Pay"/);
    assert.deepEqual(heard, [[20, 20]]);
  }, ["a frame"]);
});

test("the agent's pointer goes to that point too, and does not scroll something else under it", () => {
  const read = (name) => readFileSync(new URL(`../extension/${name}`, import.meta.url), "utf8");
  const content = read("command-content.js"), from = content.indexOf("// The agent's pointer asks these");
  const asked = content.slice(from, content.indexOf("globalThis.__mcpHandleContentClick", from));
  const lab = handLab("the bridge", `<canvas id="map" data-box="0 0 400 3000"></canvas>`);
  let scrolled = 0;
  lab.window.Element.prototype.scrollIntoView = () => { scrolled++; };
  lab.window.DOMRect ||= class { constructor(left, top) { Object.assign(this, { left, top, width: 0, height: 0 }); } };
  const { clickTarget, bringIntoReach } = lab.window.eval(`(() => { ${read("hand.js")}\n${asked}\nreturn { clickTarget, bringIntoReach }; })()`);
  const at = bringIntoReach(clickTarget({ x: 30, y: 40 }));
  assert.deepEqual([at.left, at.top, at.width, scrolled], [30, 40, 0, 0]);
  bringIntoReach(clickTarget({ selector: "#map" }));
  assert.equal(scrolled, 1, "what is named is brought into the window");
  lab.close();
});

test("a double click is two presses, and the pointer enters what is around the element too", async () => {
  await inEveryWay(`<ul id="menu"><li id="item"><a id="link">Files</a></li></ul>`, async (lab) => {
    lab.hears("#link", "mousedown", "click", "dblclick");
    lab.hears("#menu, #item, #link", "mouseenter");
    await lab.run("double_click", { selector: "#link" });
    await lab.run("hover", { selector: "#link" });
    assert.deepEqual(lab.seen, ["mousedown #link", "click #link", "mousedown #link", "click #link", "dblclick #link",
      "mouseenter #menu", "mouseenter #item", "mouseenter #link"]);
  });
});

test("a double click leaves the field before, as a press does, and one that the page cancels does not", async () => {
  await inEveryWay(`<input id="mail"><div id="cell" tabindex="-1">Total</div><button id="bold">B</button>`, async (lab) => {
    lab.$("#bold").addEventListener("mousedown", (event) => event.preventDefault());
    const { activeElement } = Object.getOwnPropertyDescriptors(lab.window.Document.prototype);
    const held = () => (lab.$("#mail").getRootNode().activeElement || activeElement.get.call(lab.window.document)).id;
    for (const [pressed, wanted] of [["#bold", "mail"], ["#cell", "cell"]]) {
      await lab.run("fill", { selector: "#mail", value: "x" });
      await lab.run("double_click", { selector: pressed });
      assert.equal(held(), wanted, pressed);
    }
  });
});
