#!/usr/bin/env node
/**
 * An order for a point of the window is carried out at that point: the fifth star of a row, a place on a map, a quarter of
 * a video's bar. It went to the middle of what stands there, and a click on a frame pressed nothing in it.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { inEveryWay } from "./hand-lab.mjs";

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
