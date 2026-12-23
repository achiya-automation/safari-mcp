#!/usr/bin/env node
/**
 * safari_drag drags as a hand does, and says what stands where afterwards.
 *
 * Before: it sent one mousedown, one or two mousemoves, a drop and a dragend, all at once and
 * without a pointer event. Boards, lists, sliders and crop frames that listen to pointer events or
 * read `buttons` did not move, by x and y nothing was ever dragged in the browser's own way, a card
 * was dropped on places that never said they take one, and the answer was always "Dragged".
 *
 * The page here is jsdom with a small layout: boxes are where their style says, and rows of a list
 * lie under each other, 40 pixels each. What the real engine does was measured with the same pages.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { MessageChannel } from "node:worker_threads";
import { toldDrag } from "../drag.js";
import { wholeSafari } from "./whole-safari.mjs";

const FASTER = 10; // every clock of the page and of the drag

function stage(html, script = "", { awaits = true } = {}) {
  const { window } = new JSDOM(`<!doctype html><body>${html}</body>`, { url: "https://example.com/", runScripts: "outside-only", pretendToBeVisual: true });
  const { document } = window;
  const { Element, MouseEvent } = window;
  const later = window.setTimeout.bind(window);
  window.setTimeout = (work, ms = 0) => later(work, ms / FASTER);
  window.MessageChannel = MessageChannel;
  const boxOf = (el) => {
    if (!el || /^(HTML|BODY)$/.test(el.tagName)) return { x: 0, y: 0, w: 1024, h: 768 };
    const outer = boxOf(el.parentElement);
    if (el.localName === "li") return { x: outer.x, y: outer.y + 40 * [...el.parentElement.children].indexOf(el), w: 200, h: 40 };
    const [left, top, w, h] = ["left", "top", "width", "height"].map((key) => (el.style[key] ? parseFloat(el.style[key]) : null));
    return { x: outer.x + (left ?? 0), y: outer.y + (top ?? 0), w: w ?? outer.w, h: h ?? outer.h };
  };
  Element.prototype.getBoundingClientRect = function () { const { x, y, w, h } = boxOf(this); return { left: x, top: y, width: w, height: h, right: x + w, bottom: y + h, x, y }; };
  document.elementFromPoint = (x, y) => [...document.querySelectorAll("*")].reverse().find((el) => {
    const box = boxOf(el);
    return el.style.pointerEvents !== "none" && !el.closest("head") && x >= box.x && x < box.x + box.w && y >= box.y && y < box.y + box.h;
  }) ?? null;
  Element.prototype.scrollIntoView = () => {};
  Element.prototype.setPointerCapture = () => { throw new Error("no such pointer"); };
  Element.prototype.releasePointerCapture = () => { throw new Error("no such pointer"); };
  Element.prototype.hasPointerCapture = () => false;
  document.getAnimations = () => window.animations ?? [];
  /* As in Safari: what is set on the two effects of an object that a script made is not kept. */
  window.DataTransfer = class { #data = {}; get dropEffect() { return "none"; } set dropEffect(_) {} get effectAllowed() { return "none"; } set effectAllowed(_) {} setData(type, text) { this.#data[type] = text; } getData(type) { return this.#data[type] ?? ""; } };
  window.DragEvent = class extends MouseEvent { constructor(type, init) { super(type, init); this.dataTransfer = init.dataTransfer; } };
  const heard = window.heard = [];
  for (const type of ["pointerdown", "pointermove", "pointerup", "pointercancel", "mousedown", "mousemove", "mouseup", "click", "dragstart", "drag", "dragenter", "dragover", "dragleave", "drop", "dragend", "input", "change"]) {
    window.addEventListener(type, (e) => heard.push({ type, on: e.target.id || e.target.localName, buttons: e.buttons, cargo: e.dataTransfer, pointer: e.pointerId, first: e.isPrimary }), true);
  }
  window.eval(script);
  const safari = wholeSafari({ replaced: "", give: "withPageRoute, drag", setTimeout });
  const run = async (code) => {
    const said = window.eval(code.replace(/^\s*\/\/[^\n]*$/gm, "").replace(/[\n\t]/g, " "));
    return awaits || typeof said?.then !== "function" ? said : "";
  };
  return {
    window, document, heard, types: () => heard.map(({ type }) => type).filter((type, i, all) => type !== all[i - 1]).join(" "),
    drag: (args) => safari.withPageRoute({ run }, () => safari.drag(args)),
  };
}

const BOX = "position:absolute;width:100px;height:40px";
const BOARD = `<div id="card" style="${BOX};left:20px;top:20px">Card</div><div id="done" style="${BOX};left:300px;top:200px">Done</div>`;
const NATIVE = BOARD.replace('id="card"', 'id="card" draggable="true"');
// jsdom knows no -webkit-user-drag, and no `draggable` property.
const DRAGGABLE = "Object.defineProperty(HTMLElement.prototype,'draggable',{get(){return this.getAttribute('draggable')==='true'},set(on){this.setAttribute('draggable',String(on))}});";
const $ = (page, id) => page.document.getElementById(id);

test("a board that listens to pointer events moves its card, and the answer says where it is", async () => {
  const page = stage(BOARD, `let held=false;card.addEventListener("pointerdown",(e)=>{held=e.isPrimary&&e.button===0});
    document.addEventListener("pointermove",(e)=>{if(held&&e.buttons===1){card.style.left=e.clientX-50+"px";card.style.top=e.clientY-20+"px"}});document.addEventListener("pointerup",()=>{held=false})`);
  assert.equal(await page.drag({ sourceSelector: "#card", targetSelector: "#done" }), 'Dragged DIV#card "Card" to #done: it moved by (280, 180) and is at (300, 200) now.');
  assert.equal($(page, "card").style.left, "300px");
  const moves = page.heard.filter(({ type, buttons }) => type === "pointermove" && buttons === 1);
  assert.ok(moves.length >= 6, `a hand passes places on its way: ${moves.length}`);
  assert.ok(page.heard.every(({ type, pointer, first }) => !type.startsWith("pointer") || (pointer === 1 && first)), "one pointer, the mouse");
  assert.deepEqual(page.heard.slice(-3).map(({ type, buttons }) => [type, buttons]), [["pointerup", 0], ["mouseup", 0], ["click", 0]], "a list that swallows the click after a drag would swallow the next real one");
});

test("a slider that reads the pressed button of a mouse event follows, also by x and y", async () => {
  const slider = `<div id="track" style="position:absolute;left:20px;top:60px;width:400px;height:20px"><b id="thumb" role="slider" aria-valuenow="10" style="position:absolute;left:30px;top:0;width:20px;height:20px"></b></div>`;
  const script = `const move=(e)=>{if(e.buttons!==1)return;const v=Math.round((e.clientX-20)/4);thumb.setAttribute("aria-valuenow",v);thumb.style.left=v*4-10+"px"};
    thumb.addEventListener("mousedown",(e)=>{e.preventDefault();document.addEventListener("mousemove",move);document.addEventListener("mouseup",()=>document.removeEventListener("mousemove",move),{once:true})})`;
  for (const from of [{ sourceSelector: "#thumb" }, { sourceX: 60, sourceY: 70 }]) {
    const said = await stage(slider, script).drag({ ...from, targetX: 300, targetY: 70 });
    assert.match(said, /^Dragged B#thumb to \(300, 70\): its value was 10 and is 70 now, and it moved by \(240, 0\)/);
  }
});

test("an element that takes the pointer hears it everywhere", async () => {
  const page = stage(BOARD, `window.got=0;card.addEventListener("pointerdown",(e)=>{e.target.setPointerCapture(e.pointerId);e.preventDefault()});
    card.addEventListener("pointermove",(e)=>{if(card.hasPointerCapture(e.pointerId)){got++;card.style.left=e.clientX-50+"px"}})`);
  const before = page.window.Element.prototype.setPointerCapture;
  assert.match(await page.drag({ sourceSelector: "#card", targetSelector: "#done" }), /it moved by \(280, 0\)/);
  assert.ok(page.window.got >= 6);
  assert.ok(!page.types().includes("mousedown"), "a page that refuses the pointerdown gets no mouse events, as from the browser");
  assert.equal(page.window.Element.prototype.setPointerCapture, before, "the page has its own functions back");
});

test("the browser's own drag carries one load from the start to the end", async () => {
  const board = `${DRAGGABLE}card.addEventListener("dragstart",(e)=>{e.dataTransfer.setData("text/plain","7");e.dataTransfer.effectAllowed="move"});
    done.addEventListener("dragover",(e)=>{e.preventDefault();e.dataTransfer.dropEffect="move"});done.addEventListener("drop",(e)=>{window.dropped=e.dataTransfer.getData("text/plain");done.append(card)});
    card.addEventListener("dragend",(e)=>{window.ended=e.dataTransfer.dropEffect})`;
  for (const args of [{ sourceSelector: "#card", targetSelector: "#done" }, { sourceX: 70, sourceY: 40, targetX: 350, targetY: 220 }, { sourceSelector: "#card", targetX: 350, targetY: 220 }]) {
    const page = stage(NATIVE, board);
    assert.match(await page.drag(args), /^Dragged DIV#card "Card" to .*: it was 1 of 2 in BODY and is 1 of 1 in DIV#done.* now\.$/);
    assert.equal(page.window.dropped, "7");
    assert.equal(page.window.ended, "move", "the effect the page chose is the one it is told at the end");
    assert.match(page.types(), /pointerdown mousedown .*dragstart pointercancel drag dragenter dragover .*drop dragend$/);
    assert.equal(new Set(page.heard.filter(({ cargo }) => cargo).map(({ cargo }) => cargo)).size, 1);
    assert.ok(!page.heard.slice(page.heard.findIndex(({ type }) => type === "dragstart")).some(({ type }) => /^(pointermove|mousemove|mouseup|pointerup|click)$/.test(type)), "the pointer is silent meanwhile");
  }
});

test("nothing is dropped where the page takes nothing, and that is an error", async () => {
  const refusing = {
    "never says it takes it": "",
    "says no with its effect": `for(const type of ["dragenter","dragover"])window.addEventListener(type,(e)=>{e.preventDefault();e.dataTransfer.dropEffect="none"});`,
  };
  for (const [how, script] of Object.entries(refusing)) {
    const page = stage(NATIVE, `${DRAGGABLE}${script}`);
    await assert.rejects(page.drag({ sourceSelector: "#card", targetSelector: "#done" }),
      { message: 'safari_drag: DIV#card "Card" was not dropped and is where it was. The page takes nothing on #done. Name what takes it, such as a list, a column or a drop zone.' }, how);
    assert.match(page.types(), /dragleave dragend$/, how);
    assert.ok(!page.types().includes("drop"), how);
  }
});

const ROWS = `<ul id="list" style="position:absolute;left:0;top:0;width:200px;height:200px">${["Alpha", "Beta", "Gamma", "Delta"].map((name) => `<li id="${name}">${name}</li>`).join("")}</ul>`;
const order = (page) => [...$(page, "list").children].map((row) => row.id).join(" ");

test("a list that makes its row draggable at the press and swaps on the way is told by places", async () => {
  // SortableJS in Safari: active two timers after dragstart, and the direction comes from where the two stand now.
  const page = stage(ROWS, `${DRAGGABLE}let row,active;list.addEventListener("mousedown",(e)=>{row=e.target.closest("li");row.draggable=true});
    list.addEventListener("dragstart",()=>setTimeout(()=>setTimeout(()=>{active=true})));
    list.addEventListener("dragover",(e)=>{if(!active)return;e.preventDefault();const over=e.target.closest("li");if(!over||over===row)return;const all=[...list.children];all.indexOf(row)<all.indexOf(over)?over.after(row):over.before(row)})`);
  assert.equal(await page.drag({ sourceSelector: "#Alpha", targetSelector: "#Gamma" }), 'Dragged LI#Alpha "Alpha" to #Gamma: it was 1 of 4 in UL#list and is 3 of 4 there now.');
  assert.equal(order(page), "Beta Gamma Alpha Delta");
});

test("a list that waits for a moment of rest, a list that is drawn anew, and one that ends with a transition", async () => {
  const swap = "const all=[...list.children];all.indexOf(row)<all.indexOf(over)?over.after(row):over.before(row)";
  const waits = stage(ROWS, `let row,ready,at;list.addEventListener("pointerdown",(e)=>{row=e.target;at=[e.clientX,e.clientY];ready=false;row.timer=setTimeout(()=>{ready=true},250)});
    document.addEventListener("pointermove",(e)=>{if(row&&!ready&&Math.hypot(e.clientX-at[0],e.clientY-at[1])>5){clearTimeout(row.timer);row=null}});
    document.addEventListener("pointerup",(e)=>{const over=document.elementFromPoint(e.clientX,e.clientY).closest("li");if(!row||!ready||!over)return;${swap};row=null})`);
  assert.match(await waits.drag({ sourceSelector: "#Delta", targetSelector: "#Beta" }), /it was 4 of 4 in UL#list and is 2 of 4 there now/);
  assert.equal(order(waits), "Alpha Delta Beta Gamma");

  const anew = stage(ROWS, `let from;list.addEventListener("pointerdown",(e)=>{from=e.target.id});document.addEventListener("pointerup",(e)=>{const to=document.elementFromPoint(e.clientX,e.clientY).id;
    const names=[...list.children].map((li)=>li.id).filter((name)=>name!==from);names.splice([...list.children].findIndex((li)=>li.id===to),0,from);list.innerHTML=names.map((name)=>'<li id="'+name+'">'+name+'</li>').join("")})`);
  assert.match(await anew.drag({ sourceSelector: "#Alpha", targetSelector: "#Delta" }), /it was 1 of 4 in UL#list and is 4 of 4 there now/);

  // In a page behind others a transition stands still, and the page is never told that it ended.
  const ends = stage(ROWS, `window.animations=[];let row;window.TransitionEvent=class extends Event{constructor(type,init){super(type,init);this.propertyName=init.propertyName}};
    list.addEventListener("pointerdown",(e)=>{row=e.target});document.addEventListener("pointerup",()=>{const one={playState:"running",playbackRate:1,currentTime:0,transitionProperty:"transform",effect:{target:row,getComputedTiming:()=>({endTime:330})},finish(){this.playState="finished";animations.length=0}};animations.push(one);
    row.addEventListener("transitionend",(e)=>{if(e.propertyName==="transform")list.append(row)},{once:true})})`);
  assert.match(await ends.drag({ sourceSelector: "#Alpha", targetSelector: "#Delta" }), /is 4 of 4 there now/);
});

test("a slider of the browser's own gets its value, one change, and no press that it would hold on to", async () => {
  const page = stage(`<input id="loud" type="range" min="0" max="100" value="10" style="position:absolute;left:0;top:0;width:216px;height:20px">`, `loud.addEventListener("mousedown",(e)=>{window.held=!e.defaultPrevented});`);
  assert.equal(await page.drag({ sourceSelector: "#loud", targetX: 148, targetY: 10 }), "Dragged INPUT#loud to (148, 10): its value was 10 and is 70 now (safari_fill sets an exact one).");
  assert.equal(page.heard.filter(({ type }) => type === "change").length, 1);
  assert.equal($(page, "loud").value, "70");
  const off = stage(`<input id="loud" type="range" disabled style="position:absolute;left:0;top:0;width:216px;height:20px">`);
  await assert.rejects(off.drag({ sourceSelector: "#loud", targetX: 148, targetY: 10 }), /nothing was dragged, because the slider is disabled/);
  assert.equal(off.heard.length, 0);
});

test("a page that does not answer, or takes it back, is not called dragged", async () => {
  const deaf = stage(BOARD);
  await assert.rejects(deaf.drag({ sourceSelector: "#card", targetSelector: "#done" }), /DIV#card "Card" is where it was\. The page did not answer the drag\. If it is moved by a handle of its own, name the handle\./);
  const back = stage(BOARD, `let held;card.addEventListener("pointerdown",()=>{held=true});document.addEventListener("pointermove",(e)=>{if(held)card.style.left=e.clientX+"px"});document.addEventListener("pointerup",()=>{card.style.left="20px";held=false})`);
  await assert.rejects(back.drag({ sourceSelector: "#card", targetSelector: "#done" }), /is where it was\. What the page did while it was dragged, it took back\./);
  const veiled = stage(`${BOARD}<div id="veil" aria-label="Cookies" style="position:absolute;left:0;top:0;width:1000px;height:700px"></div>`);
  await assert.rejects(veiled.drag({ sourceSelector: "#card", targetSelector: "#done" }), /DIV#veil "Cookies" lies over it\./);
  await assert.rejects(deaf.drag({ sourceX: 700, sourceY: 700, targetX: 10, targetY: 10 }), /nothing was dragged\. At \(700, 700\) is only the page itself\./);
});

test("what is not there, and what was not said", async () => {
  const page = stage(BOARD);
  assert.equal(await page.drag({ sourceSelector: "#nobody", targetSelector: "#done" }), "Source not found: #nobody");
  assert.equal(await page.drag({ sourceSelector: "#card", targetSelector: "#nowhere" }), "Target not found: #nowhere");
  await assert.rejects(page.drag({ sourceSelector: "#card", targetX: 5 }), /nothing was dragged\. Say both ends, each by its selector or by x and y/);
  assert.equal(page.heard.length, 0);
});

test("without the extension the page is asked for its answer, because AppleScript cannot wait for it", async () => {
  const page = stage(BOARD, `card.addEventListener("pointerdown",()=>{document.addEventListener("pointerup",()=>done.append(card),{once:true})})`, { awaits: false });
  assert.match(await page.drag({ sourceSelector: "#card", targetSelector: "#done" }), /it was 1 of 2 in BODY and is 1 of 1 in DIV#done/);
});

test("every ending has words that say what to do next", () => {
  const facts = { from: 'LI "Alpha"', own: true, taken: true };
  assert.equal(toldDrag(facts, {}, { selector: "#done" }), '#done took the drop of LI "Alpha", which is where it was so far. Look again in a moment.');
  assert.match(toldDrag({ ...facts, changed: true }, {}, { selector: "#done" }), /Something else on the page has changed: safari_snapshot with diff shows what\./);
  assert.match(toldDrag({ ...facts, taken: false, moved: { gone: true } }, {}, { x: 1, y: 2 }), /^Dragged LI "Alpha" to \(1, 2\): it is not on the page any more\. The page took no drop there/);
  assert.match(toldDrag({ from: "CANVAS", drawing: true }, {}, { x: 1, y: 2 }), /look at it with safari_screenshot/);
  assert.throws(() => toldDrag({ apart: true }, {}, {}), /different frames of the page/);
});
