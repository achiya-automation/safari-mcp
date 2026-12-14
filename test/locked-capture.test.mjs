import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { escJsSingleQuote } from "../injected-escape.js";

// A locked Mac shows the lock screen to every capture API, so each tool that captures the
// window needs a path where the page draws itself (safari.js domScreenshot), taken before the
// tab is fronted or the window resized. These tests pin that order and the icon fix.

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const src = readFileSync(join(root, "safari.js"), "utf8");

function fnBody(name) {
  const start = src.indexOf(`export async function ${name}(`);
  assert.ok(start >= 0, `${name} not found in safari.js`);
  const next = src.indexOf("\nexport ", start + 1);
  return src.slice(start, next < 0 ? undefined : next);
}

test("screenshotElement draws the element itself on a locked screen, before fronting any tab", () => {
  const body = fnBody("screenshotElement");
  const lock = body.indexOf("isScreenLocked()");
  const fronted = body.indexOf("_withTargetTabFronted(");
  assert.ok(lock > 0, "screenshotElement never checks the lock");
  assert.ok(fronted > lock, "the lock check must come before the tab is fronted");
  assert.match(body, /if \(await isScreenLocked\(\)\) return domScreenshot\(\{ selector \}\);/);
});

test("savePDF renders through the page on a locked screen and fronts/resizes only when unlocked", () => {
  const body = fnBody("savePDF");
  const lock = body.indexOf("const locked = await isScreenLocked();");
  const dom = body.indexOf("domScreenshot({ fullPage: true })");
  const elseAt = body.indexOf("} else {");
  const fronted = body.indexOf("_withTargetTabFronted(");
  const resize = body.indexOf("set bounds of");
  assert.ok(lock > 0 && dom > lock, "the locked branch must draw the page itself");
  assert.ok(elseAt > dom && fronted > elseAt && resize > elseAt, "fronting and resizing belong to the unlocked branch only");
});

test("domScreenshot runs the page script for its selector and reports a missing element", () => {
  const body = fnBody("domScreenshot");
  assert.match(body, /selector = null/);
  assert.match(body, /await runJS\(domShotScript\(\{ fullPage, selector \}\)\)/);
  assert.match(body, /return `Element not found: \$\{selector\}`/);
  assert.match(body, /const waits = \[250, 500\];[\s\S]*setTimeout\(r, waits\.shift\(\) \?\? 1000\)/, "the first looks come sooner than once a second");
});

// What runJS hands to Safari once AppleScript has read its string back: comment-only lines
// dropped and everything else on one line. The page scripts are tested in that form.
const asSent = (js) => js.replace(/^\s*\/\/[^\n]*$/gm, "").replace(/\n/g, " ").replace(/\r/g, "").replace(/\t/g, " ");

// _DOM_SHOT_ONCLONE is the source text of _domShotOnclone, the way Function#toString gives it.
function oncloneSource() {
  const start = src.indexOf("function _domShotOnclone(doc) {");
  assert.ok(start >= 0, "_domShotOnclone not found in safari.js");
  return src.slice(start, src.indexOf("\n}\n", start) + 2);
}

// domShotScript is pure: build it from its source and run the script it returns against a
// stand-in page, the way Safari would run it.
function loadDomShotScript() {
  const start = src.indexOf("export function domShotScript(");
  assert.ok(start >= 0, "domShotScript not found in safari.js");
  const end = src.indexOf("\n}\n", start) + 3;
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
    },
    HTMLElement,
    run(script) {
      return new Function("window", "document", "HTMLElement", "innerWidth", "innerHeight", "scrollX", "scrollY", `return ${asSent(script)};`)(
        page.window, page.document, HTMLElement, 1200, 800, 0, 300);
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
  const onclone = new Function("Image", "setTimeout", `return (${asSent(oncloneSource())});`)(Image, setTimeout);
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
  return { onclone, timers, doc: (extra) => ({ defaultView: { getComputedStyle: (el) => el.cs }, createElement, ...extra, querySelectorAll: (sel) => (sel === "*" ? elements : extra.querySelectorAll(sel)) }) };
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
  assert.match(body, /\(await isScreenLocked\(\)\)/);
  assert.match(body, /🔒 Screen: locked/);
  assert.match(body, /🔓 Screen: unlocked/);
});
