#!/usr/bin/env node
/**
 * What a page hears of the focus when a click or a fill moves it, in each of the ways into a page (extension/hand.js).
 *
 * Measured in WebKit on 2026-12-23. A person's press in the tab in front: "blur" and "focusout" on the field that is left,
 * then "focus" and "focusin" on the next. In a tab behind others, where agents work, a script that moves the focus gives
 * "focusout" and "focusin" alone. A form that checked its e-mail field when it was left kept its button off, and a title
 * that is saved when it is left was never saved. A person's press on plain words, on an icon or on a button that is
 * switched off leaves the field too; the agent's did not.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { handLab, inEveryWay, WAYS } from "./hand-lab.mjs";

const HEARD = ["focus", "focusin", "input", "change", "blur", "focusout"];
const FORM = `<input id="mail"><input id="city"><p id="words">Your address</p><button id="go"><span id="icon">&gt;</span></button>
  <div id="dialog" tabindex="-1"><b id="title">Address</b></div><label id="label" for="city">City</label>`;
const LEFT = ["blur #mail", "focusout #mail"], CAME = (id) => [`focus #${id}`, `focusin #${id}`];
/** Puts the focus into the first field, as the way does it. */
const enter = (lab, way) => (way === "AppleScript" ? lab.run("click", { selector: "#mail" }) : lab.run("fill", { selector: "#mail", value: "dana@example.org" }));

for (const where of ["behind another tab", "in front"]) {
  test(`a field that is left hears it once, and as from a person's press: ${where}`, () => inEveryWay(FORM, async (lab, way) => {
    if (where !== "in front") lab.behind();
    lab.hears("#mail, #city, #go, #dialog", ...HEARD);
    await enter(lab, way);
    await lab.run("click", { selector: "#city" });
    const written = way === "AppleScript" ? [] : ["input #mail", "change #mail"];
    assert.deepEqual(lab.seen, [...CAME("mail"), ...written, ...LEFT, ...CAME("city")]);

    // Plain words take no focus, so the field is left for nothing. An icon belongs to its button, words in a dialog to it.
    for (const [at, came] of [["#words", []], ["#icon", CAME("go")], ["#title", CAME("dialog")], ["#label", CAME("city")]]) {
      await enter(lab, way);
      lab.seen.length = 0;
      await lab.run("click", { selector: at });
      if (at !== "#label") assert.deepEqual(lab.seen, [...LEFT, ...came], at); // jsdom gives a label's field no focus
      else assert.deepEqual(lab.seen, LEFT, at);
    }
  }));

  test(`a field that keeps the focus is not told that it was left: ${where}`, () => inEveryWay(FORM, async (lab, way) => {
    if (where !== "in front") lab.behind();
    lab.hears("#mail", "blur", "focusout");
    await enter(lab, way);
    await enter(lab, way);
    await lab.run("click", { selector: "#mail" });
    assert.deepEqual(lab.seen, []);
  }));
}

test("one press on a button that is switched off until the field is left", () => inEveryWay(
  '<input id="mail"><button id="go" disabled>Continue</button><button id="never" disabled>Never</button>',
  async (lab, way) => {
    lab.behind();
    lab.$("#mail").addEventListener("blur", () => { lab.$("#go").disabled = false; });
    lab.hears("button", "click");
    await enter(lab, way);
    assert.match(await lab.run("click", { selector: "#never" }), /^Element is DISABLED/);
    lab.$("#go").disabled = true;
    await enter(lab, way);
    assert.match(await lab.run("click", { selector: "#go" }), /^(?:Clicked|Scheduled)/);
    assert.deepEqual(lab.seen, ["click #go"]);
  }, WAYS.filter((way) => way !== "AppleScript")));

test("what another tool has told of a field is not told again, until the field changes", async () => {
  const lab = handLab("the bridge", FORM);
  try {
    lab.behind();
    lab.hears("#mail", "blur");
    const mail = lab.$("#mail"), { Event } = lab.window;
    await lab.run("fill", { selector: "#city", value: "Haifa" });
    // As safari_fill_form writes a field.
    const write = () => { mail.focus(); for (const type of ["input", "change", "blur"]) mail.dispatchEvent(new Event(type, { bubbles: true })); };
    write();
    lab.$("#city").focus();
    assert.deepEqual(lab.seen, ["blur #mail"]);
    write();
    mail.dispatchEvent(new Event("input", { bubbles: true }));
    lab.$("#city").focus();
    assert.deepEqual(lab.seen, ["blur #mail", "blur #mail", "blur #mail"]);
  } finally { lab.close(); }
});

// The "Bold" of an editor cancels "mousedown", so that the text stays selected, and the menus of many sites open at
// "pointerdown" and cancel it, so that the focus stays in the menu. A click took the focus all the same: the text lost its
// selection, and the menu closed again. Measured in WebKit: after a cancelled "pointerdown" a person's press sends
// "pointerup" and "click", and neither "mousedown" nor "mouseup".
test("a press that the page has cancelled leaves the focus where it is", () => inEveryWay(
  '<input id="mail"><button id="bold"><b id="icon">B</b></button><button id="menu">Edit</button><div id="item" tabindex="-1">Copy</div>',
  async (lab, way) => {
    lab.behind();
    const { $ } = lab;
    lab.hears("#mail", "blur", "focusout");
    lab.hears("#bold, #menu", "pointerdown", "mousedown", "focus", "focusin", "pointerup", "mouseup", "click");
    $("#bold").addEventListener("mousedown", (event) => event.preventDefault());
    $("#menu").addEventListener("pointerdown", (event) => { event.preventDefault(); $("#item").focus(); });
    await enter(lab, way);
    await lab.run("click", { selector: "#bold" });
    const focused = () => $("#mail").getRootNode().activeElement.id;
    assert.equal(focused(), "mail");
    assert.deepEqual(lab.seen.splice(0), ["pointerdown #bold", "mousedown #bold", "pointerup #bold", "mouseup #bold", "click #bold"]);
    await lab.run("click", { selector: "#menu" });
    assert.equal(focused(), "item");
    assert.deepEqual(lab.seen, ["pointerdown #menu", ...LEFT, "pointerup #menu", "click #menu"]);
  }));

// After a script has moved the focus, Safari has let go of what was selected in the editor, and after a press it has not.
test("what is selected in an editor stays so when a button beside it is pressed", async () => {
  for (const way of ["the bridge", "AppleScript"]) {
    const lab = handLab(way, '<div id="text" contenteditable>Hello dear world</div><button id="bold">B</button><input id="field">');
    try {
      const text = lab.$("#text"), selection = lab.window.getSelection();
      Object.defineProperty(text, "isContentEditable", { value: true });
      const { focus } = lab.window.HTMLElement.prototype;
      lab.$("#bold").focus = function () { focus.call(this); selection.removeAllRanges(); };
      text.focus();
      selection.setBaseAndExtent(text.firstChild, 6, text.firstChild, 10);
      lab.$("#bold").addEventListener("click", () => lab.seen.push(selection.rangeCount && `${selection.anchorOffset} ${selection}`));
      await lab.run("click", { selector: "#bold" });
      assert.deepEqual(lab.seen.splice(0), ["6 dear"], way);

      // Set in the tab in front, a caret gives the editor its focus back, and a page that closes on "blur" opens again.
      for (const [where, caret] of [["in front", 0], ["behind", "16 "]]) {
        text.focus();
        selection.setBaseAndExtent(text.firstChild, 16, text.firstChild, 16);
        if (where === "behind") lab.behind();
        await lab.run("click", { selector: "#bold" });
        assert.deepEqual(lab.seen.splice(0), [caret], `${way}, ${where}`);
      }
    } finally { lab.close(); }
  }
});

// The words that say what goes into an editor lie over it and let a press through, or they lie under it. Pressed by its
// words, "Write a post" told the editor that it was left, and a window that writes a post closes on that.
test("a press on words lands on the editor over them or behind them, and gives it the focus", () => inEveryWay(
  `<input id="mail"><span id="under" data-box="14 504 60 20">Your city</span><input id="city" data-box="10 500 200 30">
   <span id="over" style="pointer-events: none" data-box="14 504 60 20">Your city</span>
   <button id="go" data-box="10 600 90 20">Go</button><div id="banner" data-box="0 590 900 60">Cookies</div>
   <input id="hidden" type="checkbox" style="display: none"><button id="corner" data-box="0 0 9 9">Home</button>`,
  async (lab, way) => {
    lab.behind();
    lab.hears("#mail, #city, #go, #corner", "blur", "focus");
    for (const words of way === "AppleScript" ? ["#under"] : ["#over", "#under"]) { // it presses nothing that lets a press through
      await enter(lab, way);
      lab.seen.length = 0;
      for (const again of [1, 2]) {
        await lab.run("click", { selector: words });
        assert.deepEqual(lab.seen, ["blur #mail", "focus #city"], `${words}, press ${again}`);
      }
    }
    if (way === "AppleScript") return;
    // A button under a banner has the focus after the agent's press, as before, and keeps it at the next.
    lab.seen.length = 0;
    for (const _again of [1, 2]) await lab.run("click", { selector: "#go" });
    assert.deepEqual(lab.seen, ["blur #city", "focus #go"]);
    // A box that is not drawn lies nowhere, and what stands in the corner of the page is not pressed for it.
    await lab.run("fill", { selector: "#hidden", value: "true" });
    assert.equal(lab.$("#hidden").checked, true);
    assert.deepEqual(lab.seen, ["blur #city", "focus #go", "blur #go"]);
  }));

test("a closed web component hears of the focus once, and so does the page around it", async () => {
  const lab = handLab("a closed shadow root", '<input id="mail"><input id="city">');
  try {
    lab.behind();
    const page = lab.window.document, box = page.querySelector("sealed-box");
    page.body.insertAdjacentHTML("beforeend", '<input id="out">');
    lab.hears("input", "blur", "focus");
    for (const type of ["blur", "focus"]) box.addEventListener(type, () => lab.seen.push(`${type} around`));
    for (const [selector, ...told] of [["#mail", "focus #mail", "focus around"], ["#city", "blur #mail", "focus #city"], ["#out", "blur #city", "blur around"]]) {
      lab.seen.length = 0;
      await lab.run("fill", { selector, value: "x" });
      assert.deepEqual(lab.seen.sort(), told, selector);
    }
  } finally { lab.close(); }
});
