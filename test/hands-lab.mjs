/**
 * A page in jsdom in which things have a place, for the tools that do what a hand does: safari_drag, safari_upload_file and
 * safari_paste_image. Boxes are where their style says, rows of a list lie under each other, 40 pixels each, and every clock of
 * the page runs ten times as fast. What jsdom leaves out stands in here, the way it was measured in the real engine.
 */
import { JSDOM } from "jsdom";
import { MessageChannel } from "node:worker_threads";
import { wholeSafari } from "./whole-safari.mjs";

const FASTER = 10;
const start = Date.now();
/** A clock for the tools, which count seconds beside the page. */
class FastDate extends Date { static now() { return start + (Date.now() - start) * FASTER; } }

const EVENTS = ["pointerdown", "pointermove", "pointerup", "pointercancel", "mousedown", "mousemove", "mouseup", "click", "dragstart", "drag",
  "dragenter", "dragover", "dragleave", "drop", "dragend", "paste", "input", "change", "submit"];

/**
 * `script` is the page's own. `awaits: false`: scripts go out as AppleScript sends them, and nobody waits for a promise.
 * Any other key takes the place of something that safari.js imports, or of a global of it.
 */
export function stage(html, script = "", { awaits = true, replaced = "", ...world } = {}) {
  const { window } = new JSDOM(`<!doctype html><body>${html}</body>`, { url: "https://example.com/", runScripts: "outside-only", pretendToBeVisual: true });
  const { document } = window;
  const { Element, Event, MouseEvent, HTMLInputElement } = window;
  // jsdom takes the page's birth from two clocks of its process, which part when a busy Mac holds the process up as it starts.
  Object.defineProperty(window.performance, "timeOrigin", { value: Date.now(), configurable: true });
  /* A page behind others: timers in a chain come once a second from the tenth on, and a message begins a new chain. That second
     is a real one here, so that a busy Mac does not hide it. Its frames are timers too, for the extension draws it (content.js). */
  const later = window.setTimeout.bind(window);
  let chain = 0;
  window.setTimeout = (work, ms = 0) => {
    const mine = chain + 1;
    return later(() => { chain = mine; work(); }, mine < 10 ? ms / FASTER : Math.max(ms, 1000));
  };
  window.requestAnimationFrame = (draw) => window.setTimeout(() => draw(window.performance.now()), 50);
  window.Date.now = FastDate.now;
  window.MessageChannel = function () {
    const { port1, port2 } = new MessageChannel();
    return { port1: { close: () => port1.close(), set onmessage(work) { port1.onmessage = (event) => { chain = 0; work(event); }; } }, port2 };
  };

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
    return el.style.pointerEvents !== "none" && !el.closest("head") && (!el.hidden || el.style.display === "block") && x >= box.x && x < box.x + box.w && y >= box.y && y < box.y + box.h;
  }) ?? null;
  Element.prototype.scrollIntoView = () => {};
  Element.prototype.setPointerCapture = () => { throw new Error("no such pointer"); };
  Element.prototype.releasePointerCapture = () => { throw new Error("no such pointer"); };
  Element.prototype.hasPointerCapture = () => false;
  document.getAnimations = () => window.animations ?? [];

  /* As in Safari: what is set on the two effects of an object that a script made is not kept. */
  window.DataTransfer = class {
    #data = {};
    #files = [];
    items = { add: (file) => { this.#files.push(file); this.items[this.#files.length - 1] = { kind: "file", type: file.type, getAsFile: () => file, webkitGetAsEntry: () => ({ isFile: true }) }; } };
    get types() { return this.#files.length ? ["Files"] : Object.keys(this.#data); }
    get files() { return this.#files; }
    get dropEffect() { return "none"; }
    set dropEffect(_) {}
    get effectAllowed() { return "none"; }
    set effectAllowed(_) {}
    setData(type, text) { this.#data[type] = text; }
    getData(type) { return this.#data[type] ?? ""; }
  };
  window.DragEvent = class extends MouseEvent { constructor(type, init) { super(type, init); this.dataTransfer = init.dataTransfer; } };
  window.ClipboardEvent = class extends Event { constructor(type, init) { super(type, init); this.clipboardData = init.clipboardData; } };
  /* A script may put files into a field, and an empty value empties it. */
  const holds = new WeakMap();
  const { value } = Object.getOwnPropertyDescriptors(HTMLInputElement.prototype);
  Object.defineProperty(HTMLInputElement.prototype, "files", { configurable: true, get() { return this.type === "file" ? holds.get(this) ?? [] : null; }, set(files) { holds.set(this, files); } });
  Object.defineProperty(HTMLInputElement.prototype, "value", {
    configurable: true, get() { return this.type === "file" ? this.files[0]?.name ?? "" : value.get.call(this); }, set(text) { if (this.type === "file") holds.delete(this); else value.set.call(this, text); },
  });

  const heard = window.heard = [];
  for (const type of EVENTS) {
    window.addEventListener(type, (e) => heard.push({ type, on: e.target.id || e.target.localName, buttons: e.buttons, cargo: e.dataTransfer, pointer: e.pointerId, first: e.isPrimary }), true);
  }
  window.eval(script);

  const safari = wholeSafari({ replaced, give: "withPageRoute, drag, uploadFile, pasteImageFromFile", setTimeout: (work, ms) => setTimeout(work, ms / FASTER), Date: FastDate, ...world });
  const run = async (code) => {
    const said = window.eval(code.replace(/^\s*\/\/[^\n]*$/gm, "").replace(/[\n\t]/g, " "));
    return awaits || typeof said?.then !== "function" ? said : "";
  };
  const tool = (name) => (args) => safari.withPageRoute({ run }, () => safari[name](args));
  return {
    window, document, heard, run, $: (id) => document.getElementById(id),
    /** What the page heard, in its order, each kind once in a row. */
    types: () => heard.map(({ type }) => type).filter((type, i, all) => type !== all[i - 1]).join(" "),
    drag: tool("drag"), upload: tool("uploadFile"), paste: tool("pasteImageFromFile"),
  };
}
