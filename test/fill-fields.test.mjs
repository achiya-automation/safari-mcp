#!/usr/bin/env node
/**
 * What safari_fill_form and safari_fill_and_submit give to a form is what the form holds afterwards, or the reply says so.
 *
 * A form for an order was filled with "Large", gift wrap, no offers, 1,000, 25/12/2026 and 2:30 PM, and the shop got a small
 * one with offers, no amount, no day and no time, while the tool answered as after a success: the browser drops in silence
 * what a field does not take. An amount that the page had cut from 1200.50 to 12 was sent as well.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { bareNumber, fillFields, readNumbers, readWhen, sameText } from "../src/fill-fields.js";
import { startSafari } from "./fake-extension.mjs";
import { pageLab } from "./page-lab.mjs";

// ---------- what a text means ----------

test("a number is read as people write it, and only a number is", () => {
  const reads = (text, ...numbers) => assert.deepEqual(readNumbers(text), numbers, JSON.stringify(text));
  for (const same of ["1200.50", "1,200.50", "1.200,50", "1 200,50", "1\u00A0200,50", "1'200.50", "\u20AA1,200.50", "$ 1,200.50"]) reads(same, "1200.50");
  for (const same of ["1200", "1\u2019200", "USD 1200", "1200 ILS", "\u200F1200"]) reads(same, "1200");
  reads("1,200,000", "1200000");
  reads("12,00,000", "1200000");
  reads("-5", "-5");
  reads("\u22125", "-5");
  reads("50%", "50");
  reads(".5", "0.5");
  reads("\u0661\u0662\u0663\u066B\u0665", "123.5");
  // Half of the world reads a thousand here, the other half one and a bit.
  reads("1,200", "1200", "1.200");
  reads("1.200", "1.200", "1200");
  for (const none of ["", "five", "12 items", "1/2", "1-2", "14:30", "192.168.1.1", "1,2,3", "1,200.50.3"]) reads(none);
  for (const [one, other] of [["01200.50", "1200.5"], ["1200.00", "1200"], ["-0", "0"], ["1e3", "1000"]]) assert.equal(bareNumber(one), bareNumber(other));
  reads("R$ 1.200,50", "1200.50");
  for (const none of ["18+", "<5", "5K", "30 days", "1200 kr"]) reads(none);
  // What a page writes beside a number is a unit. A street, or a thousand, is not.
  for (const shown of ["1200 kr", "Rs 1200", "1200 K\u010D", "1200 \u05E9\u05F4\u05D7", "$ 1200", "1200 km"]) assert.deepEqual(readNumbers(shown, true), ["1200"], shown);
  for (const none of ["1200 Main Street", "1200 Oxford", "1200K", "\u22651200", "1200 days of rain"]) assert.deepEqual(readNumbers(none, true), [], none);
});

test("a day and a time are read in the forms people write them in", () => {
  const reads = (text, days, time = "", languages = ["he-IL", "en"]) => {
    const when = readWhen(text, languages);
    assert.deepEqual([when.days, when.time], [days, time], JSON.stringify(text));
  };
  for (const same of ["2026-12-25", "2026/12/25", "25/12/2026", "12/25/2026", "25.12.2026", "25-12-2026", "25 December 2026", "December 25, 2026", "Fri, Dec 25th 2026",
    "25 \u05D1\u05D3\u05E6\u05DE\u05D1\u05E8 2026", "2026\u5E7412\u670825\u65E5", "\u200F25/12/2026"]) reads(same, ["2026-12-25"]);
  reads("25. Dezember 2026", ["2026-12-25"], "", ["de"]);
  reads("25 grudnia 2026", ["2026-12-25"], "", ["pl"]);
  for (const same of ["14:30", "2:30 PM", "2:30 p.m.", "14.30", "14h30", "14:30 Uhr", "2:30 \u05D0\u05D7\u05D4\"\u05E6"]) reads(same, [], "14:30");
  reads("12:00 AM", [], "00:00");
  reads("2 pm", [], "14:00");
  for (const same of ["2026-12-25T14:30", "25/12/2026, 2:30 PM", "Dec 25, 2026 at 2:30 PM"]) reads(same, ["2026-12-25"], "14:30");
  // Nobody can tell the day from the month. With dots the day comes first everywhere.
  reads("3/4/2026", ["2026-04-03", "2026-03-04"]);
  reads("3.4.2026", ["2026-04-03"]);
  for (const none of ["", "tomorrow", "31/2/2026", "25/12/26", "25:00", "9"]) reads(none, []);
  // Of a day that was asked for the year is known, and a page may leave it out, or half of it.
  for (const shown of ["Fri, Dec 25", "12/25/26", "25.12.26", "25 \u05D1\u05D3\u05E6\u05DE\u05D1\u05E8"]) assert.deepEqual(readWhen(shown, ["he-IL", "en"], "2026").days, ["2026-12-25"], shown);
  assert.equal(readWhen("2026-12-25T14:30+02:00", ["en"]).zone, "+02:00");
});

test("a value that the page writes in its own way is told from one that was lost", () => {
  const says = (word, pairs, more = {}) => {
    for (const [given, held] of pairs) assert.equal(sameText(given, held, { languages: ["en"], ...more }), word, `${JSON.stringify(given)} as ${JSON.stringify(held)}`);
  };
  says("kept", [["Ann", "Ann"], ["", ""], ["one\r\ntwo", "one\ntwo"]]);
  says("shown", [
    ["1200.50", "1,200.50"], ["1200.50", "\u20AA1,200.50"], ["1200.50", "1.200,50"], ["1200.50", "R$ 1.200,50"], ["1200", "1,200.00"], ["5", "05"], ["30", "30 days"], ["1200", "1,200 km"], ["25", "25%"],
    ["0501234567", "050-1234567"], ["050-123-4567", "0501234567"], ["+972501234567", "050-123-4567"], ["0501234567", "+972 50-123-4567"], ["4155550123", "(415) 555-0123"], ["4155550123", "+14155550123"],
    ["4111111111111111", "4111 1111 1111 1111"], ["4111-1111-1111-1111", "4111111111111111"], ["12/2027", "12/27"], ["1227", "12 / 27"], ["AB123CD", "AB-123-CD"], ["SW1A1AA", "SW1A 1AA"],
    ["2026-12-25", "25/12/2026"], ["2026-12-25", "Dec 25, 2026"], ["2026-12-25", "Fri, Dec 25"], ["2026-12-25", "12/25/26"], ["14:30", "2:30 PM"], ["3/4/2026", "03/04/2026"],
    ["Ann Lee", " ann  lee"], ["It's", "It\u2019s"], ["Tel Aviv", "Tel Aviv, Israel"], ["London", "London (LHR)"], ["Ann@Example.com", "ann@example.com"],
    ["ann", "@ann"], ["@ann", "ann"], ["#ff8800", "ff8800"], ["example.com", "https://example.com/"], ["https://example.com", "example.com"],
  ]);
  says("lost", [
    ["1200.50", "12"], ["1200.50", "120050"], ["1200.50", "1,200"], ["1.200", "1,200"], ["-5", "5"], ["5", "-5"], ["1234", "12345"],
    ["1/2", "12"], ["1-2", "12"], ["1.0.3", "103"], ["10:30", "1030"], ["v2.0", "v20"], ["<5", "5"], ["5", "5K"], ["10 USD", "10 EUR"], ["10%", "$10.00"], ["$10", "\u00A310"], ["10 USD", "10 \u20AC"],
    ["0501234567", "050123456"], ["4111111111111111", "4111 1111 1111 111"], ["012345678", "12345678"], ["0012345678", "12345678"], ["+15551234567", "+445551234567"],
    ["2026-12-25", "2026-12-26"], ["2026-12-25", "Dec 26"], ["3/4/2026", "4/3/2026"], ["2:30 PM", "2:30"], ["2026-12-25 14:30", "25/12/2026"], ["2026-12-25T14:30Z", "25/12/2026 14:30"],
    ["Ann Lee", "Ann"], ["Ann", "Ann Smith"], ["12", "12 Main Street"], ["Ann", ""], ["O'Brien", "OBrien"], ["C++", "C"], ["ann@example.com", "annexamplecom"],
  ]);
  says("lost", [["pass Word", "pass word"]], { password: true });
  says("shown", [["0501234567", "501234567"]], { phone: true });
  // Asked whether a text is there, words are the same letter by letter, and only numbers and dates may look different.
  says("lost", [["Ann Lee", "Ann\u00A0Lee"], ["Ann Lee", "ann lee"], ["ann", "@ann"], ["example.com", "https://example.com"], ["AB123CD", "AB-123-CD"], ["Tel Aviv", "Tel Aviv, Israel"],
    ["5", "5 million"], ["5", "5K"], ["20", "20 Oxford"], ["30", "30 days"], ["10 USD", "10 EUR"], ["1/2", "12"], ["1-2", "12"], ["0012345678", "12345678"], ["2026-12-25", "Fri, Dec 25"]], { letters: true });
  says("shown", [["12 345", "12\u00A0345"], ["1200.50", "$1,200.50"], ["25 December 2026", "25/12/2026"], ["4111111111111111", "4111 1111 1111 1111"], ["+972501234567", "050-123-4567"]], { letters: true });
});

// ---------- a form ----------

const FORM = (inside) => `<!doctype html><html lang="en"><body><form id="f">${inside}<button id="send">Send</button></form></body></html>`;

/** Fills `fields`, as [selector, value], and submits. `sent` is what the form would have sent, or null when nothing went. */
async function submit(inside, fields, { prepare = () => {}, ...lab } = {}) {
  const { document, window, tools } = pageLab(FORM(inside), ["fillAndSubmit"], lab);
  let sent = null;
  document.addEventListener("submit", (event) => { event.preventDefault(); sent = Object.fromEntries(new window.FormData(event.target)); });
  prepare(window);
  const said = await tools.fillAndSubmit({ fields: fields.map(([selector, value]) => ({ selector, value })) }).then(JSON.parse, (err) => err.message);
  return { sent, said, document };
}

/** The same with safari_fill_form: the lines of its reply. */
async function fill(inside, fields, { prepare = () => {}, ...lab } = {}) {
  const { document, window, tools } = pageLab(FORM(inside), ["fillForm"], lab);
  prepare(window);
  const said = (await tools.fillForm({ fields: fields.map(([selector, value]) => ({ selector, value })) })).split("\n");
  return { said, document, value: (selector) => document.querySelector(selector).value };
}

// jsdom paints nothing. This brush reads colours as far as the test needs it.
const brush = (window) => {
  const known = { "#ff8800": "#ff8800", "#f80": "#ff8800", orange: "#ffa500", "#000000": "#000000", "#ffffff": "#ffffff" };
  window.HTMLCanvasElement.prototype.getContext = () => ({ now: "#000000", get fillStyle() { return this.now; }, set fillStyle(to) { this.now = known[to] || this.now; } });
};

const ORDER = `<label><input type="radio" name="size" id="small" value="small" checked> Small</label><label><input type="radio" name="size" id="large" value="large"> Large</label>
  <label><input type="checkbox" name="gift" id="gift" value="yes"> Gift wrap</label><label><input type="checkbox" name="offers" id="offers" value="yes" checked> Offers</label>
  <input type="number" name="amount" id="amount"><input type="date" name="day" id="day"><input type="time" name="at" id="at"><input type="datetime-local" name="when" id="when">
  <input type="range" name="stars" id="stars" min="1" max="5"><input type="color" name="paint" id="paint"><select name="land" id="land"><option value="">Choose</option><option value="IL">Israel</option></select>`;
const WISHES = [["#large", "true"], ["#gift", "true"], ["#offers", "false"], ["#amount", "1,000"], ["#day", "25/12/2026"], ["#at", "2:30 PM"],
  ["#when", "2026-12-25 2:30 PM"], ["#stars", "4"], ["#paint", "orange"], ["#land", "Israel"]];

test("every kind of field gets its value in the way it takes it, and the order that goes out is the one that was asked for", async () => {
  const { sent, said } = await submit(ORDER, WISHES, { prepare: brush });
  assert.deepEqual(sent, { size: "large", gift: "yes", amount: "1000", day: "2026-12-25", at: "14:30", when: "2026-12-25T14:30", stars: "4", paint: "#ffa500", land: "IL" });
  assert.equal(said.clicked, 'BUTTON "Send"');
  assert.deepEqual(said.filled, ['#amount, which shows "1000"', '#day, which shows "2026-12-25"', '#at, which shows "14:30"', '#when, which shows "2026-12-25T14:30"', '#paint, which shows "#ffa500"']);
});

test("the same through AppleScript, which sends a script as one line", async () => {
  const { said, document } = await fill(ORDER, WISHES, { prepare: brush, asOneLine: true });
  assert.deepEqual(said, ["Checked: #large", "Checked: #gift", "Unchecked: #offers", 'Filled: #amount, which shows "1000"', 'Filled: #day, which shows "2026-12-25"',
    'Filled: #at, which shows "14:30"', 'Filled: #when, which shows "2026-12-25T14:30"', "Filled: #stars", 'Filled: #paint, which shows "#ffa500"', 'Selected in #land: "Israel" (value IL, index 1)']);
  assert.equal(document.getElementById("large").checked, true);
});

/** The page writes into the field what `makes` makes of its text, as an input mask does. */
const mask = (id, makes) => (window) => {
  const field = window.document.getElementById(id);
  field.addEventListener("input", () => { field.value = makes(field.value); });
};

test("a value that a field did not keep stops the submit, and the reply says what it was given and what it holds", async () => {
  const cut = await submit('<input id="who"><input id="amount">', [["#who", "Dana"], ["#amount", "1200.50"]], { prepare: mask("amount", (text) => text.slice(0, 2)) });
  assert.equal(cut.sent, null);
  assert.equal(cut.said, 'The form was not submitted, because a field did not take its value:\nFilled: #who\nNot filled: #amount was given "1200.50" and holds "12"\n' +
    "The other fields are filled. Correct what is not and call again, or press the button with safari_click if the form is right as it is.");

  // Filling one field may take out another. It is looked at after all of them are filled.
  const reset = await submit('<input id="city"><input id="land">', [["#city", "Haifa"], ["#land", "Israel"]], {
    prepare: ({ document }) => document.getElementById("land").addEventListener("change", () => { document.getElementById("city").value = ""; }),
  });
  assert.equal(reset.sent, null);
  assert.match(reset.said, /\nNot filled: #city was given "Haifa" and is empty now\. The page took it out, or made something else of it: see safari_snapshot\nFilled: #land\n/);

  const secret = await submit('<input id="pass" type="password">', [["#pass", "correct horse"]], { prepare: mask("pass", (text) => text.slice(0, 8)) });
  assert.match(secret.said, /\nNot filled: #pass was given \[redacted 13 chars\] and holds \[redacted 8 chars\]\nCorrect what is not/);
  assert.equal(secret.sent, null);
});

test("a value that the page only writes in its own way goes on, and the reply says how it stands there", async () => {
  const amount = await submit('<input id="amount" name="amount">', [["#amount", "1200.50"]], { prepare: mask("amount", () => "1,200.50") });
  assert.deepEqual([amount.sent, amount.said.filled], [{ amount: "1,200.50" }, ['#amount, which shows "1,200.50"']]);
  const phone = await fill('<input id="phone">', [["#phone", "0501234567"]], { prepare: mask("phone", (text) => text.replace(/^(\d{3})(\d+)$/, "$1-$2")) });
  assert.deepEqual(phone.said, ['Filled: #phone, which shows "050-1234567"']);
  const card = await submit('<input id="card" name="card" autocomplete="cc-number">', [["#card", "4111111111111111"]], { prepare: mask("card", (text) => text.replace(/(\d{4})(?=\d)/g, "$1 ")) });
  assert.deepEqual([card.sent, card.said.filled], [{ card: "4111 1111 1111 1111" }, undefined], "a card number is not said again");
});

// In these two tests the tool's short waits last as long as they say.
const inTime = { setTimeout: (done, ms) => (ms <= 1000 ? setTimeout(done, ms) : 0) };

test("a page that is still at work on a field gets the time for it", async () => {
  const slow = await submit('<input id="amount" name="amount">', [["#amount", "1200.50"]], { ...inTime, prepare: ({ document }) => {
    const field = document.getElementById("amount");
    field.addEventListener("change", () => { field.value = ""; setTimeout(() => { field.value = "1,200.50"; }, 200); });
  } });
  assert.deepEqual(slow.sent, { amount: "1,200.50" });
});

test("a field, an option and a switch that come a moment later are waited for", async () => {
  const { sent } = await submit('<select id="land" name="land"><option>Israel</option><option>Spain</option></select><select id="city" name="city" disabled></select>',
    [["#land", "Spain"], ["#city", "Madrid"], ["#street", "Gran Via"]], { ...inTime, prepare: ({ document }) => {
      const [land, city] = ["land", "city"].map((id) => document.getElementById(id));
      land.addEventListener("change", () => setTimeout(() => {
        city.innerHTML = "<option>Barcelona</option><option>Madrid</option>";
        city.disabled = false;
        city.insertAdjacentHTML("afterend", '<input id="street" name="street">');
      }, 150));
    } });
  assert.deepEqual(sent, { land: "Spain", city: "Madrid", street: "Gran Via" });
});

test("a check box is ticked by true or false, or by the words beside the boxes of its question", async () => {
  const boxes = `<label><input type="checkbox" name="days" value="mo"> Monday</label><label><input type="checkbox" name="days" value="tu" checked> Tuesday</label><label><input type="checkbox" name="days" value="we"> Wednesday</label>`;
  const ticked = ({ document }) => Array.from(document.querySelectorAll("input:checked"), (box) => box.value);
  const some = await fill(boxes, [["[name=days]", "Monday, we"]]);
  assert.deepEqual([ticked(some), some.said], [["mo", "tu", "we"], ['Checked: [name=days] "Monday", "Wednesday" (still checked, as before: "Tuesday")']]);
  const one = await fill(boxes, [["[value=tu]", "false"], ["[value=we]", "on"]]);
  assert.deepEqual([ticked(one), one.said], [["we"], ["Unchecked: [value=tu]", "Checked: [value=we]"]]);
  // A click is what a page hears, and one that is as wished is not clicked at all.
  const clicks = [];
  await fill(boxes, [["[value=mo]", "true"], ["[value=tu]", "true"]], { prepare: ({ document }) => document.addEventListener("click", (event) => { if (event.target.value) clicks.push(event.target.value); }) });
  assert.deepEqual(clicks, ["mo"]);

  const odd = await fill(boxes + '<label><input type="checkbox" id="terms"> I agree</label>', [["[name=days]", "Friday"], ["#terms", "maybe"]]);
  assert.deepEqual(odd.said, ['Nothing was chosen in [name=days]: this list has no "Friday". It has: Monday | Tuesday | Wednesday', 'Not filled: #terms is a check box: give it true or false, not "maybe"']);
  assert.deepEqual((await fill('<input type="checkbox" id="terms"> I agree', [["#terms", "I agree"]])).said, ["Checked: #terms"]);

  // One that a page has drawn itself, and one that a click does not move.
  const drawn = await fill('<div role="switch" aria-checked="false" id="own">News</div>', [["#own", "true"]], {
    prepare: ({ document }) => document.getElementById("own").addEventListener("click", ({ target }) => target.setAttribute("aria-checked", "true")),
  });
  assert.deepEqual(drawn.said, ["Checked: #own"]);
  const stuck = await fill('<div role="switch" aria-checked="false" id="own">News</div>', [["#own", "true"]]);
  assert.deepEqual(stuck.said, ["Not filled: #own was to be checked, and is not"]);
});

test("the hidden box that a page keeps behind the one it has drawn stands for that one", async () => {
  const twin = (type, value) => `<input type="${type}" name="${type}" value="${value}" aria-hidden="true" tabindex="-1" style="opacity:0">`;
  const page = `<button type="button" role="checkbox" aria-checked="false" id="terms"></button>${twin("checkbox", "on")}
    <div role="radiogroup">${["Monthly", "Yearly"].map((name) => `<button type="button" role="radio" aria-checked="false" aria-label="${name}"></button>${twin("radio", name)}`).join("")}</div>`;
  const { said, document } = await fill(page, [["[name=checkbox]", "true"], ["[name=radio]", "Yearly"]], { prepare: ({ document }) => document.addEventListener("click", ({ target }) => {
    if (target.getAttribute("role")) target.setAttribute("aria-checked", "true");
  }) });
  assert.deepEqual(Array.from(document.querySelectorAll("[aria-checked]"), (box) => box.getAttribute("aria-checked")), ["true", "false", "true"]);
  assert.deepEqual(said, ["Checked: [name=checkbox]", 'Checked: [name=radio] "Yearly"']);
});

test("a radio button is chosen by its own selector, or by the value or the words of its question", async () => {
  const sizes = '<label><input type="radio" name="size" value="s" checked> Small</label><label><input type="radio" name="size" value="l"> Large</label><label><input type="radio" name="size" value="xl" disabled> Huge</label>';
  const chosen = async (...field) => { const { document, said } = await fill(sizes, [field]); return [document.querySelector("input:checked").value, ...said]; };
  assert.deepEqual(await chosen("[name=size]", "Large"), ["l", 'Checked: [name=size] "Large"']);
  assert.deepEqual(await chosen("[name=size]", "l"), ["l", 'Checked: [name=size] "Large"']);
  assert.deepEqual(await chosen("[value=l]", "true"), ["l", "Checked: [value=l]"]);
  assert.deepEqual(await chosen("[value=l]", "l"), ["l", "Checked: [value=l]"]);
  assert.deepEqual(await chosen("[name=size]", "Huge"), ["s", 'Nothing was chosen in [name=size]: "Huge" is disabled. The list has: Small | Large | Huge (disabled)']);
  assert.deepEqual(await chosen("[value=s]", "false"), ["s", "Not filled: [value=s] is a radio button, which goes off only when another one is chosen: choose that one"]);
  // "no" for a question with a "No" in it means that one.
  const yes = await fill('<label><input type="radio" name="kids" id="yes" value="1" checked> Yes</label><label><input type="radio" name="kids" id="no" value="0"> No</label>', [["#yes", "no"]]);
  assert.deepEqual([yes.document.getElementById("no").checked, yes.said], [true, ['Checked: #yes "No"']]);
});

test("a list for several choices gets those that are named, and no other", async () => {
  const people = '<select id="to" multiple><option selected>Ann</option><option>Bob</option><option>Carl, Jr.</option></select>';
  const chosen = async (wish) => { const { document, said } = await fill(people, [["#to", wish]]); return [Array.from(document.getElementById("to").selectedOptions, (o) => o.text), ...said]; };
  assert.deepEqual(await chosen("Bob"), [["Bob"], 'Selected in #to: "Bob"']);
  assert.deepEqual(await chosen("Ann, Bob"), [["Ann", "Bob"], 'Selected in #to: "Ann", "Bob"']);
  assert.deepEqual(await chosen("Carl, Jr."), [["Carl, Jr."], 'Selected in #to: "Carl, Jr."']);
  assert.deepEqual(await chosen(""), [[], "Selected in #to: nothing"]);
  assert.deepEqual(await chosen("Bob, Eve"), [["Ann"], 'Nothing was chosen in #to: this list has no "Eve". It has: Ann | Bob | Carl, Jr.']);
  assert.deepEqual(await chosen("Carl, Jr.; Bob"), [["Bob", "Carl, Jr."], 'Selected in #to: "Bob", "Carl, Jr."']);
});

test("what a person could not fill is left alone, and the reply says why", async () => {
  const { said, value } = await fill(`<input id="price" value="100" readonly><fieldset disabled><input id="code" value="A"></fieldset><input id="cv" type="file"><button type="button" id="day">Pick a day</button>
    <div id="card"><input id="one"><input id="two"></div><div id="menu">Choose</div><input id="stars" type="range" min="1" max="5"><input id="zip" maxlength="5">
    <div class="monaco-editor" id="source"><textarea class="inputarea"></textarea></div>`,
    [["#price", "1"], ["#code", "B"], ["#cv", "/tmp/cv.pdf"], ["#day", "today"], ["#card", "4111"], ["#menu", "Two"], ["#stars", "9"], ["#zip", "1234567"], ["#source", "let a;"]]);
  assert.deepEqual([value("#price"), value("#code"), value("#zip")], ["100", "A", ""]);
  assert.deepEqual(said, [
    "Not filled: #price is read-only: nobody can type into it. If it opens a calendar or a list, press it with safari_click and choose there",
    "Not filled: #code is switched off now (disabled)",
    "Not filled: #cv takes a file: give it one with safari_upload_file",
    "Not filled: #day is no field but a BUTTON. Press it with safari_click, and choose in what it opens",
    "Not filled: #card is no field but a DIV. It has several fields in it: name one of them",
    "Not filled: #menu is no field but a DIV. Press it with safari_click, and choose in what it opens",
    'Not filled: #stars was given "9" and holds "5". It goes from 1 to 5',
    "Not filled: #zip takes 5 characters at most, and this has 7",
    "Not filled: #source is a code editor. Give it its text with safari_replace_editor",
  ]);
});

test("a text that says nothing to its field, or two things, is asked about", async () => {
  const { said } = await fill('<input id="n" type="number"><input id="d" type="date"><input id="t" type="time">', [["#n", "a few"], ["#d", "3/4/2026"], ["#t", "noon"], ["#d", "next week"]]);
  assert.deepEqual(said, [
    'Not filled: #n takes a number, and "a few" is none. Write it as 1200.5',
    'Not filled: #d takes a date, and "3/4/2026" can mean 2026-04-03 or 2026-03-04. Write it like one of these',
    'Not filled: #t takes a time, and "noon" is none. Write it as 14:30',
    'Not filled: #d takes a date, and "next week" is none. Write it as 2026-12-25',
  ]);
  // On a page whose language writes a decimal comma "1,200" is as likely one and a bit.
  const german = await fill('<input id="n" type="number" step="any">', [["#n", "1,200"], ["#n", "1.200,50"]], { prepare: ({ document }) => { document.documentElement.lang = "de"; } });
  assert.deepEqual(german.said, ['Not filled: #n takes a number, and "1,200" can mean 1200 or 1.2. Write it like one of these', 'Filled: #n, which shows "1200.50"']);
});

test("a selector that is none, or that nothing on the page has, is said in plain words", async () => {
  const { said } = await fill('<input id=":r1:"><input id="there">', [["#:r1:", "x"], ['[id=":r1:"]', "x"], ["#gone", "x"]]);
  assert.deepEqual(said, ['Not found: #:r1: is no CSS selector. Such an id is written [id=":r1:"]', 'Filled: [id=":r1:"]', "Not found: #gone"]);
});

test("a code goes into its row of boxes for one character each", async () => {
  const row = Array.from({ length: 6 }, (_, i) => `<input id="c${i}" maxlength="1" inputmode="numeric">`).join("");
  const { said, document } = await fill(row, [["#c0", "123 456"]]);
  assert.deepEqual([Array.from(document.querySelectorAll("input"), (box) => box.value).join(""), said], ["123456", ['Filled: #c0, which shows "123456"']]);
});

test("a page that spreads a code over its boxes by itself has taken it", async () => {
  const row = [1, 2, 3, 4].map((i) => `<input id="c${i}" name="c${i}">`).join("");
  const spread = (kept) => ({ document }) => {
    const boxes = Array.from(document.querySelectorAll("input"));
    boxes[0].addEventListener("input", () => { const typed = boxes[0].value; if (typed.length > 1) boxes.forEach((box, i) => { box.value = i < kept ? typed[i] : ""; }); });
  };
  const all = await submit(row, [["#c1", "12 34"]], { prepare: spread(4) });
  assert.equal(all.sent, null, "the page took the space for a digit");
  assert.deepEqual((await submit(row, [["#c1", "1234"]], { prepare: spread(4) })).sent, { c1: "1", c2: "2", c3: "3", c4: "4" });
  // Of one that lost a digit on the way the reply says what the first box holds.
  const less = await submit(row, [["#c1", "1234"]], { prepare: spread(3) });
  assert.equal(less.sent, null);
  assert.match(less.said, /\nNot filled: #c1 was given "1234" and holds "1"\n/);
});

test("maxlength -1, as React writes that there is no limit, is no limit", async () => {
  const { said, value } = await fill('<input id="name" maxlength="-1"><input id="note" maxlength="-1" value="old text">', [["#name", "Dana Levi"], ["#note", ""]]);
  assert.deepEqual([value("#name"), value("#note"), said], ["Dana Levi", "", ["Filled: #name", "Filled: #note"]]);
});

test("a hidden copy of a field is not the one that is filled", async () => {
  const { sent } = await submit('<div style="display:none"><input class="mail" name="phone-mail"></div><input class="mail" name="mail"><input type="hidden" name="agree" value="0"><input type="checkbox" name="agree" value="1">',
    [[".mail", "a@example.com"], ["[name=agree]", "true"]]);
  assert.deepEqual(sent, { "phone-mail": "", mail: "a@example.com", agree: "1" });
});

test("a field in a web component or in a frame of the page is filled and sent", async () => {
  const inside = (window) => {
    const root = window.document.querySelector("my-field").attachShadow({ mode: "open" });
    root.innerHTML = '<label>Mail <input id="inner"></label>';
    window.inner = root.getElementById("inner");
  };
  const { document, window, tools } = pageLab(FORM("<my-field></my-field>"), ["fillAndSubmit", "fillForm"]);
  inside(window);
  const sent = [];
  document.addEventListener("submit", (event) => { event.preventDefault(); sent.push(window.inner.value); });
  await tools.fillAndSubmit({ fields: [{ selector: "#inner", value: "a@example.com" }] });
  assert.deepEqual(sent, ["a@example.com"]);
  // The component itself can be named too: it has one field.
  assert.equal(await tools.fillForm({ fields: [{ selector: "my-field", value: "b@example.com" }] }), "Filled: my-field");
  assert.equal(window.inner.value, "b@example.com");

  const framed = pageLab(FORM("<iframe></iframe>"), ["fillForm"]);
  const frame = framed.document.querySelector("iframe").contentDocument;
  frame.body.innerHTML = '<input id="deep">';
  assert.equal(await framed.tools.fillForm({ fields: [{ selector: "#deep", value: "x" }] }), "Filled: #deep");
  assert.equal(frame.getElementById("deep").value, "x");
});

test("React hears of a new value, of a field that is emptied, and of one that was filled before it had woken up", async () => {
  // It keeps the value that it saw last beside the field, and an event with that same value says nothing to it.
  const state = { name: "old", note: "old", early: "" };
  const { said } = await fill('<input id="name" value="old"><textarea id="note">old</textarea><input id="early" value="Dana">', [["#name", "new"], ["#note", ""], ["#early", "Dana"]], { prepare: ({ document }) => {
    for (const id of Object.keys(state)) {
      const field = document.getElementById(id);
      let last = field.value;
      field._valueTracker = { getValue: () => last, setValue: (value) => { last = value; } };
      field.addEventListener("input", () => { if (field.value !== last) { last = field.value; state[id] = last; } });
    }
  } });
  assert.deepEqual([state, said], [{ name: "new", note: "", early: "Dana" }, ["Filled: #name", "Filled: #note", "Filled: #early"]]);
});

test("a page with an InputEvent of its own, that is no event, is filled as well", async () => {
  const heard = [];
  const { said, value } = await fill('<input id="name">', [["#name", "Ann"]], { prepare: (window) => {
    window.eval("window.InputEvent = class InputEvent { constructor(point) { this.point = point; } }");
    for (const type of ["input", "change"]) window.document.addEventListener(type, ({ target }) => heard.push(`${type} ${target.value}`));
  } });
  assert.deepEqual([said, value("#name"), heard], [["Filled: #name"], "Ann", ["input Ann", "change Ann"]]);
});

// ---------- the server's part ----------

/** fillFields over a page, with the scripts it ran there and what it handed to the tool for editors. */
async function through(html, fields, { editor = async () => "", last, run, prepare = () => {} } = {}) {
  const { window, document } = pageLab(html, []);
  prepare(window);
  const scripts = [];
  const handed = [];
  const reply = await fillFields(fields, {
    run: run || (async (script) => { scripts.push(script); return window.eval(script); }),
    editor: async (selector, value) => { handed.push([selector, value]); return editor(selector, value); },
    wait: async () => {},
    last,
  });
  return { ...reply, lines: reply.fields.map(({ line }) => line), scripts, handed, document };
}

test("an editor is filled by the tool that knows editors, in its turn", async () => {
  const page = '<input id="to"><div id="body" contenteditable></div><input id="cc">';
  const fields = [{ selector: "#to", value: "Ann" }, { selector: "#body", value: "Hello" }, { selector: "#cc", value: "Bob" }];
  const took = await through(page, fields, { editor: () => "Filled the editor: 5 chars" });
  assert.deepEqual(took.handed, [["#body", "Hello"]]);
  assert.deepEqual(took.lines, ["Filled: #to", "Filled: #body (the editor: 5 chars)", "Filled: #cc"]);
  assert.deepEqual([took.document.getElementById("to").value, took.document.getElementById("cc").value], ["Ann", "Bob"]);

  const refused = await through(page, fields.slice(0, 2), { editor: () => 'The text was given to the editor, which now shows "Hel"', last: "return JSON.stringify({told:told,sent:{}});" });
  assert.deepEqual([refused.sent, refused.lines[1]], [null, 'Not filled: #body. The text was given to the editor, which now shows "Hel"']);
});

test("what was meant for this page is not handed to a frame of another site that has a field of the same name", async () => {
  // A login that is drawn late, and beside it a newsletter's frame with fields called "email" and "password".
  const login = [{ selector: "[name=email]", value: "ann@example.com" }, { selector: "[name=password]", value: "correct horse" }];
  const page = '<iframe src="https://news.example/box"></iframe><iframe src="about:blank"></iframe>';
  const other = (window) => {
    const [frame] = window.document.querySelectorAll("iframe");
    Object.defineProperty(frame, "contentDocument", { value: null }); // as the browser answers for another site
    Object.defineProperty(frame, "clientWidth", { value: 300 });
  };
  const filled = await through(page, login, { editor: () => "Filled: it", last: "return JSON.stringify({told:told,sent:{clicked:1}});", prepare: other });
  assert.deepEqual([filled.handed, filled.sent], [[], null]);
  assert.equal(filled.lines[1], "Not found: [name=password] in this page. If it is in the frame of news.example, and the value is meant for that site, fill it with safari_fill");
  // A frame that nobody sees, as of an advertisement, is not spoken of.
  const none = await through(page, login, { prepare: (window) => { other(window); window.document.querySelector("iframe").style.display = "none"; } });
  assert.equal(none.lines[0], "Not found: [name=email]");
});

test("fields that keep their values are looked at once, in the script that also sends them", async () => {
  const { scripts, sent } = await through('<input id="a"><input id="b">', [{ selector: "#a", value: "1" }, { selector: "#b", value: "2" }], { last: "return JSON.stringify({told:told,sent:{clicked:a.value+b.value}});" });
  assert.deepEqual([scripts.length, sent], [2, { clicked: "12" }]);
  assert.doesNotMatch(scripts[0], /clicked/, "nothing is sent before the look");
});

test("a page that is gone before it answers is not reported as filled", async () => {
  const left = await through("<input id=a>", [{ selector: "#a", value: "1" }], { run: async () => "", last: "return JSON.stringify({told:told,sent:{}});" });
  assert.deepEqual([left.sent, left.lines], [null, ["Not filled: #a, because the page gave no answer"]]);
  // It left because the form was sent: that answer was on its way with the press.
  let asked = 0;
  const sent = await through("<input id=a>", [{ selector: "#a", value: "1" }], { run: async () => (asked++ ? "" : '{"told":[{"state":"set"}]}'), last: "return JSON.stringify({told:told,sent:{}});" });
  assert.deepEqual(sent.sent, {});
  assert.deepEqual((await through("<input id=a>", [{ selector: "#a" }])).lines, ["Not filled: #a was given no value"]);
});

test("a page hears that a field was left, but not in a dialog, which may close on that", async () => {
  const left = async (html) => {
    const heard = [];
    await fill(html, [["#who", "Dana"]], { prepare: ({ document }) => { for (const name of ["blur", "focusout"]) document.getElementById("who").addEventListener(name, (event) => { if (!event.isTrusted) heard.push(name); }); } });
    return heard;
  };
  assert.deepEqual(await left('<input id="who">'), ["blur", "focusout"]);
  assert.deepEqual(await left('<div role="dialog"><input id="who"></div>'), []);
});

test("a time that names its zone is no time for a field that knows none", async () => {
  const { said } = await fill('<input id="when" type="datetime-local"><input id="day" type="date">', [["#when", "2026-12-25T14:30Z"], ["#day", "2026-12-25T14:30Z"]]);
  assert.deepEqual(said, ['Not filled: #when takes a time without its zone, and "2026-12-25T14:30Z" has one. Write it as 2026-12-25T14:30', 'Filled: #day, which shows "2026-12-25"']);
});

test("a page that has loaded anew has the fields of another page, and nothing is pressed there", async () => {
  // The first script runs in one page, and all others in the one that came after it.
  const then = (html) => { const [here, next] = ["<input id=a><input id=b>", html].map((page) => pageLab(page, []).window); let asked = 0; return async (script) => (asked++ ? next : here).eval(script); };
  const fields = [{ selector: "#a", value: "1" }, { selector: "#b", value: "2" }];
  const last = "return JSON.stringify({told:told,sent:{clicked:1}});";
  const reply = async (html) => { const { sent, went } = await through("", fields, { run: then(html), last }); return [sent, went]; };
  assert.deepEqual(await reply("<button>Log out</button>"), [null, "the filled fields are not on the page any more"]);
  assert.deepEqual(await reply("<input id=a><input id=b>"), [null, "the page has loaded anew since they were filled"], "the same page, for the next try");
  assert.deepEqual(await reply("<input id=a value=1><input id=b>"), [null, "the page has loaded anew since they were filled"]);
  // A page that loads anew when a country is chosen, and keeps what was typed, is the same form.
  assert.deepEqual(await reply("<input id=a value=1><input id=b value=2>"), [{ clicked: 1 }, ""]);
});

test("a field that goes away while the others stay stops the submit", async () => {
  const { sent, said } = await submit('<input id="who"><span id="more"><input id="back"></span><input id="way">', [["#back", "2027-01-05"], ["#who", "Dana"], ["#way", "one way"]], {
    prepare: ({ document }) => document.getElementById("way").addEventListener("input", () => { document.getElementById("more").innerHTML = ""; }),
  });
  assert.equal(sent, null);
  assert.equal(said, "The form was not submitted, because a field is gone from the page since it was filled:\nFilled: #back, which is gone from the page now\nFilled: #who\nFilled: #way\n" +
    "The other fields are filled. Correct what is not and call again, or press the button with safari_click if the form is right as it is.");
});

test("a field that the page draws anew within a moment is waited for", async () => {
  const { sent } = await submit('<div id="box"><input id="who" name="who"></div>', [["#who", "Dana"]], {
    prepare: ({ document }) => document.getElementById("who").addEventListener("change", () => {
      const box = document.getElementById("box");
      const [field] = box.children;
      box.textContent = "Checking the address";
      setTimeout(() => box.replaceChildren(field), 200);
    }),
    setTimeout: (done, ms) => (ms <= 1000 ? setTimeout(done, ms) : 0), // in this test the tool's short waits last as long as they say
  });
  assert.deepEqual(sent, { who: "Dana" });
});

test("the whole server: true and 5 need no quotes, and an editor in the form is filled as safari_fill fills it", async (t) => {
  const { window } = new JSDOM('<form><input id="seats" type="number"><input id="agree" type="checkbox"><div id="note" contenteditable></div><button>Book</button></form>');
  const { document, Event, InputEvent, Node, navigator } = window;
  let sent = 0;
  document.addEventListener("submit", (event) => { event.preventDefault(); sent++; });
  const editor = { tag: "editor: 5 chars" };
  const safari = await startSafari({ sites: { "https://shop.test/seats": { vars: { document, Event, InputEvent, Node, navigator }, elements: { "#note": editor } } } });
  t.after(() => safari.close());
  const { receipt } = JSON.parse((await safari.call("safari_new_tab", { url: "https://shop.test/seats" })).text);
  const fields = [{ selector: "#seats", value: 5 }, { selector: "#agree", value: true }, { selector: "#note", value: "Hello" }];

  const filled = await safari.call("safari_fill_form", { receipt, fields });
  assert.deepEqual([filled.isError, filled.text.split("\n")], [false, ["Filled: #seats", "Checked: #agree", "Filled: #note (editor: 5 chars)"]]);
  assert.deepEqual([document.getElementById("seats").value, document.getElementById("agree").checked, editor.value], ["5", true, "Hello"]);
  assert.equal(JSON.parse((await safari.call("safari_fill_and_submit", { receipt, fields })).text).clicked, 'BUTTON "Book"');
  assert.equal(sent, 1);

  // A step of safari_run_script ends the script when its field did not keep what it was given.
  const script = await safari.call("safari_run_script", { receipt, steps: [{ do: "fill_form", fields: [{ selector: "#seats", value: "many" }] }, { do: "click", selector: "#note" }] });
  assert.match(script.text, /Not filled: #seats takes a number, and \\?"many\\?" is none/);
  assert.equal(safari.safari.sent("click").length, 0);
  // Every client is told the same as before: a text.
  const { fields: param } = (await safari.tools()).find(({ name }) => name === "safari_fill_form").inputSchema.properties;
  assert.deepEqual([param.items.properties.value.type, param.items.required], ["string", ["selector", "value"]]);
});

test("the whole server: a text in lines keeps them, also with an extension that writes them as one", async (t) => {
  const { window } = new JSDOM('<form><div id="note" contenteditable></div></form>');
  const { document, Event, InputEvent, Node, navigator } = window;
  const editor = { tag: "editor" };
  const note = document.getElementById("note");
  let shows = () => editor.value.replace(/\n+/g, " "); // as that extension leaves it
  const own = [];
  Object.defineProperties(note, { isContentEditable: { value: true }, innerText: { get: () => shows() } });
  document.execCommand = (name, _, text) => { if (name === "insertText") own.push(text); };
  const safari = await startSafari({ sites: { "https://mail.test/new": { vars: { document, window, Event, InputEvent, Node, navigator, location: { hostname: "mail.test" } }, elements: { "#note": editor } } } });
  t.after(() => safari.close());
  const { receipt } = JSON.parse((await safari.call("safari_new_tab", { url: "https://mail.test/new" })).text);
  const fill = async (value) => (await safari.call("safari_fill_form", { receipt, fields: [{ selector: "#note", value }] })).text;
  assert.match(await fill("Dear Ann,\n\nuntil Monday."), /^Filled: #note/);
  assert.deepEqual(own, ["Dear Ann,\n\nuntil Monday."]);
  // One line needs no second look, and an editor that shows the lines has them.
  await fill("Dear Ann");
  shows = () => editor.value;
  await fill("Dear Ann,\nuntil Monday.");
  assert.equal(own.length, 1);
});
