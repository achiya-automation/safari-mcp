#!/usr/bin/env node
/**
 * What safari_fill does to a field that is no plain text, in each of the ways into a page (extension/hand.js).
 *
 * Measured in WebKit on 2026-12-23: every one of these was called "Filled". "true" became the value of a check box and left
 * it unchecked. "25/12/2026" emptied a date, "1,000" an amount, and "70" became 10 on a range that ends there. A field that
 * the page keeps locked took a price that no person could have written.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { inEveryWay, WAYS } from "./hand-lab.mjs";

const HEARD = ["input", "change", "click"];
/** Where the bridge is gone the answer comes before the page is touched, and says so. */
const says = (way, answer, words) => assert.match(String(answer), way === "the bridge is gone" ? /^(?:Scheduled|Element)/ : words);

test("a box is pressed, and only when it stands otherwise", () => inEveryWay(
  `<input id="gift" type="checkbox" value="yes"><input id="offers" type="checkbox" checked>
   <input id="small" type="radio" name="size" value="small" checked><input id="large" type="radio" name="size" value="large">`,
  async (lab, way) => {
    const { $, seen } = lab;
    const fill = (selector, value) => lab.run("fill", { selector, value });
    lab.hears("#gift", "click", "input", "change");
    says(way, await fill("#gift", "true"), /^Checked: INPUT$/);
    assert.deepEqual([$("#gift").checked, $("#gift").value, ...seen], [true, "yes", "click #gift", "input #gift", "change #gift"]);
    for (const same of ["yes", "ON", "1", "checked"]) says(way, await fill("#gift", same), /^Checked: INPUT, as it was before$/);
    assert.match(await fill("#gift", "maybe"), /^Element is not fillable with "maybe": it is a check box and takes true or false/);
    assert.equal(seen.length, 3);
    for (const [i, off] of ["false", "no", "off", "0", "unchecked"].entries()) {
      $("#offers").checked = true;
      says(way, await fill("#offers", off), /^Unchecked: INPUT$/);
      assert.equal($("#offers").checked, false, `${i}: ${off}`);
    }

    says(way, await fill("#large", "true"), /^Checked: INPUT$/);
    assert.deepEqual([$("#large").checked, $("#small").checked, $("#large").value], [true, false, "large"]);
    assert.match(await fill("#large", "false"), /^Element is not fillable with "false": a radio button goes off only when another one is chosen/);
    assert.match(await fill("#small", "small"), /it is a radio button and takes true or false/);
    assert.equal($("#large").checked, true);
  }));

test("a value that the field would drop is not written, and the answer tells the form it takes", () => inEveryWay(
  `<input id="day" type="date" value="2026-12-24"><input id="at" type="time"><input id="when" type="datetime-local">
   <input id="amount" type="number"><input id="seats" type="range" min="0" max="10" step="1" value="5"><input id="paint" type="color" value="#0000ff">
   <input id="card" type="number" autocomplete="cc-number" value="4111111111111111">`,
  async (lab, way) => {
    const { $, seen } = lab;
    const fill = (selector, value) => lab.run("fill", { selector, value });
    lab.hears("input", ...HEARD);
    for (const [selector, wrong, words] of [
      ["#day", "25/12/2026", /with "25\/12\/2026"\. It was left alone and holds "2026-12-24" now: a date is written 2026-12-25$/],
      ["#at", "2:30 PM", /is empty now: a time is written 14:30$/],
      ["#when", "2026-12-25", /is empty now: a date with its time is written 2026-12-25T14:30$/],
      ["#amount", "1,000", /is empty now: a number is written 1000 or 12\.5$/],
      ["#seats", "70", /holds "5" now: it goes from 0 to 10 in steps of 1$/],
      ["#paint", "sunset", /holds "#0000ff" now: a colour is written #ff8800$/],
      ["#card", "4111 1111", /with \[redacted 9 chars\]\. It was left alone and holds \[redacted 16 chars\] now/],
    ]) {
      const before = $(selector).value, answer = await fill(selector, wrong);
      assert.match(answer, /^Element is not fillable with /);
      assert.match(answer, words);
      assert.equal($(selector).value, before);
    }
    assert.deepEqual(seen, []);

    for (const [selector, right, held = right] of [
      ["#day", "2026-12-25"], ["#day", ""], ["#at", "14:30"], ["#at", " 14:30:00 ", "14:30:00"], ["#when", "2026-12-25T14:30"], ["#when", "2026-12-25 14:30", "2026-12-25T14:30"],
      ["#amount", "1000"], ["#amount", "-12.50"], ["#amount", ""], ["#seats", "7"], ["#paint", "#FF8800", "#ff8800"], ["#paint", "#000000"],
    ]) {
      says(way, await fill(selector, right), /^Filled INPUT: /);
      assert.equal($(selector).value, held, `${selector} ${right}`);
    }
  }));

test("a page that makes something else of an amount is not called filled", () => inEveryWay(
  '<input id="seats" type="number">', async (lab) => {
    const seats = lab.$("#seats");
    seats.addEventListener("input", () => { if (seats.value > 10) seats.value = "10"; });
    assert.match(await lab.run("fill", { selector: "#seats", value: "42" }), /^Element is not fillable with "42"\. The page made something else of it, and it holds "10" now$/);
    assert.match(await lab.run("fill", { selector: "#seats", value: "7" }), /^Filled INPUT: 1 chars$/);
  }, WAYS.filter((way) => way !== "the bridge is gone")));

test("a field that the page has locked stays as it is", () => inEveryWay(
  `<input id="price" readonly value="100.00"><textarea id="terms" readonly>30 days</textarea><input id="day" type="date" readonly value="2026-12-24">
   <input id="code" disabled value="AB12"><fieldset disabled><input id="inside" value="AB12"></fieldset>`,
  async (lab) => {
    lab.hears("input, textarea", ...HEARD);
    for (const [id, words] of [["price", /^Element is not fillable: the page has locked it/], ["terms", /^Element is not fillable: the page has locked it/],
      ["day", /press it with safari_click and choose there$/], ["code", /^Element is DISABLED \u2014 cannot fill: the page has locked it$/], ["inside", /^Element is DISABLED/]]) {
      const before = lab.$(`#${id}`).value;
      assert.match(await lab.run("fill", { selector: `#${id}`, value: "2026-12-25" }), words, id);
      assert.equal(lab.$(`#${id}`).value, before, id);
    }
    assert.deepEqual(lab.seen, []);
  }));

// Sites keep a field read-only until it has the focus, so that Safari fills nothing in by itself, and a second field switched
// off until the first one is left. A person's press is all it takes.
test("a field that opens when a person presses it is filled", () => inEveryWay(
  '<input id="mail" readonly><input id="country"><input id="city" disabled>', async (lab, way) => {
    const { $ } = lab;
    lab.behind();
    $("#mail").addEventListener("focus", () => { $("#mail").readOnly = false; });
    $("#country").addEventListener("blur", () => { $("#city").disabled = false; });
    for (const [id, value] of [["mail", "dana@example.org"], ["country", "Israel"], ["city", "Haifa"]]) {
      says(way, await lab.run("fill", { selector: `#${id}`, value }), /^Filled/);
      assert.equal($(`#${id}`).value, value);
    }
  }));

test("a box that the page keeps as it was is not called checked", () => inEveryWay(
  '<input id="terms" type="checkbox">', async (lab) => {
    lab.$("#terms").addEventListener("click", (event) => event.preventDefault());
    assert.match(await lab.run("fill", { selector: "#terms", value: "true" }),
      /^Element is not fillable: a check box was pressed, and it is still unchecked\. Look at the page before you press it again$/);
  }, WAYS.filter((way) => way !== "the bridge is gone")));
