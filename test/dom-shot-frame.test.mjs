#!/usr/bin/env node
/**
 * On a locked screen the page draws itself with html2canvas, and html2canvas leaves a frame white. A frame is how an agent
 * looks at a page as wide as a phone (skills/safari/SKILL.md), so a picture of a frame is a picture of the page in it, as
 * much of it as the frame shows.
 *
 * Run:  node --test test/dom-shot-frame.test.mjs
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { JSDOM } from "jsdom";
import { domShotLoaderScript, domShotScript } from "../safari.js";

// It has the shape of html2canvas-pro, and only keeps what it was asked to draw.
const LIBRARY = `!function(A,e){"object"==typeof exports&&"undefined"!=typeof module?module.exports=e():(A.html2canvas=e())}(this,function(){return function(el,o){window.asked={el:el,o:o};return new Promise(function(){})}});`;
const names = { key: "__mcpShot_k", secret: "s" };

async function drawn(selector, prepare = () => {}) {
  const { window } = new JSDOM('<body><p>The page</p><iframe src="about:blank"></iframe></body>', { url: "https://example.com/", runScripts: "outside-only" });
  const frame = window.document.querySelector("iframe");
  Object.defineProperties(frame.contentWindow, { innerWidth: { value: 375 }, innerHeight: { value: 812 }, scrollY: { value: 40 } });
  prepare(frame);
  assert.equal(window.eval(domShotLoaderScript(LIBRARY, names)), "loaded");
  assert.equal(window.eval(domShotScript({ selector, ...names }).replace(/\n/g, " ")), "started");
  await new Promise((done) => setTimeout(done, 20));
  const { el, o } = window.asked;
  window.close();
  return { el, frame, inside: frame.contentDocument?.documentElement, area: { x: o.x, y: o.y, width: o.width, height: o.height } };
}

test("a picture of a frame shows the page in it, where the frame shows it", async () => {
  const { el, inside, area } = await drawn("iframe");
  assert.ok(el === inside, "the page in the frame is drawn, and not the frame");
  assert.deepEqual(area, { x: 0, y: 40, width: 375, height: 812 });
});

test("a frame of another site, and an element that is no frame, are drawn as they are", async () => {
  const other = await drawn("iframe", (frame) => Object.defineProperty(frame, "contentDocument", { value: null }));
  assert.ok(other.el === other.frame);
  const { el, area } = await drawn("p");
  assert.equal(el.textContent, "The page");
  assert.deepEqual(area, { x: undefined, y: undefined, width: undefined, height: undefined });
});
