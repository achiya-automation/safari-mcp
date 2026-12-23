// A file of this Mac, given to a page: into a file field, to what opens one, onto a place that takes a drop
// (safari_upload_file), or as a paste where the caret is (safari_paste_image).
//
// A page that gets the same file in two ways takes it twice, so a second way is only tried when it is certain that nobody
// looked at the file the first time. And sent is not taken: the reply says what holds the file, or what the page shows of it.
import { find, nameOf, rest, roots, waitingScript } from "./in-page.js";
/* global window, document, browser -- the page's own, and beside it the extension's. */

// ---------- what a file is ----------

// The types that Safari itself gives a file somebody chose (measured in WebKit on macOS 27). A kind that is not here has none
// there either, and the page goes by its name.
const TYPES = {
  png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp", avif: "image/avif", heic: "image/heic",
  heif: "image/heif", svg: "image/svg+xml", bmp: "image/bmp", tif: "image/tiff", tiff: "image/tiff", ico: "image/x-icon", dng: "image/x-adobe-dng",
  mp4: "video/mp4", m4v: "video/x-m4v", mov: "video/quicktime", webm: "video/webm", avi: "video/x-msvideo", mpg: "video/mpeg", mpeg: "video/mpeg",
  "3gp": "video/3gpp", ogv: "video/ogg", wmv: "video/x-ms-wmv",
  mp3: "audio/mpeg", m4a: "audio/x-m4a", aac: "audio/aac", wav: "audio/x-wav", aif: "audio/x-aiff", aiff: "audio/x-aiff", flac: "audio/flac",
  ogg: "audio/ogg", oga: "audio/ogg", opus: "audio/ogg", mid: "audio/midi", midi: "audio/midi", amr: "audio/amr",
  pdf: "application/pdf", txt: "text/plain", text: "text/plain", md: "text/markdown", markdown: "text/markdown", csv: "text/csv",
  tsv: "text/tab-separated-values", rtf: "text/rtf", html: "text/html", htm: "text/html", css: "text/css", xml: "text/xml", js: "application/x-javascript",
  mjs: "text/javascript", json: "application/json", geojson: "application/geo+json", yaml: "application/x-yaml", yml: "application/x-yaml",
  ics: "text/calendar", vcf: "text/vcard", eml: "message/rfc822", vtt: "text/vtt", py: "text/x-python-script", sh: "application/x-sh",
  doc: "application/msword", dot: "application/msword", xls: "application/vnd.ms-excel", ppt: "application/vnd.ms-powerpoint",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  dotx: "application/vnd.openxmlformats-officedocument.wordprocessingml.template",
  docm: "application/vnd.ms-word.document.macroenabled.12",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  xltx: "application/vnd.openxmlformats-officedocument.spreadsheetml.template",
  xlsm: "application/vnd.ms-excel.sheet.macroenabled.12",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  ppsx: "application/vnd.openxmlformats-officedocument.presentationml.slideshow",
  pptm: "application/vnd.ms-powerpoint.presentation.macroenabled.12",
  odt: "application/vnd.oasis.opendocument.text", ods: "application/vnd.oasis.opendocument.spreadsheet",
  odp: "application/vnd.oasis.opendocument.presentation", epub: "application/epub+zip",
  pages: "application/x-iwork-pages-sffpages", numbers: "application/x-iwork-numbers-sffnumbers", key: "application/x-iwork-keynote-sffkey",
  zip: "application/zip", gz: "application/x-gzip", tgz: "application/x-gzip", tar: "application/x-tar", "7z": "application/x-7z-compressed",
  bz2: "application/x-bzip2", dmg: "application/x-diskcopy", ttf: "font/ttf", otf: "font/otf", glb: "model/gltf-binary",
  gltf: "model/gltf+json", obj: "model/obj", usdz: "model/vnd.usdz+zip",
};
export const fileType = (name) => TYPES[/\.([^./]+)$/.exec(name)?.[1].toLowerCase()] || "";

/** Whether a field's `accept` lets such a file in. */
export function accepts(accept, { name, type }) {
  const wanted = String(accept || "").toLowerCase().split(",").map((one) => one.trim()).filter(Boolean);
  return !wanted.length || wanted.some((one) => (one.startsWith(".") ? name.toLowerCase().endsWith(one)
    : one.endsWith("/*") ? one === "*/*" || type.startsWith(one.slice(0, -1)) : one === type));
}

// ---------- in the page ----------
// These go out as one line: no comment inside them ends with its line.

/** What the page shows of files that it took: pictures it made of them, and the name of this one. -1: the page cannot be read. */
export function shownOf(name) {
  let pictures = 0;
  let names = 0;
  const made = (address) => /^(blob:|data:image)/.test(address || "");
  const times = (text) => (name ? String(text || "").split(name).length - 1 : 0);
  try {
    for (const root of roots()) {
      pictures += root.querySelectorAll('img[src^="blob:"],img[src^="data:image"],video[src^="blob:"]').length;
      for (const el of root.querySelectorAll("div,span,a,figure")) if (/blob:|data:image/.test(el.style.backgroundImage || "")) pictures++;
      for (const el of root.querySelectorAll("image")) if (made(el.getAttribute("href")) || made(el.getAttributeNS("http://www.w3.org/1999/xlink", "href"))) pictures++;
      names += times((root.body || root).textContent);
      for (const field of root.querySelectorAll("textarea,input:not([type=file])")) names += times(field.value);
    }
  } catch { return { pictures: -1, names: -1 }; }
  return { pictures, names };
}

/**
 * What a paste or a drop brings along. Where the page's scripts get this very object, `looked` says whether one of them took
 * hold of the file; beside the page it is null, because there every world has an object of its own.
 */
export function loadOf(view, file) {
  const load = new view.DataTransfer();
  load.items.add(file);
  const item = load.items[0];
  const { files } = load;
  const { getAsFile } = item;
  let took = false;
  Object.defineProperty(load, "files", { configurable: true, get() { took = true; return files; } });
  item.getAsFile = () => { took = true; return getAsFile.call(item); };
  /* Safari cannot read a file that a script made through its entry. Without one a page takes the file itself. */
  item.webkitGetAsEntry = () => null;
  const beside = typeof browser === "object" && Boolean(browser?.runtime?.id);
  return { load, item, files, looked: () => (beside ? null : took) };
}

/** What lies uppermost at a point of the window, in open web components as well. */
export function topAt(view, { clientX, clientY }) {
  let hit = view.document.elementFromPoint(clientX, clientY);
  while (hit?.shadowRoot) {
    const inner = hit.shadowRoot.elementFromPoint(clientX, clientY);
    if (!inner || inner === hit) break;
    hit = inner;
  }
  return hit;
}

/** Comes over `el` with a file, as a drag does, and says whether the page would take it there. `known`: where a first look ended. */
export async function comeOver(view, el, at, load, known) {
  const inside = (node) => { for (let up = node; up; up = up.parentNode || up.host) if (up === el) return true; return false; };
  const send = (what, node) => !node.dispatchEvent(new view.DragEvent(what, { bubbles: true, cancelable: what !== "dragleave", composed: true, view, dataTransfer: load, ...at }));
  const first = topAt(view, at);
  let onto = inside(first) ? first : el;
  send("dragenter", onto);
  await rest(60);
  /* Some pages lay their place for files over everything once a file comes, and leave it there for a while. */
  const now = topAt(view, at);
  if (now && now !== onto && !inside(now) && (onto === first || now === known)) { send("dragenter", now); send("dragleave", onto); onto = now; }
  /* Whoever stops the event on its way has taken it. */
  let early = true;
  const reached = (event) => { early = event.defaultPrevented; };
  const { body } = view.document;
  body.addEventListener("dragover", reached);
  const takes = send("dragover", onto);
  body.removeEventListener("dragover", reached);
  /* A page may refuse to be left for a file that is dropped beside its place: then all of it takes a dragover, and nothing the file. */
  return { onto, takes, everywhere: !early, end: (what) => send(what, onto) };
}

/**
 * Which place on the page takes a file that is meant for `selector`: a file field (the thing itself, its label's, the one in it
 * or over it, or the one it opens when it is pressed) or a drop. The place stays on the page for giveFile. Nothing is given yet.
 */
export async function placeForFile(selector, name, type, onlyPress) {
  const isField = (el) => el?.localName === "input" && el.type === "file";
  const el = find(selector);
  if (!el) return JSON.stringify({ missing: true });
  const view = el.ownerDocument.defaultView;
  const on = nameOf(el);
  const place = window.__mcpFilePlace = {};
  const take = (field, how) => {
    Object.assign(place, { field, stood: field.isConnected });
    return JSON.stringify({
      how, on, field: nameOf(field), accept: field.accept || "", off: field.matches(":disabled"), had: Array.from(field.files || [], (one) => one.name),
    });
  };
  if (isField(el)) return take(el, "itself");
  const owner = el.closest("label")?.control;
  if (isField(owner)) return take(owner, "label");
  const within = [el, el.shadowRoot, el.contentDocument].filter(Boolean).flatMap((root) => roots(root))
    .flatMap((root) => Array.from(root.querySelectorAll("input[type=file]"))).filter((field) => !field.webkitdirectory);
  if (within.length === 1) return take(within[0], "inside");
  if (within.length) return JSON.stringify({ on, several: within.slice(0, 6).map((field) => nameOf(field)), more: Math.max(0, within.length - 6) });

  el.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "instant" });
  const box = el.getBoundingClientRect();
  const at = {
    clientX: (Math.max(box.left, 0) + Math.min(box.right, view.innerWidth)) / 2, clientY: (Math.max(box.top, 0) + Math.min(box.bottom, view.innerHeight)) / 2,
  };
  const above = topAt(view, at);
  if (isField(above)) return take(above, "over");

  /* A press that would open the browser's file window gives the field instead, also one that is not on the page. No form is sent by it. */
  const press = async () => {
    let field = null;
    const proto = view.HTMLInputElement.prototype;
    const own = ["click", "showPicker"].map((key) => [key, Object.getOwnPropertyDescriptor(proto, key), proto[key]]);
    for (const [key, , before] of own) {
      Object.defineProperty(proto, key, { configurable: true, writable: true, value: function (...all) { if (isField(this)) field ||= this; else return before?.apply(this, all); } });
    }
    const caught = (event) => { const [target] = event.composedPath(); if (isField(target)) { event.preventDefault(); field ||= target; } };
    const unsent = (event) => { event.preventDefault(); event.stopImmediatePropagation(); };
    view.addEventListener("click", caught, true);
    view.addEventListener("submit", unsent, true);
    try {
      if (el.click) el.click(); else el.dispatchEvent(new view.MouseEvent("click", { bubbles: true, cancelable: true, composed: true, view, ...at }));
      for (let i = 0; !field && i < 12; i++) await rest(80);
    } finally {
      for (const [key, before] of own) if (before) Object.defineProperty(proto, key, before); else delete proto[key];
      view.removeEventListener("click", caught, true);
      view.removeEventListener("submit", unsent, true);
    }
    return field;
  };

  /* The browser drops a file only where the page takes the dragover. */
  const drop = async () => {
    const { load } = loadOf(view, new view.File(["x"], name, { type }));
    const { onto, takes, everywhere, end } = await comeOver(view, el, at, load);
    end("dragleave");
    if (!takes) return null;
    Object.assign(place, { el, at, onto, stood: true });
    return { how: "drop", on, onto: nameOf(onto), everywhere };
  };

  const button = el.closest("button,summary,a,[role=button],[role=menuitem],[role=link],input");
  const leaves = Boolean(button?.matches("a[href]")) && !/^(#|javascript:)/i.test(button.getAttribute("href"));
  const off = Boolean(button?.matches(":disabled,[aria-disabled=true]"));
  const pressable = !leaves && !off && !el.isContentEditable && !el.matches("html,body,form,main,textarea,input:not([type=button],[type=submit],[type=image])");
  let pressed = false;
  if (pressable && (button || onlyPress)) {
    pressed = true;
    const field = await press();
    if (field) return take(field, "opened");
  }
  const dropped = onlyPress ? null : await drop();
  if (dropped && (!dropped.everywhere || pressed || !pressable || view.getComputedStyle(el).cursor !== "pointer")) return JSON.stringify({ ...dropped, pressed });
  if (pressable && !pressed) {
    pressed = true;
    const field = await press();
    if (field) return take(field, "opened");
  }
  if (dropped) return JSON.stringify({ ...dropped, pressed });
  const fields = roots().flatMap((root) => Array.from(root.querySelectorAll("input[type=file]")));
  return JSON.stringify({ on, nothing: true, pressed, off, dropped: !onlyPress, fields: fields.slice(0, 6).map((field) => nameOf(field)), more: Math.max(0, fields.length - 6) });
}

/** The file itself, from the base64 it came in. */
export function fileOf(view, { name, type, modified }, b64) {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return new view.File([bytes], name, { type, lastModified: modified });
}

/** Looks for up to a second whether the page shows more of the file than before: a picture, its name, or another text in the editor. */
export async function newlyShown(name, before, text = () => "") {
  for (let i = 0; i < 10; i++) {
    await rest(100);
    const now = shownOf(name);
    if (now.pictures > before.pictures) return { pictures: now.pictures - before.pictures };
    if (now.names > before.names) return { name: true };
    if (text() !== (before.text ?? "")) return { text: true };
  }
  return null;
}

/** Waits in the page that got the file until it shows more pictures of files than before: Safari freezes one that nobody asks anything. */
export async function previewOf(before, ms) {
  for (const until = Date.now() + ms; ; await rest(200)) {
    const { pictures } = shownOf();
    if (before < 0 || pictures < 0 || !window.__mcpFilePlace) return JSON.stringify({ unread: true });
    if (pictures > before || Date.now() > until) return JSON.stringify({ more: Math.max(0, pictures - before) });
  }
}

/** Puts the file into the field that placeForFile found, or drops it on the place that it found. */
export async function giveFile(about, b64) {
  const { field, el, at, onto, stood } = window.__mcpFilePlace || {};
  if (!about.keep) delete window.__mcpFilePlace;
  const place = field || el;
  if (!place) return JSON.stringify({ gone: true });
  if (stood && !place.isConnected) return JSON.stringify({ left: true });
  const view = place.ownerDocument.defaultView || window;
  const { load, looked } = loadOf(view, fileOf(view, about, b64));
  const before = shownOf(about.name);
  if (field) {
    field.files = load.files;
    field.dispatchEvent(new view.Event("input", { bubbles: true, composed: true }));
    field.dispatchEvent(new view.Event("change", { bubbles: true }));
    const holds = stood && !field.isConnected ? 0 : field.files.length;
    return JSON.stringify({ holds, before, shown: holds ? null : await newlyShown(about.name, before) });
  }
  const { takes, end } = await comeOver(view, el, at, load, onto);
  const took = end(takes ? "drop" : "dragleave");
  const nobody = !takes || looked() === false;
  return JSON.stringify({ dropped: takes, took, nobody, before, shown: nobody ? null : await newlyShown(about.name, before) });
}

/** Pastes the file where the caret is. An editor that surely did not look at it gets it as a drop, where it takes one. */
export async function pasteFile(about, b64) {
  let el = document.activeElement || document.body;
  for (;;) {
    const inner = el.shadowRoot?.activeElement || (el.localName === "iframe" && el.contentDocument?.activeElement);
    if (!inner) break;
    el = inner;
  }
  const view = el.ownerDocument.defaultView;
  const file = fileOf(view, about, b64);
  const text = () => (el.isContentEditable ? el.innerHTML : typeof el.value === "string" ? el.value : "");
  const before = { ...shownOf(about.name), text: text() };
  const writes = el.isContentEditable || el.matches("textarea,input");
  const facts = { on: nameOf(el), writes, as: "paste" };
  let { load, looked } = loadOf(view, file);
  facts.took = !el.dispatchEvent(new view.ClipboardEvent("paste", { bubbles: true, cancelable: true, composed: true, clipboardData: load }));
  if (looked() === false) {
    if (!writes) return JSON.stringify({ ...facts, nobody: true });
    ({ load, looked } = loadOf(view, file));
    const box = el.getBoundingClientRect();
    const { takes, end } = await comeOver(view, el, { clientX: box.left + box.width / 2, clientY: box.top + Math.min(box.height / 2, 40) }, load);
    facts.took = end(takes ? "drop" : "dragleave");
    if (!takes || looked() === false) return JSON.stringify({ ...facts, nobody: true });
    facts.as = "drop";
  }
  return JSON.stringify({ ...facts, shown: await newlyShown(about.name, before, text) });
}

/**
 * Lays the field over the page for one real click, invisible and large enough to be hit. It goes back as soon as the click has
 * come, and by itself after a few seconds: during a pause nobody could ask the page for it.
 */
export function layField() {
  const place = window.__mcpFilePlace || {};
  const { field, stood } = place;
  if (!field || (stood && !field.isConnected)) return JSON.stringify({ gone: true });
  const old = field.getAttribute("style");
  if (!stood) document.body.append(field);
  let timer = null;
  const clicked = () => { setTimeout(place.back, 0); };
  place.back = () => {
    if (!timer) return;
    clearTimeout(timer);
    timer = null;
    field.removeEventListener("click", clicked);
    if (old === null) field.removeAttribute("style"); else field.setAttribute("style", old);
    if (!stood) field.remove();
  };
  field.style.cssText = "position:fixed !important;top:42% !important;left:38% !important;width:320px !important;height:120px !important;opacity:0.02 !important;" +
    "z-index:2147483647 !important;display:block !important;visibility:visible !important;pointer-events:auto !important";
  timer = setTimeout(place.back, 6000);
  field.addEventListener("click", clicked);
  /* Before the page hears of it: some empty the field at once. */
  field.addEventListener("input", () => { place.took = field.files.length; }, { capture: true, once: true });
  const box = field.getBoundingClientRect();
  const at = { x: Math.round(box.left + box.width / 2), y: Math.round(box.top + box.height / 2) };
  /* A field in a part of the page that is not shown stays hidden, and the click would go to something else. */
  if (field.getRootNode().elementFromPoint(at.x, at.y) !== field) { place.back(); return JSON.stringify({ covered: true }); }
  return JSON.stringify(at);
}

/** Puts the field back, when it did not go by itself, and says how many files came into it and how many it holds. */
export function liftField() {
  const { field, back, took = 0 } = window.__mcpFilePlace || {};
  back?.();
  return JSON.stringify({ took, holds: field ? field.files.length : 0 });
}

const LOOKS = [rest, roots, find, nameOf, loadOf, topAt, comeOver];
const GIVES = [rest, roots, nameOf, shownOf, loadOf, topAt, comeOver, fileOf, newlyShown];
export const placeJS = (selector, { name, type }, onlyPress = false) => waitingScript(placeForFile, LOOKS, [selector, name, type, onlyPress]);
/** `b64`: the JavaScript that gives the file's base64 in the page. */
export const giveJS = (about, b64) => waitingScript(giveFile, GIVES, [about], b64);
export const pasteJS = (about, b64) => waitingScript(pasteFile, GIVES, [about], b64);
export const previewJS = (before, ms) => waitingScript(previewOf, [rest, roots, shownOf], [before, ms]);
export const LAY_JS = `(${layField})()`;
export const LIFT_JS = `(${liftField})()`;

// ---------- in words ----------

const size = (bytes) => (bytes < 1024 ? `${bytes} bytes` : bytes < 1024 * 1024 ? `${Math.round(bytes / 1024)} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`);
const fileIn = ({ name, bytes, from }) => `${name} (${size(bytes)}${from ? `, made from ${from}, which the field does not take` : ""})`;
const listed = (names, more) => names.join(", ") + (more ? ` and ${more} more` : "");
const shownIn = ({ pictures, name }) => (pictures ? `The page shows ${pictures === 1 ? "1 picture" : `${pictures} pictures`} more than before.`
  : name ? "The page shows its name now." : "The text there has changed.");
const noUpload = (why) => new Error(`safari_upload_file: nothing was uploaded. ${why}`);

/** Why the page has no place for the file: an error, or the words for an element that is not there. Null where there is one. */
export function withoutPlace(place, selector) {
  if (place.missing) return `Element not found: ${selector}`;
  if (place.several) throw noUpload(`${place.on} holds more than one file field: ${listed(place.several, place.more)}. Name the one that is meant.`);
  if (place.field && place.off) throw noUpload(`The file field ${place.field} is switched off. Something else has to be done on the page before it takes a file.`);
  if (!place.nothing) return null;
  throw noUpload((place.off ? `${place.on} is switched off.`
    : `${place.on} is no file field${place.dropped ? " and takes no dropped file" : ""}${place.pressed ? ", and no file window opens when it is pressed. If a menu came up, name the entry in it for a file of this Mac" : ""}.`) +
    (place.fields.length ? ` This page has ${place.fields.length + place.more === 1 ? "a file field" : "file fields"}: ${listed(place.fields, place.more)}.` : " This page has no file field at the moment."));
}

export function toldUpload(facts, place, file) {
  if (place.how === "drop") {
    if (facts.nobody) throw noUpload(`The page lets a file fall on ${place.onto}, and nothing there looks at it. Name the place that is meant for files, or the button for them.`);
    return `Uploaded: ${fileIn(file)} was dropped on ${place.onto}. ${facts.shown ? shownIn(facts.shown)
      : `The page ${facts.took ? "took the drop" : "has not said that it took the file"} and shows nothing of it so far. Look with safari_snapshot before you give it again, or it may be there twice.`}`;
  }
  const via = { label: `, the field of ${place.on}`, inside: `, the field in ${place.on}`, over: `, the field over ${place.on}`, opened: `, the field that ${place.on} opens` }[place.how] ?? "";
  const other = accepts(place.accept, file) ? "" : `The field asks for ${place.accept}, and this file is something else`;
  const window = facts.native ? " It was chosen in the Mac's own file window." : "";
  if (facts.holds) {
    const before = place.had.length ? ` It took the place of ${listed(place.had.slice(0, 3), Math.max(0, place.had.length - 3))}.` : "";
    return `Uploaded: ${fileIn(file)} is in ${place.field}${via} (verified ${facts.holds} file(s)).${window}${before}${other && ` ${other}: look whether the page took it.`}`;
  }
  return `Uploaded: ${fileIn(file)} went into ${place.field}${via}, and the page has emptied the field again.${window} ${facts.shown ? shownIn(facts.shown)
    : other ? `${other}, so it was most likely refused: safari_snapshot shows it.`
      : "Most pages do that once they have read a file, and some when they refuse one: safari_snapshot shows which."}`;
}

export function toldPaste(facts, file) {
  const page = /^(BODY|HTML)\b/.test(facts.on);
  const onto = page ? "the page, where nothing has the focus" : facts.on;
  if (facts.nobody) {
    throw new Error("safari_paste_image: nothing was pasted. " + (facts.writes
      ? `${onto} takes no picture, neither pasted nor dropped. If the page has a button for pictures, give the file to that with safari_upload_file.`
      : `${page ? "Nothing on the page has the focus" : `The focus is on ${onto}, which is no editor`}. Click into the editor first, then call again.`));
  }
  const next = facts.shown ? shownIn(facts.shown)
    : facts.took ? "The page took it and shows nothing of the picture so far: look again with safari_snapshot."
      : "The page has not said that it took the picture and shows nothing of it so far. Look with safari_snapshot before you give it again, or it may be there twice.";
  return facts.as === "drop" ? `Dropped ${fileIn(file)} on ${onto}, which takes a dropped file and no pasted one. ${next}` : `Pasted ${fileIn(file)} into ${onto}. ${next}`;
}
