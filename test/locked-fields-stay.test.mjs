#!/usr/bin/env node
/**
 * What a person cannot type into, safari_type_text and safari_clear_field leave alone: a read-only price and a field that is
 * switched off were overwritten, and sent with the form. A field with a maxlength takes as much as it takes from a
 * keyboard, and the answer says what stands there when that is not simply the text that was given.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { inEveryWay } from "./hand-lab.mjs";
import { likeAMac } from "./typing-lab.mjs";

const LOCKED = `<input id="price" readonly value="100.00"><input id="code" disabled value="AB12"><fieldset disabled><input id="set" value="CD34"></fieldset>
  <textarea id="terms" readonly>30 days</textarea><select id="city"><option>Haifa</option></select><input id="before" value="mine">`;
const HOLDS = ["price", "code", "set", "terms", "city", "before"];

test("a locked field is not typed into and not cleared, and neither is the one that had the caret", async () => {
  await inEveryWay(LOCKED, async (lab, way) => {
    likeAMac(lab.window);
    const holds = () => HOLDS.map((id) => lab.$(`#${id}`).value);
    const was = holds();
    lab.$("#before").focus();
    for (const type of ["type_text", ...(way === "a frame" ? [] : ["clear_field"])]) {
      const nothing = type === "type_text" ? "typed" : "cleared";
      for (const [id, why] of [["price", "is read-only"], ["terms", "is read-only"], ["code", "is switched off"], ["set", "is switched off"], ["city", "is"]]) {
        assert.match(await lab.run(type, { selector: `#${id}`, text: "9" }), new RegExp(`^Nothing was ${nothing}: #${id} ${why}`));
        assert.deepEqual(holds(), was, `${type} #${id}`);
      }
    }
  });
});

test("maxlength holds for typed text, and maxlength=-1 is no limit", async () => {
  await inEveryWay(`<input id="zip" maxlength="5"><input id="free" maxlength="-1">`, async (lab) => {
    likeAMac(lab.window);
    await lab.run("type_text", { selector: "#zip", text: "1234567" });
    assert.equal(lab.$("#zip").value, "12345");
    assert.match(await lab.run("type_text", { selector: "#zip", text: "8" }), /^The field took nothing of the text/);
    await lab.run("type_text", { selector: "#free", text: "1234567" });
    assert.equal(lab.$("#free").value, "1234567");
  }, ["the bridge", "a frame", "a closed shadow root"]);
});

test("the answer says what the field holds when that is not simply the text that was typed, and never a password", async () => {
  await inEveryWay(`<input id="name" value="Dana"><input id="zip" maxlength="5"><input id="pass" type="password" value="open"><input id="card" autocomplete="cc-number" value="4">`, async (lab) => {
    likeAMac(lab.window);
    assert.equal(await lab.run("type_text", { selector: "#name", text: " Levi" }), 'Typed 5 chars. The field now holds "Dana Levi"');
    assert.equal(await lab.run("type_text", { selector: "#zip", text: "1234567" }), 'Typed 7 chars. The field now holds "12345"');
    assert.equal(await lab.run("type_text", { selector: "#pass", text: "sesame" }), "Typed 6 chars. The field now holds 10 characters");
    assert.equal(await lab.run("type_text", { selector: "#card", text: "2424" }), "Typed 4 chars. The field now holds 5 characters");
  }, ["the bridge", "a frame"]);
});
