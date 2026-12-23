// On a locked screen the native tools do the same thing with page events instead of failing
// (index.js _nativeOrPageEvents), and refuse before anything visible happens (safari.js).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const INDEX = readFileSync(new URL("../index.js", import.meta.url), "utf8");
const SAFARI = readFileSync(new URL("../safari.js", import.meta.url), "utf8");

function body(src, name) {
  const start = src.indexOf(`function ${name}(`);
  assert.ok(start >= 0, `${name} not found`);
  return src.slice(start, src.indexOf("\n}\n", start) + 2);
}

const textResult = (r) => ({ content: [{ type: "text", text: typeof r === "string" ? r : JSON.stringify(r) }] });
const nativeOrPageEvents = new Function("textResult",
  `${body(INDEX, "_nativeOrPageEvents").replace(/^function/, "async function")}\nreturn _nativeOrPageEvents;`)(textResult);
const locked = () => { throw new Error("SCREEN_LOCKED: the Mac's screen is locked"); };

test("unlocked: the native result, page events never run", async () => {
  let page = 0;
  const out = await nativeOrPageEvents({}, async () => "Native clicked", () => { page++; return "x"; });
  assert.equal(out.content[0].text, "Native clicked");
  assert.equal(page, 0);
});

test("locked: page events do it, and the result says so", async () => {
  const out = await nativeOrPageEvents({}, locked, async () => "Clicked: button");
  assert.match(out.content[0].text, /^Clicked: button\n\[Screen locked: done with page events \(isTrusted=false\)/);
});

test("locked with requireTrusted: the SCREEN_LOCKED refusal stands", async () => {
  let page = 0;
  await assert.rejects(nativeOrPageEvents({ requireTrusted: true }, locked, () => { page++; }), /^Error: SCREEN_LOCKED/);
  assert.equal(page, 0);
});

test("a clipboard that was left alone: page events do it as well, and the result says why", async () => {
  const kept = () => { throw new Error("CLIPBOARD_KEPT: nothing was done. The clipboard holds more than 20 MB"); };
  const out = await nativeOrPageEvents({}, kept, async () => "Typed 3 chars");
  assert.match(out.content[0].text,
    /^Typed 3 chars\n\[What is on the clipboard could not be put back, so it was left alone: done with page events \(isTrusted=false\), not native input\./);
  await assert.rejects(nativeOrPageEvents({ requireTrusted: true }, kept, assert.fail), /^Error: CLIPBOARD_KEPT/);
});

test("any other failure is the native tool's own error, not a fallback", async () => {
  let page = 0;
  await assert.rejects(nativeOrPageEvents({}, () => { throw new Error("Element not found: #x"); }, () => { page++; }), /Element not found/);
  assert.equal(page, 0);
});

test("all four native tools fall back through _nativeOrPageEvents and offer requireTrusted", () => {
  for (const name of ["safari_native_click", "safari_native_hover", "safari_native_keyboard", "safari_native_type"]) {
    const start = INDEX.indexOf(`"${name}",`);
    const end = INDEX.indexOf("\nserver.tool(", start + 1);
    const tool = INDEX.slice(start, end < 0 ? undefined : end);
    assert.match(tool, /_nativeOrPageEvents\(args,/, name);
    assert.match(tool, /requireTrusted:/, name);
  }
});

test("each native entry point refuses a locked screen before it touches the page or the clipboard", () => {
  for (const name of ["nativeClick", "nativeHover", "nativeKeyboard", "nativeType"]) {
    const fn = body(SAFARI, name);
    const gate = fn.indexOf("await assertScreenUnlocked()");
    assert.ok(gate >= 0, `${name} has no lock gate`);
    for (const later of ["ensureHelpers(", "_withTargetTabFronted(", "runJS("]) {
      const at = fn.indexOf(later);
      if (at >= 0) assert.ok(gate < at, `${name} calls ${later} before the lock gate`);
    }
  }
  const paste = body(SAFARI, "_nativeTypeViaClipboard");
  assert.ok(paste.indexOf("await assertScreenUnlocked()") < paste.indexOf("_pasteText("),
    "the paste path puts text on the clipboard before the lock gate");
});
