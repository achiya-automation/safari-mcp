// Widgets still compare the deprecated keyCode: Angular Material's chip input adds an address
// only on keyCode 13. A synthetic key event reads keyCode 0 unless it is given one, so Enter
// in Google Cloud's "add principals" box added nothing while the reply said "Pressed", and
// the default action then submitted the form without the address.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { JSDOM } from "jsdom";

const BACKGROUND = readFileSync(new URL("../extension/background.js", import.meta.url), "utf8");
const SERVER = readFileSync(new URL("../safari.js", import.meta.url), "utf8");

// Read, not imported: importing safari.js starts its native helper.
function serverFunction(name, deps) {
  const maps = SERVER.slice(SERVER.indexOf("const jsKeyMap = {"), SERVER.indexOf("export function domKeyName("));
  const start = SERVER.search(new RegExp(`^export (?:async )?function ${name}\\(`, "m"));
  assert.ok(maps && start > 0, name);
  const fn = SERVER.slice(start, SERVER.indexOf("\n}\n", start) + 2).replace("export ", "");
  return new Function(...Object.keys(deps), `${maps}\nreturn (${fn});`)(...Object.values(deps));
}
const domKeyName = serverFunction("domKeyName", {});

function fixture() {
  const dom = new JSDOM('<form><input id="contact"><button>Save</button></form>', { runScripts: "outside-only" });
  dom.window.document.execCommand = () => true; // jsdom has none
  const input = dom.window.document.querySelector("input");
  const events = [];
  const chips = [];
  let submissions = 0;
  input.value = "owner@example.com";
  input.focus();
  for (const type of ["keydown", "keypress", "keyup"]) {
    input.addEventListener(type, ({ key, code, keyCode, which }) => events.push({ type, key, code, keyCode, which }));
  }
  // MatChipInput: a separator key code with no modifier turns the text into a chip.
  input.addEventListener("keydown", (event) => {
    if (event.keyCode === 13 && !event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey && input.value) {
      chips.push(input.value);
      input.value = "";
      event.preventDefault();
    }
  });
  input.form.addEventListener("submit", (event) => { submissions++; event.preventDefault(); });
  return { window: dom.window, input, events, chips, submissions: () => submissions };
}

/** The extension's own page function, called as index.js calls it: with the DOM key name. */
function extensionPress(page, key, modifiers = []) {
  const at = BACKGROUND.indexOf('case "press_key": {');
  const begin = BACKGROUND.indexOf("(key, modifiers) => {", at);
  const end = BACKGROUND.indexOf("}, [payload.key, payload.modifiers]", begin);
  assert.ok(at > 0 && begin > at && end > begin);
  return page.window.eval(`(${BACKGROUND.slice(begin, end + 1)})(${JSON.stringify(domKeyName(key))}, ${JSON.stringify(modifiers)})`);
}

/** The AppleScript path: safari.js builds the page script itself. */
function serverPress(page, key) {
  return serverFunction("pressKey", {
    runJS: async (source) => page.window.eval(source),
    escJsSingleQuote: (value) => String(value).replace(/\\/g, "\\\\").replace(/'/g, "\\'"),
  })({ key });
}

for (const [path, press] of [["extension", extensionPress], ["AppleScript", serverPress]]) {
  test(`${path}: Enter turns the text into one chip and does not submit the form`, async () => {
    for (const key of ["enter", "return", "Enter"]) {
      const page = fixture();
      await press(page, key);
      assert.deepEqual(page.chips, ["owner@example.com"], key);
      assert.equal(page.input.value, "");
      assert.equal(page.submissions(), 0);
    }
  });

  test(`${path}: keydown and keyup carry the codes of the real key`, async () => {
    for (const [key, name, code, keyCode] of [
      ["enter", "Enter", "Enter", 13], ["escape", "Escape", "Escape", 27], ["up", "ArrowUp", "ArrowUp", 38],
      ["delete", "Backspace", "Backspace", 8], ["1", "1", "Digit1", 49], ["a", "a", "KeyA", 65],
    ]) {
      const page = fixture();
      await press(page, key);
      const expected = { key: name, code, keyCode, which: keyCode };
      assert.deepEqual(page.events[0], { type: "keydown", ...expected });
      assert.deepEqual(page.events.at(-1), { type: "keyup", ...expected });
    }
  });
}

test("Enter with a modifier makes no chip", () => {
  const page = fixture();
  extensionPress(page, "enter", ["ctrl"]);
  assert.deepEqual(page.chips, []);
  assert.equal(page.input.value, "owner@example.com");
  assert.equal(page.submissions(), 0);
});

// On keypress a browser puts the typed character there, not the key: 97 for "a", 65 for "A".
test("keypress carries the character code", () => {
  for (const [key, charCode] of [["a", 97], ["A", 65], ["1", 49]]) {
    const page = fixture();
    extensionPress(page, key);
    const keypress = page.events.find((event) => event.type === "keypress");
    assert.deepEqual([keypress.keyCode, keypress.which], [charCode, charCode], key);
  }
});
