#!/usr/bin/env node
/**
 * A native list is chosen from by the value an option sends, by the words it shows, or by whole
 * words that only one option has. What the list does not have leaves it as it was.
 *
 * Before: safari_select_option set an unknown value, which empties a list, and answered
 * `Selected:  (index -1)`; it took "10" for "100" when only "10" was there. safari_fill and
 * safari_fill_form knew only the value ("IL"), so the words the page shows ("Israel") emptied the
 * list, and both reported it as filled. Without the extension safari_fill_form also wrote "don\'t"
 * for "don't" and a visible \n for a line break.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";
import { chooseOption, PAGE_CHOOSE_JS } from "../choose-option.js";
import { escJsSingleQuote } from "../injected-escape.js";

const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");
const BACKGROUND = read("../extension/background.js");
const COMMAND_CONTENT = read("../extension/command-content.js");
const SAFARI = read("../safari.js");

const PAGE = `<!doctype html><body>
<select id="land"><option value="">Choose a country</option><option value="IL">Israel</option><option value="US">United States</option><option value="UM">United States Minor Outlying Islands</option><option value="GB">United Kingdom</option></select>
<select id="hour"><option>09:00</option><option disabled>10:00</option><option>10:30</option><option>11:00</option></select>
<select id="dose"><option>10</option><option>20</option><option>500</option></select>
<select id="size"><option value="a">1 employee</option><option value="b">\u200F2\u200F \u2013 \u200F10\u200F employees</option><option value="c">11 - 50 employees</option></select>
<select id="day"><optgroup label="This week" disabled><option>Sunday</option></optgroup><optgroup label="Next week"><option>Monday</option><option>Friday</option></optgroup></select>
<select id="shut" disabled><option>One</option><option>Two</option></select>
<select id="many">${Array.from({ length: 90 }, (_, i) => `<option>${"ABC"[i % 3]}-city ${i}</option>`).join("")}</select>
<div id="fake" role="listbox">Pick</div>
<input id="name"><textarea id="note"></textarea><input id="agree" type="checkbox">
</body>`;

function page(html = PAGE) {
  const { window } = new JSDOM(html, { runScripts: "outside-only", url: "https://example.com/" });
  window.heard = [];
  for (const type of ["input", "change"]) {
    window.document.addEventListener(type, (e) => window.heard.push(`${type} ${e.target.id}`));
  }
  window.document.execCommand = () => true;
  return window;
}

const choose = (id, wanted, window = page()) => {
  const list = window.document.getElementById(id);
  const before = list.selectedIndex;
  const said = window.eval(`${PAGE_CHOOSE_JS}__mcpChooseOption`)(list, wanted);
  return { said, now: list.value, words: list.selectedOptions?.[0]?.text, moved: list.selectedIndex !== before, heard: window.heard };
};

test("an option is found by its value and by the words it shows", () => {
  assert.deepEqual(choose("land", "IL"), { said: 'Selected: "Israel" (value IL, index 1)', now: "IL", words: "Israel", moved: true, heard: ["input land", "change land"] });
  assert.equal(choose("land", "israel ").now, "IL", "case and spaces do not matter");
  assert.equal(choose("land", "United States").now, "US", "the exact words come before longer ones");
  assert.equal(choose("land", "").now, "", "a list can be put back on its first line");
});

test("whole words that only one option has are enough", () => {
  assert.equal(choose("size", "2-10").now, "b", "direction marks and another dash are not asked for");
  assert.equal(choose("land", "Kingdom").now, "GB");
  assert.equal(choose("land", "Israel (+972)").now, "IL");
  assert.equal(choose("day", "Friday at 10").words, "Friday");
});

test("a number is not taken for another one that begins with it", () => {
  for (const [wanted, id] of [["100", "dose"], ["5", "dose"], ["1", "dose"]]) {
    const { said, moved, heard } = choose(id, wanted);
    assert.equal(said, `Nothing was chosen: this list has no "${wanted}". It has: 10 | 20 | 500`);
    assert.equal(moved, false);
    assert.deepEqual(heard, [], "the page is told nothing");
  }
});

test("words that fit several options choose none of them, and the reply names those", () => {
  const { said, moved } = choose("land", "United");
  assert.equal(said, 'Nothing was chosen: "United" fits more than one option: United States | United States Minor Outlying Islands | United Kingdom');
  assert.equal(moved, false);
});

test("what a person cannot choose is not chosen", () => {
  assert.equal(choose("hour", "10:00").said, 'Nothing was chosen: "10:00" is disabled. The list has: 09:00 | 10:00 (disabled) | 10:30 | 11:00');
  assert.match(choose("day", "Sunday").said, /"Sunday" is disabled/);
  assert.equal(choose("shut", "Two").said, "Nothing was chosen: this list is disabled");
  assert.equal(choose("fake", "Pick").said, "Nothing was chosen: this is no native list but a DIV. Click it, then click the option");
});

test("a long list answers with what is alike, and says how many there are", () => {
  const { said } = choose("many", "Berlin");
  assert.match(said, /^Nothing was chosen: this list has no "Berlin"\. It has: B-city 1 \| B-city 4 \|/);
  assert.doesNotMatch(said, /[AC]-city/);
  assert.match(said, /\(90 options in all\)$/);
  assert.match(choose("many", "Xanten").said, /A-city 0 \| B-city 1 .* \| and 50 more$/, "nothing alike: the first ones");
});

test("a form in a dialog is not told that the field was left", () => {
  const window = page('<div role="dialog"><select id="in"><option>One</option><option>Two</option></select></div><select id="out"><option>One</option><option>Two</option></select>');
  const told = [];
  // A real change of focus sends a FocusEvent; what the function sends is a plain Event.
  window.document.addEventListener("focusout", (e) => { if (!(e instanceof window.FocusEvent)) told.push(e.target.id); });
  assert.match(choose("in", "Two", window).said, /^Selected/);
  assert.match(choose("out", "Two", window).said, /^Selected/);
  assert.deepEqual(told, ["out"]);
});

// ---------- the extension ----------

const flat = (source) => source.replace(/\s+/g, " ").trim();
function fnSource(source, name) {
  const at = source.search(new RegExp(`^(?:export )?(?:async )?function ${name}\\(`, "m"));
  assert.ok(at >= 0, `${name} is there`);
  return source.slice(at, source.indexOf("\n}\n", at) + 2).replace(/^export /, "");
}

test("the extension chooses by the same rule", () => {
  assert.ok(flat(fnSource(BACKGROUND, "_chooseInList")).includes(flat(chooseOption.toString())),
    "the function in background.js and the one in choose-option.js are the same");
});

function commandCase(name) {
  const start = BACKGROUND.indexOf(`case "${name}": `);
  return BACKGROUND.slice(start, BACKGROUND.indexOf("\n    // --- ", start));
}

// The command as background.js has it, with the bridge of command-content.js and a frame.
function extension({ html = PAGE, frame = null, bridge = true } = {}) {
  const top = page(html);
  const frames = [top, ...(frame ? [page(frame)] : [])];
  const inPage = (window, func, args) => window.eval(`(${func})`)(...JSON.parse(JSON.stringify(args.map((a) => a ?? null))));
  const claimed = [];
  const deps = {
    execInTab: async (func, args) => inPage(top, func, args),
    execInFirstMatchingFrameMutating: async (probe, probeArgs, func, args) => {
      const match = frames.find((window) => inPage(window, probe, probeArgs));
      return match ? inPage(match, func, args) : null;
    },
    sendContentCommand: async (_tab, _type, payload) => {
      if (!bridge) return { ok: false, list: true };
      const handle = top.eval(`(() => { ${["cssString", "claimCommand", "safeDispatch", "handleFill"].map((n) => fnSource(COMMAND_CONTENT, n)).join("\n")}\nreturn handleFill; })()`);
      const reply = handle(payload);
      if (reply.ok) claimed.push(reply.result);
      return reply;
    },
    chooseInTab: null, _chooseInList: null, console,
  };
  const body = `${fnSource(BACKGROUND, "_chooseInList")}\n${fnSource(BACKGROUND, "chooseInTab")}
    return async (type, payload) => { const tabId = 1; switch (type) { ${["select_option", "fill_form"].map(commandCase).join("\n")}
    ${BACKGROUND.slice(BACKGROUND.indexOf('case "fill": {'), BACKGROUND.indexOf('case "type_text": {'))} } };`;
  const names = Object.keys(deps).filter((n) => deps[n]);
  return { top, frames, run: new Function(...names, body)(...names.map((n) => deps[n])) };
}

test("safari_select_option leaves a list alone when it has no such option", async () => {
  const { top, run } = extension();
  const list = top.document.getElementById("land");
  list.selectedIndex = 3;
  assert.match(await run("select_option", { selector: "#land", value: "Atlantis" }), /^Nothing was chosen: this list has no "Atlantis"\. It has: Choose a country \| Israel/);
  assert.equal(list.selectedIndex, 3);
  assert.equal(await run("select_option", { selector: "#land", value: "Israel" }), 'Selected: "Israel" (value IL, index 1)');
  assert.match(await run("select_option", { selector: "#none", value: "Israel" }), /^Element not found: #none/);
});

test("safari_fill chooses in a list by its words", async () => {
  for (const bridge of [true, false]) {
    const { top, run } = extension({ bridge });
    assert.equal(await run("fill", { selector: "#land", value: "Israel" }), 'Selected: "Israel" (value IL, index 1)');
    assert.equal(top.document.getElementById("land").value, "IL");
    assert.match(await run("fill", { selector: "#hour", value: "12:00" }), /^Nothing was chosen/);
    assert.equal(top.document.getElementById("hour").value, "09:00");
  }
});

test("safari_fill_form fills the fields in their order, lists among them", async () => {
  const { top, run } = extension();
  const reply = await run("fill_form", { fields: [
    { selector: "#name", value: "Dana" }, { selector: "#land", value: "Israel" }, { selector: "#nowhere", value: "x" },
    { selector: "#hour", value: "10:00" }, { selector: "#agree", value: "true" }, { selector: "#dose", value: "20" },
  ] });
  assert.deepEqual(reply.split("\n").map((line) => line.split(":")[0]), ["Filled", "Selected", "Not found", "Nothing was chosen", "Checked", "Selected"]);
  assert.deepEqual(["name", "land", "hour", "dose"].map((id) => top.document.getElementById(id).value), ["Dana", "IL", "09:00", "20"]);
  assert.deepEqual(top.heard.filter((e) => e.startsWith("change")), ["change name", "change land", "change agree", "change dose"]);
});

test("a list in a frame is chosen from too", async () => {
  const { frames, run } = extension({ html: "<p>Outside</p>", frame: PAGE });
  assert.equal(await run("select_option", { selector: "#land", value: "Israel" }), 'Selected: "Israel" (value IL, index 1)');
  assert.equal(frames[1].document.getElementById("land").value, "IL");
});

// ---------- without the extension ----------

const runJSIn = (window) => async (js) =>
  window.eval(js.replace(/^\s*\/\/[^\n]*$/gm, "").replace(/\n/g, " ").replace(/\r/g, "").replace(/\t/g, " "));
function safariFn(name, window) {
  const deps = {
    runJS: runJSIn(window), ensureHelpers: async () => {}, escJsSingleQuote, PAGE_CHOOSE_JS,
  };
  window.mcpQuerySelectorDeep = () => null;
  window.mcpFindRef = (ref) => window.document.querySelector(`[data-mcp-ref="${ref}"]`);
  return new Function(...Object.keys(deps), `${fnSource(SAFARI, name)}\nreturn ${name};`)(...Object.values(deps));
}

test("the same without the extension, by selector and by ref", async () => {
  const window = page();
  window.document.getElementById("land").setAttribute("data-mcp-ref", "3_1");
  const selectOption = safariFn("selectOption", window);
  assert.equal(await selectOption({ ref: "3_1", value: "Israel" }), 'Selected: "Israel" (value IL, index 1)');
  assert.match(await selectOption({ selector: "#land", value: "it's \\ here" }), /^Nothing was chosen: this list has no "it's \\ here"/);
  assert.equal(window.document.getElementById("land").value, "IL");
});

test("without the extension safari_fill_form writes what it was given", async () => {
  const window = page();
  const reply = await safariFn("fillForm", window)({ fields: [
    { selector: "[id='name']", value: "don't \\ stop" }, { selector: "#note", value: "one\ntwo \"three\"" }, { selector: "#land", value: "Israel" },
  ] });
  assert.equal(window.document.getElementById("name").value, "don't \\ stop");
  assert.equal(window.document.getElementById("note").value, "one\ntwo \"three\"");
  assert.equal(window.document.getElementById("land").value, "IL");
  assert.deepEqual(reply.split("\n").map((l) => l.split(":")[0]).filter((w) => /^(Filled|Selected|PARTIAL|Not found)$/.test(w)), ["Filled", "Filled", "Selected"]);
});

test("a form is not submitted when one of its fields did not take its value", async () => {
  const window = page();
  let submitted = 0;
  const fillAndSubmit = new Function("fillForm", "_sessionTab", `${fnSource(SAFARI, "fillAndSubmit")}\nreturn fillAndSubmit;`)(
    safariFn("fillForm", window), async () => { submitted++; throw new Error("on to the submit button"); }
  );
  const name = { selector: "#name", value: "Dana" };
  await assert.rejects(fillAndSubmit({ fields: [name, { selector: "#land", value: "Atlantis" }] }), ({ message }) => {
    assert.match(message, /^The form was not submitted, .*:\nFilled: .*\nNothing was chosen: this list has no "Atlantis"\. It has: .*\nThe other fields are filled\./);
    return true;
  });
  await assert.rejects(fillAndSubmit({ fields: [name, { selector: "#nowhere", value: "x" }] }), /^Error: The form was not submitted, .*:\nFilled: .*\nNot found: #nowhere\n/);
  assert.equal(submitted, 0);
  await assert.rejects(fillAndSubmit({ fields: [name, { selector: "#land", value: "Israel" }] }), /on to the submit button/);
  assert.equal(submitted, 1);
});
