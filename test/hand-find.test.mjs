#!/usr/bin/env node
/**
 * Which element a click or a fill means, in each of the ways into a page (extension/hand.js).
 *
 * Measured in WebKit on 2026-12-23, beside the press of a person: a page had its cart button twice, once in the shut
 * menu for a telephone, and a click on it was "Element not visible", so a script paid for an empty cart. A form had its
 * e-mail field twice, the fill went into the one nobody sees, and the form was sent without an address. By their words
 * "Sign in" (an <input type=submit>), "Next&nbsp;step" and "Pay<br>now" were not found, and "Pay" pressed "Paynow".
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { handLab, inEveryWay, WAYS } from "./hand-lab.mjs";

const SHOP = `
  <nav style="display:none"><button class="add" id="menuAdd">Add to cart</button><input name="email" id="menuMail"></nav>
  <input type="hidden" name="day" id="sentDay" value="2026-12-25">
  <button class="add" id="add">Add to cart</button>
  <input name="email" id="mail"><input name="day" id="day">
  <p style="visibility:hidden"><button class="gone" id="gone1">Gone</button></p><button class="gone" id="gone2" hidden>Gone</button>
  <input type="hidden" class="note" id="sentNote"><input class="note" id="note" style="display:none">`;

test("of two that a selector means, the one that shows is clicked and filled", () => inEveryWay(SHOP, async (lab, way) => {
  lab.hears(".add", "click");
  assert.match(await lab.run("click", { selector: ".add" }), /^(?:Clicked|Scheduled)/);
  assert.match(await lab.run("click", { text: "Add to cart" }), /^(?:Clicked|Scheduled)/);
  assert.deepEqual(lab.seen, ["click #add", "click #add"]);
  if (way === "AppleScript") return;
  assert.match(await lab.run("fill", { selector: "[name=email]", value: "dana@example.com" }), /^(?:Filled|Scheduled)/);
  await lab.run("fill", { selector: "[name=day]", value: "2026-12-26" });
  assert.deepEqual(["#menuMail", "#mail", "#sentDay", "#day"].map((id) => lab.$(id).value), ["", "dana@example.com", "2026-12-25", "2026-12-26"]);
}));

test("of two that both are hidden, the first is meant, and the answer is the one of ever", () => inEveryWay(SHOP, async (lab, way) => {
  lab.hears(".gone", "click");
  assert.match(await lab.run("click", { selector: ".gone" }), /^Element not visible/);
  assert.deepEqual(lab.seen, []);
  if (way === "AppleScript") return;
  // A page may read a field that it draws by other means. The one of type hidden is nobody's.
  assert.match(await lab.run("fill", { selector: ".note", value: "By the door" }), /^(?:Filled|Scheduled)/);
  assert.deepEqual(["#sentNote", "#note"].map((id) => lab.$(id).value), ["", "By the door"]);
}));

const WORDS = `
  <form onsubmit="return false"><input type="submit" id="signIn" value="Sign in"><input type="button" id="calculate" value="Calculate"><input id="typed" value="Calculate it"></form>
  <button id="next">Next&nbsp;step</button><button id="now">Pay<br>now</button><button id="glued">Paynow</button><button id="pay">
     Pay
  </button>
  <button id="save"><b>Save</b> draft</button><button id="saveAll">Save all</button><button id="saved">Saved</button>
  <span id="shut" aria-label="Close">x</span><a id="mark">\u200fCheck\u2060out</a>`;

test("words are found as they are read, on every kind of button", () => inEveryWay(WORDS, async (lab) => {
  const all = ["#signIn", "#calculate", "#next", "#now", "#glued", "#pay", "#save", "#saveAll", "#saved", "#shut", "#mark"];
  for (const id of all) lab.hears(id, "click");
  for (const [text, id] of [
    ["Sign in", "#signIn"], ["Calculate", "#calculate"], ["Next step", "#next"], ["Pay now", "#now"], ["Paynow", "#glued"],
    ["Pay", "#pay"], ["  Save   draft ", "#save"], ["Save all", "#saveAll"], ["Close", "#shut"], ["Checkout", "#mark"],
  ]) {
    lab.seen.length = 0;
    assert.match(await lab.run("click", { text }), /^(?:Clicked|Scheduled)/, text);
    assert.deepEqual(lab.seen, [`click ${id}`], text);
  }
}));

// "Delete" opened a dialog, and "Delete" once more pressed the button behind it, which no person can reach. A menu that is
// shut can call itself a dialog too, and lies beside the window.
const OVER = `
  <button id="open">Delete</button><button id="out">Log out</button>
  <div aria-modal="true" data-box="-300 0 280 500"><button id="shut" data-box="-290 10 100 20">Log out</button></div>
  <div data-box="0 0 1000 700"><div role="dialog" aria-modal="true" data-box="300 200 300 2000"><button id="yes" data-box="400 290 100 20">Delete</button></div></div>`;

test("of the same words in an open dialog and behind it, the ones in the dialog are meant", () => inEveryWay(OVER, async (lab) => {
  lab.hears("button", "click");
  assert.match(await lab.run("click", { text: "Delete" }), /^(?:Clicked|Scheduled)/);
  assert.match(await lab.run("click", { text: "Log out" }), /^(?:Clicked|Scheduled)/, "what the dialog does not have is looked for on the page");
  assert.deepEqual(lab.seen, ["click #yes", "click #out"]);
}));

// What the styles of a page open under the person's pointer stays shut for a script, whatever it hovers. "Shoes" in such a
// menu was "not found", and the call before this version had pressed it.
const MENU = `<style>#menu li:is(.open, :hover) > b { display: block } #menu li:hover > ul { display: block !important } .row:hover i { visibility: visible !important } button:hover { display: inline-block }</style>
  <ul id="menu"><li>Products<ul style="display: none"><li><a id="shoes" href="#shoes">Shoes</a></li><li><a id="dealsInMenu" href="#deals">Deals</a></li></ul></li></ul><a id="deals" href="#deals">Deals</a>
  <p class="row">report.pdf <i style="visibility: hidden"><button id="share">Share</button></i></p><div style="display: none"><button id="shut">Delete</button></div>`;

test("what only the person's pointer opens can be pressed, after what shows, and what is shut cannot", () => inEveryWay(MENU, async (lab) => {
  lab.hears("a, button", "click");
  for (const text of ["Shoes", "Deals", "Share"]) assert.match(await lab.run("click", { text }), /^(?:Clicked|Scheduled)/, text);
  assert.match(await lab.run("click", { selector: "#dealsInMenu" }), /^(?:Clicked|Scheduled)/);
  assert.match(await lab.run("click", { text: "Delete" }), /^Element not (?:found|visible)/);
  assert.match(await lab.run("click", { selector: "#shut" }), /^Element not visible/);
  assert.deepEqual(lab.seen, ["click #shoes", "click #deals", "click #share", "click #dealsInMenu"]);
}, WAYS.slice(0, 3))); // jsdom does not tell the styles of a shadow root, and AppleScript's press asks for a place on the page

test("words that nothing has exactly are looked for among others, and the answer says so", () => inEveryWay(WORDS, async (lab, way) => {
  lab.hears("button", "click");
  const answer = await lab.run("click", { text: "Save" });
  assert.deepEqual(lab.seen, ["click #saveAll"], "the shortest, and no part of a word");
  if (/^Clicked/.test(answer) && way !== "AppleScript") assert.match(answer, /Save all" \(nothing here is called just "Save"\)$/);
  assert.match(await lab.run("click", { text: "Delete" }), /^Element not found/);
}, WAYS.filter((way) => way !== "the bridge is gone")));

test("exact words in a frame come before longer ones on the page around it", async () => {
  const lab = handLab("a frame", '<button id="save">Save</button>');
  try {
    lab.window.parent.document.body.insertAdjacentHTML("afterbegin", '<button id="saveDraft">Save draft</button>');
    lab.hears("#save", "click");
    lab.window.parent.document.getElementById("saveDraft").addEventListener("click", () => lab.seen.push("click #saveDraft"));
    assert.equal(await lab.run("click", { text: "Save" }), 'Clicked (iframe): BUTTON "Save"');
    assert.deepEqual(lab.seen, ["click #save"]);
  } finally { lab.close(); }
});

const LISTS = `
  <table>
    <tr><td>Alice Jones</td><td><button id="alice">Delete</button><button id="edit">Edit</button></td></tr>
    <tr><td>Bob Stone</td><td><button id="bob">Delete</button><button>Edit</button></td></tr>
  </table>
  <div class="card"><h3>Tent</h3><p>2 persons</p><div><button id="tent">Buy</button></div></div><div class="card"><h3>Lamp</h3><div><button>Buy</button></div></div>
  <table><tr data-box="10 900 90 20"><td>Zoe Hart</td></tr><tr data-box="10 930 90 20"><td>Yan Fox</td></tr></table>
  <table><tr data-box="100 900 90 20"><td><button id="zoe">Call</button></td></tr><tr data-box="100 930 90 20"><td><button id="yan">Call</button></td></tr></table>
  <h2>Shipping</h2><p><button id="next" onclick="this.textContent = 'Pay 900.00'">Continue</button></p>`;

test("the answer has the words from before the press, and where more buttons have them, what stands in the row of this one", () => inEveryWay(LISTS, async (lab, way) => {
  const words = { alice: '"Delete" beside "Alice Jones"', bob: '"Delete" beside "Bob Stone"', edit: '"Edit" beside "Alice Jones"', tent: '"Buy" beside "Tent 2 persons"',
    yan: '"Call" beside "Yan Fox"', next: '"Continue"' };
  for (const [id, said] of Object.entries(words)) {
    const answer = (await lab.run("click", { selector: `#${id}` })).split("\n")[0];
    assert.equal(answer.replace("Clicked (iframe): ", "Clicked: "), `Clicked: BUTTON ${way === "AppleScript" ? said.replace(/ beside .*/, "") : said}`);
  }
}, WAYS.filter((way) => way !== "the bridge is gone")));
