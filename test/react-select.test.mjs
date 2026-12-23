/**
 * safari_react_select_set and safari_react_select_list_options, over lists that stand in the page as react-select 5 puts
 * them there: the list is a class component with its props of now, its parts are given `options` and `selectProps` too, its
 * input has an `onChange` about typing, and what an element holds is one of two fibers that React renews in turns.
 *
 * An option that was switched off was chosen. In a list for several choices the new choice took the place of the ones that
 * were there. The input of the list, which is what a snapshot names, failed with the page's own exception. And "selected"
 * was said of a choice the page had refused.
 *
 * Run:  node --test test/react-select.test.mjs
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { pageLab } from "./page-lab.mjs";

const DEFAULTS = { isMulti: false, isDisabled: false, isOptionDisabled: (o) => Boolean(o.isDisabled), getOptionLabel: (o) => o.label, getOptionValue: (o) => o.value };
const [RED, GREEN, BLUE, YELLOW] = [{ label: "Red", value: "r" }, { label: "Green", value: "g" }, { label: "Blue", value: "b", isDisabled: true }, { label: "Yellow", value: "y" }];
const COLOURS = [RED, GREEN, BLUE, YELLOW];
// What a script of the page made is of the page's own Array and Object.
const plain = (made) => JSON.parse(JSON.stringify(made));

/**
 * A page with one list. `takes` is what the page makes of a value it is handed. The list is drawn anew after the tool has
 * looked at it once: its short waits pass at once here (whole-safari.mjs), so that no clock decides who is first.
 */
function page({ options = COLOURS, value = null, takes = (handed) => handed, asOneLine = false, ...given } = {}) {
  const { document, tools } = pageLab(`<div id="box" class="s__control"><input id="typing" role="combobox"></div>`, ["reactSelectSet", "reactSelectListOptions"], { asOneLine });
  const list = { setState() {}, props: null }, turns = [{ stateNode: list, return: null }, { stateNode: list, return: null }];
  const here = { holds: value, handed: [] };
  let drawn = 0;
  const draw = () => {
    const onChange = (next, action) => { here.handed.push([next, action]); here.holds = takes(next, here.holds); setImmediate(setImmediate, draw); };
    list.props = { ...DEFAULTS, name: "colour", ...given, options, value: here.holds, onChange };
    turns[drawn++ % 2].memoizedProps = list.props;
    const part = { memoizedProps: { options, isMulti: list.props.isMulti, selectProps: list.props }, return: turns[0] };
    const typing = { memoizedProps: { ...part.memoizedProps, onChange: (event) => event.currentTarget.value }, return: part };
    document.getElementById("box").__reactFiber$a = { memoizedProps: {}, return: part };
    document.getElementById("typing").__reactFiber$a = { memoizedProps: { type: "text" }, return: typing };
  };
  draw();
  const set = async (name, selector = "#box") => JSON.parse(await tools.reactSelectSet({ selector, value: name }));
  return Object.assign(here, { document, tools, set, options: async () => JSON.parse(await tools.reactSelectListOptions({ selector: "#box" })) });
}

test("an option is chosen by its label in any case, and handed to the page as a click hands it", async () => {
  const one = page();
  assert.deepEqual(await one.set("green"), { ok: true, selected: "Green" });
  assert.deepEqual(plain(one.handed), [[GREEN, { action: "select-option", option: GREEN, name: "colour" }]]);
});

test("an option that is switched off is not chosen, and the answer names those that can be", async () => {
  const one = page();
  const said = await one.set("Blue");
  assert.deepEqual([said.ok, said.available, one.handed], [false, ["Red", "Green", "Yellow"], []]);
  assert.match(said.error, /switched off .*nothing was chosen/);
});

for (const asOneLine of [false, true]) {
  test(`in a list for several choices each call adds one${asOneLine ? ", also through AppleScript" : ""}`, async () => {
    const many = page({ isMulti: true, value: [RED], asOneLine });
    assert.deepEqual(await many.set("Green"), { ok: true, selected: "Green", chosen: ["Red", "Green"] });
    // Now the elements hold what the list was before Green.
    assert.deepEqual(await many.set("Yellow"), { ok: true, selected: "Yellow", chosen: ["Red", "Green", "Yellow"] });
    assert.deepEqual(plain(many.holds), [RED, GREEN, YELLOW]);
  });
}

test("an option that is chosen already stays chosen: a second click would take it away", async () => {
  const many = page({ isMulti: true, value: [RED, GREEN] });
  assert.deepEqual(await many.set("Red"), { ok: true, selected: "Red", note: "It was chosen already.", chosen: ["Red", "Green"] });
  assert.deepEqual(many.handed, []);
});

test("the page's own rule says what is switched off, and a list that is switched off takes nothing", async () => {
  const two = page({ isMulti: true, value: [RED], isOptionDisabled: (option, chosen) => chosen.length >= 2 });
  assert.equal((await two.set("Green")).ok, true);
  assert.match((await two.set("Yellow")).error, /switched off/);
  assert.equal((await two.set("Green")).note, "It was chosen already.");
  assert.deepEqual(plain(two.holds), [RED, GREEN]);
  const off = page({ isDisabled: true });
  assert.match((await off.set("Red")).error, /list is switched off, so nothing was chosen/);
  assert.deepEqual(off.handed, []);
});

test("the input of a list, which is what a snapshot names, leads to the list and not to its own typing", async () => {
  const one = page();
  assert.deepEqual(await one.set("Yellow", "#typing"), { ok: true, selected: "Yellow" });
  assert.equal(one.holds, YELLOW);
});

test("a page can name its options in its own way: by other fields, by a flag beside the name, in two lines", async () => {
  const flag = { type: "span", props: { children: [{ type: "img", props: { src: "/il.png" } }, "Israel"] } };
  const own = page({ options: [{ id: 1, name: "2" }, { id: 2, name: "Haifa" }, { id: 3, name: flag }, { id: 4, name: "Two\nlines" }], getOptionLabel: (o) => o.name, getOptionValue: (o) => o.id });
  for (const [name, id] of [["Haifa", 2], ["2", 1], ["3", 3], ["Israel", 3], ["two lines", 4], ["Two\nlines", 4]]) {
    assert.equal((await own.set(name)).ok, true, name);
    assert.equal(own.holds.id, id, name);
  }
  assert.deepEqual((await own.options()).options, [{ label: "2", value: 1 }, { label: "Haifa", value: 2 }, { label: "Israel", value: 3 }, { label: "Two\nlines", value: 4, chosen: true }]);
});

test("what is said to be selected is what the list shows", async () => {
  const refuses = page({ value: RED, takes: (handed, held) => held });
  const said = await refuses.set("Green");
  assert.deepEqual([said.ok, refuses.handed.length], [false, 1]);
  assert.match(said.error, /handed "Green" and shows "Red": the page has not taken the choice/);
  // A list that only hands its choices on, to a table below it, is empty again each time.
  const empties = page({ takes: () => null });
  const emptied = await empties.set("Green");
  assert.equal(emptied.ok, true);
  assert.match(emptied.note, /shows no choice now/);
});

test("the options say which are chosen and which are switched off", async () => {
  const many = page({ isMulti: true, value: [YELLOW], options: [{ label: "Warm", options: [RED, YELLOW] }, { label: "Cold", options: [BLUE] }] });
  assert.deepEqual(await many.options(), { ok: true, total: 3, options: [{ label: "Red", value: "r" }, { label: "Yellow", value: "y", chosen: true }, { label: "Blue", value: "b", disabled: true }] });
});

test("a component that only passes options on is handed one choice as before, and never one in place of several", async () => {
  for (const isMulti of [false, true]) {
    const { document, tools } = pageLab(`<label id="row">Colour</label>`, ["reactSelectSet"]);
    const handed = [];
    document.getElementById("row").__reactFiber$a = { memoizedProps: {}, return: { memoizedProps: { options: COLOURS, isMulti, value: ["r"], onChange: (value) => handed.push(value) }, return: null } };
    const said = JSON.parse(await tools.reactSelectSet({ selector: "#row", value: "Green" }));
    assert.deepEqual([said.ok, handed], isMulti ? [false, []] : [true, [GREEN]]);
    if (isMulti) assert.match(said.error, /takes several choices.*nothing was chosen/);
  }
});
