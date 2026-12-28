#!/usr/bin/env node
/**
 * safari_upload_file and safari_paste_image give a page one file, once, and say what holds it.
 *
 * Before: a paste was followed by a drop of the same picture, so editors that take both had it twice, and so did places for files
 * that took a drop. "verified 1 file(s)" was said of a <div> on which a script had set `files`. A button in front of a hidden
 * field and a place without a field got nothing, and a disabled field took a file. Most kinds of files went out without their
 * type. When a page had emptied its field, the Mac's own file window was opened to do it all again. And the field that was laid
 * over the page for that window's click stayed there, taking every click, when a pause or an error came in between.
 *
 * The page here is jsdom with a small layout (hands-lab.mjs). What the real engine does was measured with the same pages.
 */
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { copyFileSync, existsSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { accepts, fileType, LAY_JS, LIFT_JS, placeJS, toldUpload, withoutPlace } from "../src/give-file.js";
import { stage } from "./hands-lab.mjs";

const folder = mkdtempSync(join(tmpdir(), "safari-mcp-give-"));
after(() => rmSync(folder, { recursive: true, force: true }));
/** A file of this Mac. */
function file(name, bytes = "hello") {
  const path = join(folder, name);
  writeFileSync(path, bytes);
  utimesSync(path, 1700000000, 1700000000);
  return path;
}

const BOX = "position:absolute;left:20px;width:200px;height:60px";
const FIELD = `<input type="file" id="f" style="${BOX};top:0">`;
const HIDDEN = '<input type="file" id="f" hidden style="width:0;height:0">';
const ZONE = `<div id="zone" style="${BOX};top:200px">Drop files here</div>`;
// What a page that takes a drop has at least.
const TAKES = `zone.addEventListener("dragover",(e)=>e.preventDefault());zone.addEventListener("drop",(e)=>{e.preventDefault();window.got=[...(window.got||[]),...e.dataTransfer.files]});`;
const of = (page, type) => page.heard.filter((event) => event.type === type).length;

// ---------- a file field, and what stands for one ----------

test("a file goes into its field with the name, the type, the time and the bytes that it has", async () => {
  const bytes = Buffer.from(Array.from({ length: 700 }, (_, i) => (i * 7) % 256));
  const page = stage(FIELD);
  assert.equal(await page.upload({ selector: "#f", filePath: file("Quarter 3.pptx", bytes) }), "Uploaded: Quarter 3.pptx (700 bytes) is in INPUT#f (verified 1 file(s)).");
  const [got] = page.$("f").files;
  assert.deepEqual([got.name, got.type, got.lastModified], ["Quarter 3.pptx", "application/vnd.openxmlformats-officedocument.presentationml.presentation", 1700000000000]);
  assert.ok(Buffer.from(await got.arrayBuffer()).equals(bytes));
  assert.equal(page.types(), "input change", "what a person's choice sends, and nothing else");
});

test("the kinds of files that people have go out under the type that Safari gives them", () => {
  const types = {
    "IMG_2041.HEIC": "image/heic", "logo.webp": "image/webp", "photo.avif": "image/avif", "clip.MOV": "video/quicktime", "memo.m4a": "audio/x-m4a",
    "list.csv": "text/csv", "letter.docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    "sums.xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "notes.md": "text/markdown", "page.html": "text/html",
    "archive.tar.gz": "application/x-gzip", "no-ending": "", "odd.qqq": "",
  };
  for (const [name, type] of Object.entries(types)) assert.equal(fileType(name), type, name);
});

test("what a field asks for is read as the browser reads it", () => {
  const picture = { name: "a.PNG", type: "image/png" };
  for (const wanted of ["", " .png , .jpg", "image/*", "*/*", "IMAGE/PNG"]) assert.equal(accepts(wanted, picture), true, wanted);
  for (const other of [".jpg", "video/*", "application/pdf"]) assert.equal(accepts(other, picture), false, other);
});

test("a label, a box around the field and one that lies over a button lead to the field, and the answer says so", async () => {
  const pages = {
    "#lab": [`<label id="lab" for="f">Photo</label>${HIDDEN}`, "the field of LABEL#lab"],
    "#box": [`<div id="box"><p>Choose</p>${HIDDEN}</div>`, "the field in DIV#box"],
    "#go": [`<button id="go" style="${BOX};top:0">Browse</button><input type="file" id="f" style="${BOX};top:0;opacity:0">`, "the field over BUTTON#go"],
  };
  for (const [selector, [html, via]] of Object.entries(pages)) {
    const page = stage(html);
    const said = await page.upload({ selector, filePath: file("note.txt") });
    assert.ok(said.startsWith("Uploaded: note.txt (5 bytes) is in INPUT#f, ") && said.includes(via), said);
    assert.deepEqual([page.$("f").files.length, page.types()], [1, "input change"], selector);
  }
});

test("a button that opens a file window gives the field that it opens, on the page or not, at once or later", async () => {
  const opens = {
    "a hidden field": [HIDDEN, "go.onclick=()=>f.click()"],
    "a field that no page holds": ["", "go.onclick=()=>{window.f=document.createElement('input');f.type='file';f.onchange=()=>{};f.click()}"],
    "a field that comes a moment later": ["", "go.onclick=()=>setTimeout(()=>{window.f=document.createElement('input');f.type='file';document.body.append(f);f.click()},300)"],
    "showPicker": [HIDDEN, "HTMLInputElement.prototype.showPicker=function(){window.opened=true};go.onclick=()=>f.showPicker()"],
  };
  for (const [how, [html, script]] of Object.entries(opens)) {
    const page = stage(`<button id="go" style="${BOX};top:0">Add photo</button>${html}`, script);
    const { click } = page.window.HTMLInputElement.prototype;
    const said = await page.upload({ selector: "#go", filePath: file("note.txt") });
    assert.match(said, /^Uploaded: note\.txt \(5 bytes\) is in INPUT(#f)?, the field that BUTTON#go "Add photo" opens \(verified 1 file\(s\)\)\.$/, how);
    assert.equal(page.window.f.files.length, 1, how);
    assert.equal(page.window.opened, undefined, "Safari's file window was asked for, and it would stand open over the page");
    assert.equal(page.window.HTMLInputElement.prototype.click, click, "the page has its own functions back");
  }
});

test("a button that sends a form sends nothing while its field is looked for", async () => {
  const page = stage(`<form id="form"><input name="title" value="x"><button id="go" style="${BOX};top:0">Publish</button></form>`, "form.addEventListener('submit',(e)=>{e.preventDefault();window.sent=true})");
  await assert.rejects(page.upload({ selector: "#go", filePath: file("note.txt") }),
    { message: 'safari_upload_file: nothing was uploaded. BUTTON#go "Publish" is no file field and takes no dropped file, and no file window opens when it is pressed. If a menu came up, name the entry in it for a file of this Mac. This page has no file field at the moment.' });
  assert.equal(page.window.sent, undefined);
});

test("what cannot take a file is an error that says why, and what does", async () => {
  const cases = [
    [`<p id="p" style="${BOX};top:300px">Text</p>${FIELD}`, "#p", /P#p "Text" is no file field and takes no dropped file, .*\. This page has a file field: INPUT#f\.$/],
    ['<input type="file" id="f" disabled>', "#f", /The file field INPUT#f is switched off\./],
    [`<fieldset disabled><button id="go" style="${BOX};top:0">Add</button></fieldset>`, "#go", /BUTTON#go "Add" is switched off\./],
    [`<div id="box">${FIELD}<input type="file" name="logo"></div>`, "#box", /DIV#box holds more than one file field: INPUT#f, INPUT\[name=logo\]\. Name the one that is meant\./],
  ];
  for (const [html, selector, words] of cases) {
    const page = stage(html);
    await assert.rejects(page.upload({ selector, filePath: file("note.txt") }), (error) => error.message.startsWith("safari_upload_file: nothing was uploaded. ") && words.test(error.message), selector);
    assert.ok([...page.document.querySelectorAll("input[type=file]")].every((field) => !field.files.length));
    assert.equal(of(page, "drop"), 0);
  }
  const page = stage(FIELD);
  assert.equal(await page.upload({ selector: "#gone", filePath: file("note.txt") }), "Element not found: #gone");
  await assert.rejects(page.upload({ selector: "#f", filePath: join(folder, "missing.pdf") }), /^Error: safari_upload_file: nothing was uploaded\. There is no such file: .*missing\.pdf$/);
});

// ---------- a drop ----------

test("a place for dropped files gets the file once, by a drop", async () => {
  const page = stage(ZONE + HIDDEN, `${TAKES}zone.addEventListener("paste",()=>{window.pasted=true});zone.addEventListener("drop",()=>setTimeout(()=>{zone.append("note.txt")},300))`);
  assert.equal(await page.upload({ selector: "#zone", filePath: file("note.txt") }), 'Uploaded: note.txt (5 bytes) was dropped on DIV#zone "Drop files here". The page shows its name now.');
  assert.deepEqual([...page.window.got].map(({ name, type }) => [name, type]), [["note.txt", "text/plain"]]);
  assert.equal(page.window.pasted, undefined);
  assert.deepEqual([page.$("f").files.length, of(page, "drop"), of(page, "change")], [0, 1, 0]);
});

test("a place that stops the drag on its way, and one that is laid over the page when a file comes", async () => {
  const stops = stage(ZONE, 'zone.ondragover=(e)=>{e.preventDefault();e.stopPropagation()};zone.ondrop=(e)=>{e.preventDefault();window.got=e.dataTransfer.files}');
  assert.match(await stops.upload({ selector: "#zone", filePath: file("note.txt") }), /^Uploaded: note\.txt .* was dropped on DIV#zone/);
  const veil = stage(ZONE, `document.addEventListener("dragenter",()=>{if(window.veil)return;window.veil=document.createElement("section");veil.id="veil";veil.style.cssText="position:absolute;left:0;top:0;width:1000px;height:700px";
    veil.ondragover=(e)=>e.preventDefault();veil.ondrop=(e)=>{e.preventDefault();window.got=e.dataTransfer.files};document.body.append(veil)})`);
  assert.match(await veil.upload({ selector: "#zone", filePath: file("note.txt") }), /^Uploaded: note\.txt .* was dropped on SECTION#veil\. The page took the drop and shows nothing of it so far\./);
  assert.deepEqual([stops.window.got.length, veil.window.got.length], [1, 1]);
});

test("a page that only refuses to be left for a file has not taken one", async () => {
  const guard = 'for(const type of ["dragover","drop"])window.addEventListener(type,(e)=>e.preventDefault());';
  const page = stage(`<p id="p" style="${BOX};top:0">Text</p>`, guard);
  await assert.rejects(page.upload({ selector: "#p", filePath: file("note.txt") }),
    /nothing was uploaded\. The page lets a file fall on P#p "Text", and nothing there looks at it\. Name the place that is meant for files, or the button for them\./);
  // There the press of what looks like a button comes first: the drop would be swallowed without a word.
  const button = stage(`<div id="add" style="${BOX};top:0;cursor:pointer">Add</div>${HIDDEN}`, `${guard}add.onclick=()=>f.click()`);
  assert.match(await button.upload({ selector: "#add", filePath: file("note.txt") }), /is in INPUT#f, the field that DIV#add "Add" opens/);
  assert.equal(of(button, "drop"), 0);
  const silent = stage(`<div id="add" style="${BOX};top:0">Add</div>${HIDDEN}`, `${guard}add.onclick=()=>f.click()`);
  assert.match(await silent.upload({ selector: "#add", filePath: file("note.txt") }), /is in INPUT#f, the field that DIV#add "Add" opens/);
});

// ---------- what became of it ----------

test("a field that the page has emptied is told as that, with what the page shows, and nothing is done twice", async () => {
  const reads = (then) => stage(FIELD + '<div id="list"></div>', `f.onchange=()=>{const [file]=f.files;f.value="";${then}}`);
  const shown = reads("const img=document.createElement('img');img.src='blob:https://example.com/1';list.append(img)");
  assert.equal(await shown.upload({ selector: "#f", filePath: file("a.png") }), "Uploaded: a.png (5 bytes) went into INPUT#f, and the page has emptied the field again. The page shows 1 picture more than before.");
  assert.equal(await reads("list.append(file.name)").upload({ selector: "#f", filePath: file("a.png") }), "Uploaded: a.png (5 bytes) went into INPUT#f, and the page has emptied the field again. The page shows its name now.");
  const silent = reads("");
  assert.match(await silent.upload({ selector: "#f", filePath: file("a.png") }), /the page has emptied the field again\. Most pages do that once they have read a file, and some when they refuse one: safari_snapshot shows which\.$/);
  assert.equal(of(silent, "change"), 1);
  const picky = stage(FIELD.replace("<input", '<input accept=".pdf"'), 'f.onchange=()=>{f.value=""}');
  assert.match(await picky.upload({ selector: "#f", filePath: file("a.png") }), /The field asks for \.pdf, and this file is something else, so it was most likely refused/);
});

test("the file that a field held before, and one of another kind than it asks for, are named", async () => {
  const page = stage(FIELD.replace("<input", '<input accept="image/*"'));
  await page.upload({ selector: "#f", filePath: file("a.png") });
  assert.equal(await page.upload({ selector: "#f", filePath: file("b.txt") }),
    "Uploaded: b.txt (5 bytes) is in INPUT#f (verified 1 file(s)). It took the place of a.png. The field asks for image/*, and this file is something else: look whether the page took it.");
});

test("a picture that the field does not take goes as one that it takes, under its own name", async () => {
  const made = [];
  const sips = async (command, args) => {
    assert.equal(command, "sips");
    const [format, from, to] = [args[2], args[3], args[5]];
    if (from.includes("broken")) throw new Error("not a picture");
    made.push(format, to);
    copyFileSync(from, to);
    return { stdout: "" };
  };
  const world = { promisify: () => sips, unlink: async (path) => { rmSync(path); } };
  const cases = [
    ["logo.webp", ".png,.jpg", "logo.png", "image/png"], ["logo.webp", "image/jpeg", "logo.jpg", "image/jpeg"], ["holiday.heic", ".png,.jpg", "holiday.jpg", "image/jpeg"],
    ["logo.webp", "image/*", "logo.webp", "image/webp"], ["broken.webp", ".png", "broken.webp", "image/webp"], ["logo.webp", ".pdf", "logo.webp", "image/webp"],
  ];
  for (const [name, accept, becomes, type] of cases) {
    const page = stage(FIELD.replace("<input", `<input accept="${accept}"`), "", world);
    const said = await page.upload({ selector: "#f", filePath: file(name) });
    const [got] = page.$("f").files;
    assert.deepEqual([got.name, got.type], [becomes, type], `${name} for ${accept}`);
    assert.equal(said.includes(`(5 bytes, made from ${name}, which the field does not take)`), becomes !== name, said);
  }
  assert.ok(made.length === 6 && made.filter((path) => path.startsWith("/")).every((path) => !existsSync(path)), "what was made for it stayed on the disk");
});

test("with verifyPreview an upload that shows no picture is an error, and the Mac's own window comes only then", async () => {
  const shows = (after) => `f.onchange=()=>{f.value="";setTimeout(()=>{const img=document.createElement("img");img.src="blob:x";document.body.append(img)},${after})}`;
  const unlocked = "async function isScreenLocked() { return false; }\nasync function saveFrontmostApp() { return 'com.apple.Mail'; }";
  // Behind a locked screen a site takes its time, and is given it.
  assert.match(await stage(FIELD, shows(12000), { replaced: unlocked.replace("false", "true") }).upload({ selector: "#f", filePath: file("a.png"), verifyPreview: true }), /The page shows a preview of it\.$/);
  const ghost = stage(FIELD, "", { replaced: unlocked });
  await assert.rejects(ghost.upload({ selector: "#f", filePath: file("a.png"), verifyPreview: true }),
    /^Error: safari_upload_file: NO PREVIEW\. a\.png \(5 bytes\) is in INPUT#f \(verified 1 file\(s\)\)\. The page has shown no picture of it, so it may publish without it\. The Mac's own file window could not be used instead: the native file dialog needs Safari in front/);
  const alone = { replaced: unlocked, needsMacPermission: (what) => { throw new Error(`EXTENSION_ONLY: ${what} needs a permission`); } };
  await assert.rejects(stage(FIELD, "", alone).upload({ selector: "#f", filePath: file("a.png"), verifyPreview: true }), /NO PREVIEW\. .* EXTENSION_ONLY: Choosing the file in the Mac's own window needs a permission$/);
  assert.doesNotMatch(await stage(FIELD).upload({ selector: "#f", filePath: file("a.png") }), /preview/i, "nobody asked for it");
});

test("a page that came after the call gets nothing, and the answer says that the page changed", async () => {
  // A script whose answer gets lost on the way to another page is started again there.
  for (const [html, selector] of [[FIELD, "#f"], [ZONE, "#zone"]]) {
    const next = stage(html, html === ZONE ? TAKES : "");
    const { run } = next;
    Object.defineProperty(next.window.performance, "timeOrigin", { value: Date.now() + 1000 });
    for (const script of [placeJS(selector, { name: "a.png", type: "image/png" })]) assert.equal(await run(script), '{"gone":true}');
    await assert.rejects(next.upload({ selector, filePath: file("a.png") }), /the page changed to another one before it had the file, so nothing was uploaded\. Look at the page, and call again once it has settled\./);
    assert.equal(next.heard.length, 0);
  }
  const leaves = stage(ZONE, TAKES);
  const look = leaves.window.eval;
  leaves.window.eval = (code) => { const said = look.call(leaves.window, code); if (code.includes("placeForFile")) return said.then((facts) => { leaves.$("zone").remove(); return facts; }); return said; };
  await assert.rejects(leaves.upload({ selector: "#zone", filePath: file("a.png") }), /nothing was uploaded\. The page took its place for files away in the meantime\. Take a new safari_snapshot and call again\./);
});

test("beside the page's own scripts nobody can see who looked at a file, and that is said", async () => {
  const page = stage(ZONE, 'window.browser={runtime:{id:"x"}};zone.addEventListener("dragover",(e)=>e.preventDefault())');
  assert.match(await page.upload({ selector: "#zone", filePath: file("a.png") }), /was dropped on DIV#zone .*The page has not said that it took the file and shows nothing of it so far\. Look with safari_snapshot before you give it again, or it may be there twice\./);
});

// ---------- a paste ----------

const EDITOR = `<div id="ed" contenteditable="true" tabindex="0" style="${BOX};top:0"><p>Text</p></div>`;
const FOCUS = 'Object.defineProperty(HTMLElement.prototype,"isContentEditable",{get(){return Boolean(this.closest("[contenteditable]"))}});ed.focus();';

test("a picture is pasted once, also into an editor that would take a drop as well", async () => {
  // Neither listener says with preventDefault that it took the picture: many do not.
  const page = stage(EDITOR, `${FOCUS}window.got=[];ed.addEventListener("paste",(e)=>{got.push("paste "+e.clipboardData.files[0].type);ed.append("[picture]")});ed.addEventListener("dragover",(e)=>e.preventDefault());ed.addEventListener("drop",()=>{got.push("drop")})`);
  assert.equal(await page.paste({ filePath: file("shot.png") }), 'Pasted shot.png (5 bytes) into DIV#ed "Text". The text there has changed.');
  assert.deepEqual([...page.window.got], ["paste image/png"]);
  assert.equal(of(page, "drop") + of(page, "dragover"), 0);

  const quiet = stage(EDITOR, `${FOCUS}ed.addEventListener("paste",(e)=>{window.got=e.clipboardData.items[0].getAsFile()})`);
  assert.match(await quiet.paste({ filePath: file("shot.png") }), /The page has not said that it took the picture and shows nothing of it so far\. Look with safari_snapshot before you give it again, or it may be there twice\.$/);
  assert.deepEqual([quiet.window.got.name, of(quiet, "paste"), of(quiet, "drop")], ["shot.png", 1, 0]);
});

test("an editor that looks at no pasted file gets a drop, where it takes one", async () => {
  const drops = stage(EDITOR, `${FOCUS}ed.addEventListener("dragover",(e)=>e.preventDefault());ed.addEventListener("drop",(e)=>{e.preventDefault();window.got=e.dataTransfer.files;const img=document.createElement("img");img.src="blob:x";ed.append(img)})`);
  assert.equal(await drops.paste({ filePath: file("shot.png") }), 'Dropped shot.png (5 bytes) on DIV#ed "Text", which takes a dropped file and no pasted one. The page shows 1 picture more than before.');
  assert.equal(drops.window.got.length, 1);
  const letters = stage(EDITOR, `${FOCUS}ed.addEventListener("paste",(e)=>{e.preventDefault();ed.append(e.clipboardData.getData("text/plain"))})`);
  await assert.rejects(letters.paste({ filePath: file("shot.png") }), /nothing was pasted\. DIV#ed "Text" takes no picture, neither pasted nor dropped\. If the page has a button for pictures, give the file to that with safari_upload_file\./);
  assert.equal(of(letters, "drop"), 0);
});

test("with the focus nowhere nothing is pasted, and nothing dropped on what happens to lie there", async () => {
  const page = stage(EDITOR + ZONE, TAKES);
  await assert.rejects(page.paste({ filePath: file("shot.png") }), { message: "safari_paste_image: nothing was pasted. Nothing on the page has the focus. Click into the editor first, then call again." });
  assert.deepEqual([page.window.got, of(page, "drop"), of(page, "dragover")], [undefined, 0, 0]);
  const listens = stage("<main>Paste a picture anywhere</main>", 'document.addEventListener("paste",(e)=>{e.preventDefault();window.got=e.clipboardData.files})');
  assert.match(await listens.paste({ filePath: file("shot.png") }), /^Pasted shot\.png \(5 bytes\) into the page, where nothing has the focus\. The page took it/);
  assert.equal(listens.window.got.length, 1);
});

// ---------- the field that lies over the page for one real click ----------

test("a field that is laid over the page goes back with the click, after a while by itself, and when it is told to", async () => {
  const laid = async (html = HIDDEN, script = "", selector = "#f") => {
    const page = stage(html, script);
    await page.run(placeJS(selector, { name: "a.png", type: "image/png" }));
    const field = page.document.getElementById("f") || page.window.f, before = field.getAttribute("style"); // jsdom does not always know the id as window.f
    // The page's clock stands still, and goes on only when it is told to.
    const waits = new Map();
    page.window.setTimeout = (work, ms = 0) => { waits.set(waits.size + 1, { work, ms }); return waits.size; };
    page.window.clearTimeout = (id) => { waits.get(id).ms = Infinity; };
    const pass = (ms) => { for (const wait of waits.values()) if ((wait.ms -= ms) <= 0) { wait.ms = Infinity; wait.work(); } };
    const at = JSON.parse(await page.run(LAY_JS));
    return { page, at, before, pass, over: () => field.style.position === "fixed", field };
  };

  const clicked = await laid();
  assert.ok(clicked.over() && clicked.page.document.elementFromPoint(clicked.at.x, clicked.at.y) === clicked.field, "the click would miss it");
  clicked.field.click();
  clicked.pass(0);
  assert.equal(clicked.field.getAttribute("style"), clicked.before, "it lies over the page after the click");

  // Nobody can ask the page during a pause: it gives the field back by itself.
  const left = await laid('<input type="file" id="f">');
  left.pass(5000);
  assert.equal(left.over(), true, "too early for a click");
  left.pass(1000);
  assert.deepEqual([left.over(), left.field.hasAttribute("style")], [false, false]);

  const lifted = await laid();
  lifted.field.files = [{ name: "a.png" }];
  lifted.field.dispatchEvent(new lifted.page.window.Event("input"));
  lifted.field.files = [];
  assert.deepEqual([JSON.parse(await lifted.page.run(LIFT_JS)), lifted.over()], [{ took: 1, holds: 0 }, false], "a page that empties its field had the file all the same");
  assert.deepEqual(JSON.parse(await lifted.page.run(LIFT_JS)), { took: 1, holds: 0 }, "asked twice");

  // A field that the page made for the press alone lies on the page only as long.
  const made = await laid(`<button id="go" style="${BOX};top:0">Add</button>`, "go.onclick=()=>{window.f=document.createElement('input');f.type='file';f.click()}", "#go");
  assert.equal(made.field.isConnected, true);
  await made.page.run(LIFT_JS);
  assert.equal(made.field.isConnected, false);

  const covered = await laid(`${HIDDEN}<div style="position:absolute;left:0;top:0;width:1000px;height:700px"></div>`);
  assert.deepEqual([covered.at, covered.over()], [{ covered: true }, false], "the click would go to something else");
});

test("the words for a file that came through the Mac's own window", () => {
  const place = { how: "itself", on: "INPUT#f", field: "INPUT#f", accept: "", had: [] };
  assert.equal(toldUpload({ took: 1, holds: 1, native: true }, place, { name: "a.png", type: "image/png", bytes: 2048 }), "Uploaded: a.png (2 KB) is in INPUT#f (verified 1 file(s)). It was chosen in the Mac's own file window.");
  assert.equal(withoutPlace({ ...place, off: false }, "#f"), null);
});
