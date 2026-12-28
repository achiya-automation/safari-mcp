import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { doctorReport } from "../src/doctor.js";
import { escJsSingleQuote } from "../src/injected-escape.js";

// A locked Mac shows the lock screen to every capture API, so each tool that captures the
// window needs a path where the page draws itself (safari.js domScreenshot). These tests pin what
// the page draws and the icon fix; which page draws itself, and when, is in screenshot-tab-guard.

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const src = readFileSync(join(root, "safari.js"), "utf8");

function fnBody(name) {
  const start = src.indexOf(`export async function ${name}(`);
  assert.ok(start >= 0, `${name} not found in safari.js`);
  const next = src.indexOf("\nexport ", start + 1);
  return src.slice(start, next < 0 ? undefined : next);
}

test("domScreenshot runs the page script for its selector and reports a missing element", () => {
  const body = fnBody("domScreenshot");
  assert.match(body, /selector = null/);
  assert.match(body, /await run\(domShotScript\(\{ fullPage, selector, most \}\)\)/);
  assert.match(body, /return `Element not found: \$\{selector\}`/);
  assert.match(body, /const waits = \[250, 500\];[\s\S]*setTimeout\(r, waits\.shift\(\) \?\? 1000\)/, "the first looks come sooner than once a second");
});

// What runJS hands to Safari once AppleScript has read its string back: comment-only lines
// dropped and everything else on one line. The page scripts are tested in that form.
const asSent = (js) => js.replace(/^\s*\/\/[^\n]*$/gm, "").replace(/\n/g, " ").replace(/\r/g, "").replace(/\t/g, " ");

// _DOM_SHOT_ONCLONE is the source text of _domShotOnclone, the way Function#toString gives it.
function oncloneSource() {
  const start = src.indexOf("function _domShotOnclone(doc, ref, area) {");
  assert.ok(start >= 0, "_domShotOnclone not found in safari.js");
  return src.slice(start, src.indexOf("\n}\n", start) + 2);
}

// domShotScript is pure: build it from its source, with the finder of the element above it, and run
// the script it returns against a stand-in page, the way Safari would run it.
function loadDomShotScript() {
  const start = src.indexOf("const _FIND_JS = ");
  assert.ok(start >= 0, "_FIND_JS not found in safari.js");
  const end = src.indexOf("\n}\n", src.indexOf("export function domShotScript(", start)) + 3;
  const fn = src.slice(start, end).replace("export function", "function");
  const build = new Function("_DOM_SHOT_ONCLONE", "escJsSingleQuote", "_SHOT_KEY", "_SHOT_SECRET", `${fn}; return domShotScript;`)(oncloneSource(), escJsSingleQuote, "K", "S");
  return (options) => build({ ...options, key: "K", secret: "S" });
}

function fakePage(elements) {
  class HTMLElement {}
  const calls = [];
  let map; // the page's elements, made once
  let fontsDone = false;
  const page = {
    calls,
    shot: null,
    window: {
      K: {
        draw: (el, o) => { calls.push({ el, o, fontsDone }); return Promise.resolve({ toDataURL: () => "data:image/jpeg;base64,QUJD" }); },
        put: (secret, value) => { if (secret === "S") page.shot = value; },
      },
    },
    document: {
      documentElement: Object.assign(new HTMLElement(), { name: "html", scrollHeight: 5000 }),
      fonts: { ready: Promise.resolve().then(() => { fontsDone = true; }) },
      querySelector: (sel) => (map ??= elements(HTMLElement))[sel] ?? null,
      querySelectorAll: (sel) => (sel === "iframe.html2canvas-container" ? page.frames : []),
    },
    frames: [],
    HTMLElement,
    run(script, extra = {}) {
      return new Function("window", "document", "HTMLElement", "innerWidth", "innerHeight", "scrollX", "scrollY", ...Object.keys(extra), `return ${asSent(script)};`)(
        page.window, page.document, HTMLElement, 1200, 800, 0, 300, ...Object.values(extra));
    },
  };
  return page;
}

test("the page script draws an HTML element as it is, after the web fonts, with the icon fix", async () => {
  const domShotScript = loadDomShotScript();
  let button;
  const page = fakePage((HTMLElement) => ({ "#go": (button = Object.assign(new HTMLElement(), { name: "button" })) }));
  assert.equal(page.run(domShotScript({ selector: "#go" })), "started");
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(page.calls.length, 1);
  assert.equal(page.calls[0].el, button);
  assert.equal(page.calls[0].fontsDone, true, "drawing starts only once the web fonts are ready");
  assert.equal(typeof page.calls[0].o.onclone, "function", "the icon fix goes with every drawing");
  assert.equal(page.calls[0].o.x, undefined, "an HTML element is drawn whole");
  assert.deepEqual(page.shot, { state: "done", data: "QUJD" });
});

test("the page script draws an SVG icon as its HTML parent cropped to the icon's box", async () => {
  const domShotScript = loadDomShotScript();
  let wrapper;
  const page = fakePage((HTMLElement) => {
    wrapper = Object.assign(new HTMLElement(), { name: "span", getBoundingClientRect: () => ({ left: 100, top: 40, width: 200, height: 60 }) });
    const svgRoot = { name: "svg", parentElement: wrapper, getBoundingClientRect: () => ({ left: 130, top: 46, width: 47.5, height: 48 }) };
    const path = { name: "path", parentElement: svgRoot, getBoundingClientRect: () => ({ left: 134, top: 50, width: 40, height: 40 }) };
    const orphan = { name: "svg", parentElement: null, getBoundingClientRect: () => ({ left: 0, top: 0, width: 1, height: 1 }) };
    return { "#icon": svgRoot, "#icon path": path, "#orphan": orphan };
  });
  assert.equal(page.run(domShotScript({ selector: "#icon" })), "started");
  assert.equal(page.run(domShotScript({ selector: "#icon path" })), "started");
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(page.calls[0].el, wrapper, "html2canvas gets the nearest HTML ancestor");
  assert.deepEqual([page.calls[0].o.x, page.calls[0].o.y, page.calls[0].o.width, page.calls[0].o.height], [30, 6, 48, 48]);
  assert.equal(page.calls[1].el, wrapper, "the walk goes up through SVG parents");
  assert.deepEqual([page.calls[1].o.x, page.calls[1].o.y, page.calls[1].o.width, page.calls[1].o.height], [34, 10, 40, 40]);
  assert.equal(page.run(domShotScript({ selector: "#orphan" })), "missing", "no HTML ancestor: reported as not found");
  assert.equal(page.run(domShotScript({ selector: "#nothing" })), "missing");
});

test("the page script draws the viewport, or the page up to 8000px, and keeps a quote in the selector", async () => {
  const domShotScript = loadDomShotScript();
  const page = fakePage(() => ({ "a[title='x']": null }));
  assert.equal(page.run(domShotScript({})), "started");
  assert.equal(page.run(domShotScript({ fullPage: true })), "started");
  await new Promise((r) => setTimeout(r, 10));
  const [view, full] = page.calls.map((c) => c.o);
  assert.deepEqual([view.x, view.y, view.width, view.height, view.windowHeight], [0, 300, 1200, 800, 800]);
  assert.deepEqual([full.x, full.y, full.height], [0, 0, 5000]);
  assert.equal(page.run(domShotScript({ selector: "a[title='x']" })), "missing", "a quote in the selector does not break the script");
});

test("a page longer than the picture says so, and the end of a page that fits does not", async () => {
  const domShotScript = loadDomShotScript();
  for (const [options, height, shot] of [
    [{ fullPage: true, most: 4000 }, 4000, { state: "done", data: "QUJD", of: 5000 }],
    [{ fullPage: true, most: 5000 }, 5000, { state: "done", data: "QUJD" }],
    [{}, 800, { state: "done", data: "QUJD" }],
  ]) {
    const page = fakePage(() => ({}));
    page.run(domShotScript(options));
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(page.calls[0].o.height, height);
    assert.deepEqual(page.shot, shot);
  }
});

// The extension hands a picture over in one message, and the server takes 10 MB.
test("a picture too large to hand over is made coarser, and is an error when that is not enough", async () => {
  const domShotScript = loadDomShotScript();
  const draw = async (sizeAt) => {
    const asked = [];
    const page = fakePage(() => ({}));
    page.window.K.draw = async () => ({ toDataURL: (type, quality) => { asked.push(quality.toFixed(1)); return `data:image/jpeg;base64,${"A".repeat(sizeAt(quality))}`; } });
    page.run(domShotScript({ fullPage: true }));
    await new Promise((r) => setTimeout(r, 10));
    return { asked, state: page.shot.state, size: page.shot.data?.length, error: page.shot.error };
  };
  assert.deepEqual(await draw(() => 7e6), { asked: ["0.8"], state: "done", size: 7e6, error: undefined });
  assert.deepEqual(await draw((q) => (q > 0.7 ? 12e6 : 6e6)), { asked: ["0.8", "0.6"], state: "done", size: 6e6, error: undefined });
  assert.deepEqual(await draw(() => 12e6), { asked: ["0.8", "0.6", "0.4"], state: "error", size: undefined, error: "the picture is too large to hand over" });
  assert.deepEqual(await draw(() => 0), { asked: ["0.8"], state: "empty", size: undefined, error: undefined }, "an element without a size");
});

// GitHub's README images are addresses on github.com that redirect to raw.githubusercontent.com:
// loaded as the page's own (no CORS) they made the canvas unreadable, the read-back threw inside the
// result handler, and the state stayed "running" until our deadline.
test("every image is fetched with CORS, the page's own too, in every kind of drawing", async () => {
  const domShotScript = loadDomShotScript();
  const page = fakePage((HTMLElement) => ({ "#go": Object.assign(new HTMLElement(), { name: "button" }) }));
  page.run(domShotScript({}));
  page.run(domShotScript({ fullPage: true }));
  page.run(domShotScript({ selector: "#go" }));
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(page.calls.length, 3);
  for (const { o } of page.calls) {
    assert.equal(o.useCORS, true);
    assert.equal(o.customIsSameOrigin("https://github.com/a/b/raw/main/x.png", () => true), false, "a same-site address is fetched as another site's");
  }
});

test("a drawing the page may not read back ends as an error, not as a drawing that never ends", async () => {
  const domShotScript = loadDomShotScript();
  const page = fakePage(() => ({}));
  const insecure = Object.assign(new Error("The operation is insecure."), { name: "SecurityError" });
  page.window.K.draw = () => Promise.resolve({ toDataURL: () => { throw insecure; } });
  let cleared = null;
  assert.equal(page.run(domShotScript({}), { setInterval: () => 9, clearInterval: (id) => { cleared = id; } }), "started");
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(page.shot?.state, "error");
  assert.match(page.shot.error, /read back part of what it drew \(The operation is insecure\.\)/);
  assert.equal(cleared, 9, "the image watch stops with it");
});

// html2canvas waits, in WebKit, for every image of its copy of the page, with no time limit. The
// page script lets go of an image of our copy still loading 3 s after the copy appeared.
function stuckDraw(page, { never = false } = {}) {
  let now = 1000, tick = null, cleared = null, release;
  const waited = new Promise((r) => { release = r; }); // html2canvas's wait: a native resolve function
  const theirs = { contentDocument: { images: [{ complete: false, onerror: release, onload: release }] } };
  const pageOwn = () => { throw new Error("the page's own handler must never run"); };
  const images = { stuck: { complete: false, onerror: release, onload: release }, loaded: { complete: true, onerror: release }, pages: { complete: false, onerror: pageOwn } };
  const ours = { contentDocument: { images: Object.values(images) } };
  page.frames = [theirs]; // the page's own html2canvas copy, there before ours
  page.window.K.draw = () => { page.frames = [theirs, ours]; return never ? new Promise(() => {}) : waited.then(() => ({ toDataURL: () => "data:image/jpeg;base64,QUJD" })); };
  const extra = {
    Date: { now: () => now },
    setInterval: (fn, ms) => { assert.equal(ms, 500); tick = fn; return 7; },
    clearInterval: (id) => { cleared = id; },
  };
  return { extra, images, theirs, release, tick: () => tick(), at: (t) => { now = t; }, cleared: () => cleared };
}

test("an image of the copy still loading 3 s after the copy appeared is let go, and only that one", async () => {
  const domShotScript = loadDomShotScript();
  const page = fakePage(() => ({}));
  const stuck = stuckDraw(page);
  assert.equal(page.run(domShotScript({}), stuck.extra), "started");
  await new Promise((r) => setTimeout(r, 5)); // the web fonts, then html2canvas makes its copy
  stuck.tick(); // the copy is first seen at 1000
  stuck.at(3900);
  stuck.tick();
  assert.equal(stuck.images.stuck.onerror, stuck.release, "not before 3 s");
  stuck.at(4100);
  stuck.tick();
  await new Promise((r) => setTimeout(r, 5));
  assert.deepEqual(page.shot, { state: "done", data: "QUJD" }, "the drawing goes on without the image");
  assert.equal(stuck.images.stuck.onerror, null);
  assert.equal(stuck.images.loaded.onerror, stuck.release, "a loaded image is left alone");
  assert.equal(typeof stuck.images.pages.onerror, "function", "a handler the page set is never called");
  assert.equal(stuck.theirs.contentDocument.images[0].onerror, stuck.release, "a copy the page made itself is left alone");
  assert.equal(stuck.cleared(), 7, "the watch stops with the drawing");
});

test("an image of the copy is let go inside a frame or a web component too, where the copy is beside the element", async () => {
  const domShotScript = loadDomShotScript();
  const page = fakePage((HTMLElement) => ({ "#in": Object.assign(new HTMLElement(), {
    ownerDocument: { defaultView: { HTMLElement } },
    getRootNode: () => ({ querySelectorAll: (sel) => (sel === "iframe.html2canvas-container" ? page.frames : []) }),
  }) }));
  page.document.querySelectorAll = () => [];
  const stuck = stuckDraw(page);
  page.run(domShotScript({ selector: "#in" }), stuck.extra);
  await new Promise((r) => setTimeout(r, 5));
  stuck.tick();
  stuck.at(4100);
  stuck.tick();
  await new Promise((r) => setTimeout(r, 5));
  assert.deepEqual(page.shot, { state: "done", data: "QUJD" });
});

test("the image watch stops by itself after a minute if the drawing never ends", async () => {
  const domShotScript = loadDomShotScript();
  const page = fakePage(() => ({}));
  const stuck = stuckDraw(page, { never: true });
  page.run(domShotScript({}), stuck.extra);
  await new Promise((r) => setTimeout(r, 5));
  stuck.at(61001);
  stuck.tick();
  assert.equal(stuck.cleared(), 7);
});

// The onclone fix runs in the page, with the page's Image and timers: here, stand-ins for both
// and for the canvas, which reports what was drawn on it in place of a picture.
function iconPage(elements, images) {
  const timers = [];
  class Image {
    set src(v) {
      this.url = v;
      const how = images[v];
      if (how === "hang") return;
      queueMicrotask(() => {
        if (how === "error") return this.onerror();
        [this.naturalWidth, this.naturalHeight] = how;
        this.onload();
      });
    }
  }
  const setTimeout = (fn, ms) => timers.push([fn, ms]);
  const fix = new Function("Image", "setTimeout", `return (${asSent(oncloneSource())});`)(Image, setTimeout);
  // The stand-in elements are HTML boxes inside the drawn area (a 1200x800 viewport), with no children.
  for (const el of elements) {
    const box = el.getBoundingClientRect;
    Object.assign(el, {
      namespaceURI: "http://www.w3.org/1999/xhtml",
      getElementsByTagName: () => [],
      getBoundingClientRect: () => { const b = box(); return { left: 0, top: 0, right: b.width, bottom: b.height, ...b }; },
    });
  }
  const onclone = (doc) => fix(doc, undefined, { x: 0, y: 0, width: 1200, height: 800 });
  const createElement = (tag) => {
    assert.equal(tag, "canvas");
    const ops = [];
    const canvas = {
      getContext: () => ({
        drawImage: (img, x, y, w, h) => ops.push(["draw", img.url, x, y, w, h]),
        set globalCompositeOperation(v) { ops.push(["mode", v]); },
        set fillStyle(v) { ops.push(["fill", v]); },
        fillRect: (x, y, w, h) => ops.push(["rect", x, y, w, h]),
      }),
      toDataURL() {
        // A picture from another site without CORS taints the canvas, and reading it throws.
        if (ops.some((o) => o[0] === "draw" && o[1].startsWith("https://"))) throw new Error("SecurityError: tainted canvas");
        return `data:ops,${JSON.stringify({ size: [canvas.width, canvas.height], ops })}`;
      },
    };
    return canvas;
  };
  const documentElement = { getElementsByTagName: () => elements };
  return { onclone, timers, doc: (extra) => ({ defaultView: { getComputedStyle: (el) => el.cs, scrollX: 0, scrollY: 0 }, documentElement, createElement, ...extra, querySelectorAll: (sel) => (sel === "*" ? elements : extra.querySelectorAll(sel)) }) };
}

const drawing = (el) => JSON.parse(/^url\(data:ops,(.*)\)$/.exec(el.style.backgroundImage)?.[1] ?? "null");

test("the onclone fix draws each CSS-mask icon in its own colour and size, and waits for it", { timeout: 5000 }, async () => {
  const red = "rgb(221, 0, 0)";
  const icon = (id) => `data:image/svg+xml;utf8,<svg id='${id}' viewBox='0 0 24 24'/>`;
  const el = (box, cs, tagName = "SPAN") => ({ tagName, style: {}, getBoundingClientRect: () => ({ width: box[0], height: box[1] }), cs: { backgroundImage: "none", backgroundColor: red, ...cs } });
  const mask = (src, size = "auto", position = "50% 50%") => ({ webkitMaskImage: `url("${src}")`, webkitMaskSize: size, webkitMaskPosition: position });

  const tinted = el([20, 20], mask(icon("a"), "20px 20px"));
  const contained = el([48, 24], mask(icon("b"), "contain"));
  const sized = el([24, 24], mask(icon("c"), "16px"));
  const placed = el([24, 24], mask(icon("d"), "16px 16px", "2px 4px"));
  const quoted = el([24, 24], mask('data:image/svg+xml;utf8,<svg id=\\"q\\"/>'));
  const unquoted = el([24, 24], { webkitMaskImage: "url(/i/home.svg)" });
  const broken = el([24, 24], mask(icon("broken")));
  const hanging = el([24, 24], mask(icon("slow")));
  const tainted = el([24, 24], mask("https://cdn.example/icon.svg"));
  const p3 = el([24, 24], { ...mask(icon("p3")), backgroundColor: "color(display-p3 0 0.5 1)" });
  const untouched = {
    big: el([300, 200], mask(icon("e"))),
    gradient: el([24, 24], { webkitMaskImage: "linear-gradient(black, transparent)" }),
    plain: el([24, 24], { webkitMaskImage: "none" }),
    photo: el([24, 24], { ...mask(icon("f")), backgroundImage: 'url("photo.jpg")' }),
    image: el([24, 24], mask(icon("g")), "IMG"),
    clear: el([24, 24], { ...mask(icon("h")), backgroundColor: "rgba(0, 0, 0, 0)" }),
    clearP3: el([24, 24], { ...mask(icon("h2")), backgroundColor: "color(display-p3 1 0 0 / 0)" }),
    hidden: el([0, 0], mask(icon("i"))),
    layered: el([24, 24], { webkitMaskImage: `url("${icon("j")}"), url("${icon("k")}")` }),
  };
  const page = iconPage([tinted, contained, sized, placed, quoted, unquoted, broken, hanging, tainted, p3, ...Object.values(untouched)], {
    [icon("a")]: [24, 24], [icon("b")]: [96, 96], [icon("c")]: [32, 16], [icon("d")]: [24, 24], 'data:image/svg+xml;utf8,<svg id="q"/>': [24, 24],
    "/i/home.svg": [24, 24], [icon("p3")]: [24, 24], [icon("broken")]: "error", [icon("slow")]: "hang", "https://cdn.example/icon.svg": [24, 24],
  });

  const done = page.onclone(page.doc({ querySelectorAll: () => [] }));
  let settled = false;
  done.then(() => { settled = true; });
  await new Promise((r) => setImmediate(r));
  assert.equal(settled, false, "html2canvas waits while an icon's image is still loading");
  assert.equal(hanging.style.backgroundImage, undefined);
  assert.ok(drawing(tinted), "an icon whose image loaded is drawn without waiting for the slow one");
  for (const box of [broken, tainted]) {
    assert.equal(box.style.backgroundImage, box.cs.webkitMaskImage, "a broken or unreadable image falls back at once, not after the timer");
  }
  assert.ok(page.timers.length > 0 && page.timers.every(([, ms]) => ms === 3000));
  page.timers.forEach(([fn]) => fn()); // three seconds pass
  await done;

  const tint = (draw, w, h) => ({ size: [w, h], ops: [draw, ["mode", "source-in"], ["fill", red], ["rect", 0, 0, w, h]] });
  assert.deepEqual(drawing(tinted), tint(["draw", icon("a"), 0, 0, 20, 20], 20, 20), "the icon shape is filled with the box's own colour");
  assert.deepEqual(drawing(contained), tint(["draw", icon("b"), 12, 0, 24, 24], 48, 24), "contain keeps the image's proportions, centred");
  assert.deepEqual(drawing(sized), tint(["draw", icon("c"), 4, 8, 16, 8], 24, 24), "one px size keeps the image's proportions");
  assert.deepEqual(drawing(placed), tint(["draw", icon("d"), 2, 4, 16, 16], 24, 24), "a px position is kept");
  assert.equal(drawing(quoted).ops[0][1], 'data:image/svg+xml;utf8,<svg id="q"/>', "an escaped quote in the URL is read back");
  assert.equal(drawing(unquoted).ops[0][1], "/i/home.svg");
  assert.deepEqual(drawing(p3).ops[2], ["fill", "color(display-p3 0 0.5 1)"], "a wide-gamut colour is kept as it is");
  for (const box of [tinted, contained, sized, placed, quoted, unquoted, p3]) {
    assert.deepEqual([box.style.backgroundColor, box.style.backgroundSize, box.style.backgroundRepeat, box.style.webkitMaskImage], ["transparent", "100% 100%", "no-repeat", "none"]);
  }
  for (const box of [broken, hanging, tainted]) {
    assert.equal(box.style.backgroundImage, box.cs.webkitMaskImage, "no picture of the icon: the mask image itself, never the solid box");
    assert.equal(box.style.backgroundColor, "transparent");
  }
  for (const [name, box] of Object.entries(untouched)) assert.deepEqual(box.style, {}, `${name} is not an icon and is left as it is`);
});

test("a page cannot make the icon fix draw without bound: 500 icons a shot, a mask at most 4096px", { timeout: 5000 }, async () => {
  const src = "data:image/svg+xml;utf8,<svg viewBox='0 0 24 24'/>";
  const icon = (size) => ({ tagName: "SPAN", style: {}, getBoundingClientRect: () => ({ width: 24, height: 24 }),
    cs: { backgroundImage: "none", backgroundColor: "rgb(0, 0, 0)", webkitMaskImage: `url("${src}")`, webkitMaskSize: size } });
  const huge = icon("200000px 200000px");
  const many = Array.from({ length: 500 }, () => icon("24px 24px"));
  const page = iconPage([huge, ...many], { [src]: [24, 24] });
  await page.onclone(page.doc({ querySelectorAll: () => [] }));
  assert.deepEqual(drawing(huge).ops[0], ["draw", src, -2036, -2036, 4096, 4096], "a 200000px mask is drawn at 4096px, centred");
  assert.equal(many.filter((el) => drawing(el)).length, 499, "the 501st icon and later are left as they are");
  assert.deepEqual(many.at(-1).style, {});
});

test("the onclone fix inlines a <use> symbol and leaves an external sprite alone", { timeout: 5000 }, async () => {
  const viewBox = "0 0 24 24";
  const symbol = { childNodes: [{ cloneNode: () => ({ tag: "path" }) }, { cloneNode: () => ({ tag: "circle" }) }], getAttribute: (n) => (n === "viewBox" ? viewBox : null) };
  const svg = { attrs: {}, getAttribute(n) { return this.attrs[n] ?? null; }, setAttribute(n, v) { this.attrs[n] = v; } };
  const parent = { replaceChild(n, o) { this.swap = { n, o }; } };
  const use = { getAttribute: (n) => (n === "href" ? "#i-home" : null), ownerSVGElement: svg, parentNode: parent };
  const externalParent = { replaceChild() { throw new Error("an external sprite must be left alone"); } };
  const externalUse = { getAttribute: (n) => (n === "href" ? "/sprite.svg#i-home" : null), parentNode: externalParent };
  const page = iconPage([], {});
  await page.onclone(page.doc({
    querySelectorAll: (sel) => (sel === "svg use" ? [use, externalUse] : []),
    getElementById: (id) => (id === "i-home" ? symbol : null),
    createElementNS: (_ns, tag) => ({ tag, children: [], appendChild(c) { this.children.push(c); } }),
  }));
  assert.equal(parent.swap.o, use);
  assert.equal(parent.swap.n.tag, "g");
  assert.deepEqual(parent.swap.n.children.map((c) => c.tag), ["path", "circle"]);
  assert.equal(svg.attrs.viewBox, viewBox, "the symbol's viewBox scales the inlined shapes");
});

test("safari_doctor says whether the screen is locked and what that changes", () => {
  const body = fnBody("doctor");
  assert.match(body, /, locked, resting\] = await Promise\.all\(\[[\s\S]*?\n {4}isScreenLocked\(\),\n {4}quiet\(_safariRests\(\)\),\n {2}\]\);/);
  assert.match(body, /return doctorReport\(\{[^}]*\blocked\b/);
  assert.match(doctorReport({ safariOpen: true, locked: true }), /^🔒 Screen: locked — page tools keep working, screenshots and safari_save_pdf are drawn by the page/m);
  assert.match(doctorReport({ safariOpen: true, locked: false }), /^🔓 Screen: unlocked/m);
});
