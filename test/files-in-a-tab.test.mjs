// A tab does not always show a page with elements. A PDF lies in a document of Safari's own, which holds none of its words,
// only its style (Safari 27.3): that style was handed over as the text of the page, and a picture of the tab, drawn by the
// page itself, was an empty sheet that passed for one. A file of data has no body, and a page has none before it has come.
//
// Runs what the extension and the AppleScript way run in the page, under jsdom.
//
// Run:  node --test test/files-in-a-tab.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";
import { domScreenshot } from "../safari.js";

const read = (file) => readFileSync(new URL(`../${file}`, import.meta.url), "utf8");
const extension = read("extension/background.js");
const server = read("safari.js");
const between = (source, from, to) => {
  const at = source.indexOf(from);
  assert.ok(at >= 0, `no "${from}"`);
  return source.slice(at, source.indexOf(to, at + from.length));
};

const kinds = {
  page: () => new JSDOM("<title>Shop</title><body><button>Buy</button></body>", { url: "https://shop.test/", runScripts: "outside-only" }),
  coming: () => {
    const dom = new JSDOM("<title>Shop</title>", { url: "https://shop.test/", runScripts: "outside-only" });
    dom.window.document.body.remove();
    return dom;
  },
  data: () => new JSDOM('<?xml version="1.0"?><feed><title>News</title></feed>', { url: "https://shop.test/feed", contentType: "application/xml", runScripts: "outside-only" }),
  pdf: () => {
    const dom = new JSDOM("<body><style>#annotationContainer { overflow: hidden }</style><embed></body>", { url: "https://shop.test/bill.pdf", runScripts: "outside-only" });
    Object.defineProperty(dom.window.document, "contentType", { value: "application/pdf" });
    return dom;
  },
  picture: () => {
    const dom = new JSDOM('<body><img src="https://shop.test/shoe.png"></body>', { url: "https://shop.test/shoe.png", runScripts: "outside-only" });
    Object.defineProperty(dom.window.document, "contentType", { value: "image/png" });
    return dom;
  },
};
const inPage = (kind, script) => {
  const { window } = kinds[kind]();
  // jsdom has no layout, and so no innerText.
  Object.defineProperty(window.HTMLElement.prototype, "innerText", { configurable: true, get() { return this.textContent; } });
  try { return window.eval(script); } finally { window.close(); }
};

// The scripts of the AppleScript way, as safari.js puts them together.
const parts = new Function(`${between(server, "const _SHOWS_PDF", "// Poll document.readyState")} return { _SHOWS_PDF, _PDF_HAS_NO_ELEMENTS, _SHOWS_DATA, _SHOWS_PICTURE, _SHOWS_NOTHING_YET, _NO_ELEMENTS_JS };`)();
const filled = (text) => text.replace(/\$\{(\w+)\}/g, (_, name) => parts[name]);
const PDF = /^\[This tab shows a PDF, not a page, and its text cannot be read here\. safari_screenshot with exact: true takes a picture/; // until the server has read its file (pdf-text.js)
const PDF_HAS_NONE = /^\[This tab shows a PDF, not a page with elements\. safari_read_page gives its text, and safari_screenshot with exact: true takes a picture/;
const DATA = /^\[This is a file of data \(XML\), not a page with elements\. safari_read_page gives its text\.\]$/;
const COMING = /^\[The page is still coming and has no content yet\. Take the snapshot again in a moment\.\]$/;

test("the text of a tab is that of its page, or says that it shows a PDF", () => {
  const byExtension = (kind) => JSON.parse(inPage(kind, `(${between(extension, "function _pageText(", "\nconst _TEXT_COMES_MS")})(200, {})`)).text;
  const once = filled(between(server, "const readOnce = () => runJS(\n    `", "`\n  );").replace("const readOnce = () => runJS(\n    `", "")
    .replace("${Number(maxLength)}", "200").replaceAll("\\\\", "\\"));
  const byAppleScript = (kind) => JSON.parse(inPage(kind, once)).text;
  for (const text of [byExtension, byAppleScript]) {
    assert.equal(text("page"), "Buy");
    assert.equal(text("coming"), "", "a page that has not come yet has no text, and its head is none");
    assert.match(text("data"), /^(<\?xml version="1\.0"\?>)?<feed><title>News<\/title><\/feed>$/);
    assert.match(text("pdf"), PDF);
  }
});

test("a snapshot of a tab without elements says why it has none", () => {
  const begin = extension.indexOf("(rootSelector, snapshotGen) => {", extension.indexOf('case "snapshot":'));
  const byExtension = extension.slice(begin, extension.indexOf("}, [payload.selector || null", begin) + 1);
  const seen = (kind) => inPage(kind, `(${byExtension})(null, 0)`);
  assert.match(seen("pdf"), PDF_HAS_NONE);
  assert.match(seen("data"), DATA);
  assert.match(seen("coming"), COMING);
  assert.equal(seen("picture"), parts._SHOWS_PICTURE);
  // One inside a page is told of by nobody: the page around it is what the snapshot shows.
  const { window } = kinds.page();
  const frame = window.document.body.appendChild(window.document.createElement("iframe"));
  Object.defineProperty(frame.contentDocument, "contentType", { value: "application/pdf" });
  assert.equal(frame.contentWindow.eval(`(${byExtension})(null, 0)`), "");
  window.close();
  // The words are the same on the AppleScript way.
  const script = between(server, "export async function takeSnapshot(", "\n}");
  assert.match(script, /if \(document\.contentType === 'application\/pdf'\) return '\$\{_PDF_HAS_NO_ELEMENTS\}';\s*if \(!document\.body && !\(document\.documentElement instanceof HTMLElement\)\) return '\$\{_SHOWS_DATA\}';\s*if \(\/\^image\\\\\/\/\.test\(document\.contentType\)\) return '\$\{_SHOWS_PICTURE\}';/);
  assert.match(parts._PDF_HAS_NO_ELEMENTS, PDF_HAS_NONE);
  assert.match(parts._SHOWS_DATA, DATA);
  assert.match(parts._SHOWS_NOTHING_YET, COMING);
});

test("what cannot draw itself gives no picture, and says what does", async () => {
  const asked = [];
  const drawn = (kind, how, take) => domScreenshot({
    how,
    run: async (script) => {
      asked.push(script);
      if (/instanceof HTMLElement/.test(script)) return inPage(kind, script);
      return /api\.take/.test(script) ? JSON.stringify(take) : "started";
    },
    runLarge: async () => "loaded",
  });
  await assert.rejects(drawn("pdf", { drawn: "locked" }), { notDrawn: true, message: "this tab shows a PDF, not a page, and only a page can draw itself. Safari can take the picture once the screen is unlocked." });
  await assert.rejects(drawn("pdf", { drawn: "behind", canShow: true }), { message: "this tab shows a PDF, not a page, and only a page can draw itself. exact: true shows the tab for a moment and captures it." });
  await assert.rejects(drawn("data", { drawn: "whole" }), { message: "this tab shows a file, not a page, and only a page can draw itself" });
  assert.equal(asked.length, 3, "nothing else was asked of them");

  const sealed = { state: "error", error: 'Sandbox access violation: Blocked a frame at "https://raw.test" from accessing a cross-origin frame.' };
  await assert.rejects(drawn("page", { drawn: "locked" }, sealed), { notDrawn: true, message: "this page is sealed by its site (sandbox), and a sealed page cannot draw itself. Safari can take the picture once the screen is unlocked." });
  assert.equal(await drawn("page", {}, { state: "done", data: "picture" }), "picture");
});
