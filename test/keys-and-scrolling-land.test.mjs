#!/usr/bin/env node
/**
 * safari_press_key said "Pressed" while a field in a web component or in a frame never heard the key, and safari_scroll
 * said "Scrolled down 500px" in an app that keeps all it shows in a box of its own, where nothing had moved. A key now
 * goes to what has the caret, the box is scrolled, and the answer says what came of it.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { WAYS, inEveryWay } from "./hand-lab.mjs";
import { likeAMac } from "./typing-lab.mjs";

const EXTENSION = WAYS.filter((way) => way !== "AppleScript");

/** The caret stands behind the text of this field. In a frame the page around it only knows that the frame has the focus. */
function caretIn(lab, way, selector) {
  likeAMac(lab.window);
  const field = lab.$(selector);
  field.focus();
  field.setSelectionRange(field.value.length, field.value.length);
  if (way === "a frame") lab.window.frameElement.focus();
  return field;
}

test("a key goes to the field that has the caret, in a web component and in a frame too", async () => {
  await inEveryWay(`<form id="form"><input id="q" value="lamp"></form>`, async (lab, way) => {
    const q = caretIn(lab, way, "#q"), sent = [], heard = [];
    lab.$("#form").addEventListener("submit", (event) => { event.preventDefault(); sent.push(q.value); });
    q.addEventListener("keydown", (event) => heard.push(event.key));
    assert.equal(await lab.run("press_key", { key: "s" }), "Pressed: s (typed)");
    assert.equal(q.value, "lamps");
    assert.equal(await lab.run("press_key", { key: "Backspace" }), "Pressed: Backspace (deleted)");
    assert.equal(await lab.run("press_key", { key: "Home" }), "Pressed: Home (moved the caret)");
    assert.equal(q.selectionEnd, 0);
    assert.equal(await lab.run("press_key", { key: "Enter" }), "Pressed: Enter (submitted the form)");
    assert.deepEqual([q.value, sent, heard], ["lamp", ["lamp"], ["s", "Backspace", "Home", "Enter"]]);
  }, EXTENSION);
});

test("Tab goes from field to field inside a web component", async () => {
  await inEveryWay(`<input id="one"><input id="two">`, async (lab, way) => {
    lab.window.Element.prototype.getClientRects = () => [{}];
    caretIn(lab, way, "#one");
    assert.equal(await lab.run("press_key", { key: "Tab" }), "Pressed: Tab (moved focus to input)");
    assert.equal(lab.$("#two").getRootNode().activeElement, lab.$("#two"));
  }, EXTENSION);
});

test("Enter in a form that the browser holds back says which field is missing, and a key that nothing took says so", async () => {
  await inEveryWay(`<form><input id="code" value="A1"><label for="mail">Your mail</label><input id="mail" required><button>Order</button></form>`, async (lab, way) => {
    caretIn(lab, way, "#code");
    assert.match(await lab.run("press_key", { key: "Enter" }), /^Pressed: Enter \(the form was not sent: "Your mail" - /);
  }, EXTENSION);
  await inEveryWay(`<p>no field</p>`, async (lab, way) => {
    if (way === "a frame") lab.window.frameElement.focus();
    assert.equal(await lab.run("press_key", { key: "x" }), "Pressed: x (no field has the caret, so nothing was typed)");
  }, ["the bridge", "a frame"]);
});

test("a key that nothing in a frame takes is heard by the page around it", async () => {
  await inEveryWay(`<p>a film</p>`, async (lab) => {
    const heard = [], frame = lab.window.frameElement;
    frame.ownerDocument.addEventListener("keydown", (event) => heard.push(event.key));
    frame.focus(); // as a light box gives it to the film
    assert.equal(await lab.run("press_key", { key: "Escape" }), "Pressed: Escape (a frame has the focus, and only the page around it heard the key)");
    assert.deepEqual(heard, ["Escape"]);
  }, ["a frame"]);
  await inEveryWay(`<iframe id="film"></iframe>`, async (lab) => {
    const heard = [];
    lab.window.document.addEventListener("keydown", (event) => heard.push(event.key));
    lab.$("#film").focus();
    assert.match(await lab.run("press_key", { key: "Escape" }), /^Pressed: escape \(a frame has the focus, and only the page around it heard the key\)$/i);
    assert.deepEqual(heard, ["Escape"]);
  }, ["the bridge", "AppleScript"]);
});

/** How high each element is, and how much it holds: { box: [700, 2000] }. */
function heights(view, known) {
  const of = (el) => known[el.id || el.localName] || [0, 0];
  const { prototype } = view.Element;
  Object.defineProperty(prototype, "clientHeight", { configurable: true, get() { return of(this)[0]; } });
  Object.defineProperty(prototype, "scrollHeight", { configurable: true, get() { return of(this)[1]; } });
  prototype.scrollTo = function ({ top }) { this.scrollTop = Math.max(0, Math.min(of(this)[1] - of(this)[0], top)); };
}
const PAGE = `<main id="box" data-box="0 0 1024 700" style="overflow-y: auto"><p data-box="0 0 1024 700">Messages</p></main>`;
const answers = (lab) => async (type, payload = {}) => (await lab.run(type, payload)).replace(/\. Position: .*$/, "");

test("an app that scrolls in a box is scrolled there, and the answer says what moved", async () => {
  await inEveryWay(PAGE, async (lab, way) => {
    heights(lab.window, { html: [768, 768], box: [700, 2000] });
    const says = answers(lab), box = lab.$("#box");
    assert.equal(await says("scroll", { direction: "down", amount: 500 }), "Scrolled down 500px inside main#box");
    assert.equal(box.scrollTop, 500);
    assert.equal(await says("scroll", { amount: 5000 }), "Scrolled down 800px inside main#box, main#box is at its end");
    assert.equal(await says("scroll"), "Nothing scrolled: main#box is at its end");
    assert.equal(await says("scroll_to", { x: 0, y: 100 }), "Scrolled to (0, 100) inside main#box");
    if (way !== "AppleScript") assert.equal(await says("press_key", { key: "PageDown" }), "Pressed: PageDown (scrolled down 613px inside main#box)");
  }, ["the bridge", "AppleScript"]);
});

test("a page that is held still leaves the wheel to its box, and one that stops at its sections is not at its end", async () => {
  await inEveryWay(PAGE, async (lab) => {
    heights(lab.window, { html: [768, 798], box: [700, 2000] });
    lab.window.document.body.style.overflowY = "hidden";
    assert.equal(await answers(lab)("scroll"), "Scrolled down 500px inside main#box");
    assert.equal(lab.window.document.documentElement.scrollTop, 0);
  }, ["the bridge", "AppleScript"]);
  await inEveryWay("<section>One</section>", async (lab) => {
    heights(lab.window, { html: [768, 3072] });
    lab.window.Element.prototype.scrollTo = function ({ top }) { this.scrollTop = Math.round(top / 768) * 768; };
    const says = answers(lab);
    assert.equal(await says("scroll"), "Scrolled down 768px");
    assert.match(await says("scroll", { amount: 100 }), /^Nothing scrolled: the page went back to where it was\./);
  }, ["the bridge", "AppleScript"]);
});

test("an ordinary page is scrolled itself, and at its end nothing else is", async () => {
  await inEveryWay(PAGE, async (lab) => {
    heights(lab.window, { html: [768, 3000], box: [200, 900] });
    const says = answers(lab), page = lab.window.document.documentElement;
    assert.equal(await says("scroll"), "Scrolled down 500px");
    assert.equal(await says("scroll_to", { y: 9999 }), "Scrolled to (0, 2232), the page is at its end");
    assert.equal(await says("scroll"), "Nothing scrolled: the page is at its end");
    assert.equal(await says("scroll", { direction: "up", amount: 232 }), "Scrolled up 232px");
    assert.deepEqual([page.scrollTop, lab.$("#box").scrollTop], [2000, 0]);
  }, ["the bridge", "AppleScript"]);
});
