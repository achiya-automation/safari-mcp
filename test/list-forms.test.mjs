/**
 * safari_detect_forms: every field of a page with a selector that leads to that field and to no other, the form it belongs
 * to, and the buttons that send that form.
 *
 * It gave "#:r1:" and "#form:street", which are no selectors, and the same one for every radio button and for the same field
 * of two forms. It told {} for a form's address when a field was called "action", and left out a field that a form="…"
 * attribute ties to its form, one in a web component or a frame, and one beside the only form of the page.
 *
 * Run:  node --test test/list-forms.test.mjs
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { pageLab } from "./page-lab.mjs";

async function detect(html, prepare = () => {}, asOneLine = false) {
  const { document, window, tools } = pageLab(html, ["detectForms"], { url: "https://shop.example/order", asOneLine });
  prepare(document, window);
  return { document, window, forms: JSON.parse(await tools.detectForms()) };
}
const names = (form) => form.fields.map((field) => field.name || field.id);

test("each selector leads to the field that it stands with, whatever the page calls its fields", async () => {
  const { document, forms } = await detect(`<form id="f1"><label for=":r1:">Mail</label><input id=":r1:"><input id="form:street"><input id="1st"><input name="user[name]"><input name='a"b'><input>
    <input type="radio" name="size" value="small" checked><input type="radio" name="size" value="large"><textarea></textarea><select><option>x</select></form>`);
  const expected = [...document.querySelectorAll("input,textarea,select")];
  assert.equal(forms.length, 1);
  assert.deepEqual(forms[0].fields.map(({ selector }) => [...document.querySelectorAll(selector)]), expected.map((el) => [el]));
  assert.deepEqual(forms[0].fields.slice(0, 3).map(({ selector }) => selector), ['[id=":r1:"]', '[id="form:street"]', '[id="1st"]']);
  // What the radio buttons say is which one is chosen. Before, both had [name="size"].
  assert.deepEqual(forms[0].fields.filter(({ type }) => type === "radio").map(({ value, checked, selector }) => [value, checked, selector]),
    [["small", true, 'input[name="size"][value="small"]'], ["large", false, 'input[name="size"][value="large"]']]);
});

test("two forms with the same fields: each selector leads into its own form", async () => {
  const fields = '<input name="mail"><input name="pw" type="password"><button>Go</button>';
  const { document, forms } = await detect(`<div><form action="/login">${fields}</form></div><div><form action="/join">${fields}</form></div>`);
  assert.deepEqual(forms.map(({ action }) => action), ["https://shop.example/login", "https://shop.example/join"]);
  forms.forEach((form, at) => {
    const own = document.forms[at];
    assert.deepEqual(form.fields.map(({ selector }) => [...document.querySelectorAll(selector)]), [...own.querySelectorAll("input")].map((el) => [el]));
    assert.deepEqual([...document.querySelectorAll(form.submit[0].selector)], [own.querySelector("button")]);
  });
});

// In a browser form.action is the field called "action", when there is one. jsdom has only the form's own properties.
const asInABrowser = (document) => {
  for (const form of document.forms) for (const field of [...form.elements]) if (field.name) Object.defineProperty(form, field.name, { value: field, configurable: true });
};

test("a form whose fields are called action, id, method, children and the like is told in words", async () => {
  const called = ["action", "id", "method", "elements", "children", "submit", "querySelector", "querySelectorAll", "form"];
  const { forms } = await detect(`<form id="booking" method="post" action="/book">${called.map((name) => `<input name="${name}">`).join("")}<button>Book</button></form>`, asInABrowser);
  assert.deepEqual({ ...forms[0], fields: names(forms[0]) }, {
    index: 0, action: "https://shop.example/book", method: "post", id: "booking", fieldCount: called.length, fields: called,
    hasSubmit: true, submit: [{ text: "Book", selector: "button" }],
  });
  // The way down to a field without a name of its own goes through such a form as well.
  const twice = await detect(`${'<section><form><input name="children"><input name="room"><input name="room"></form></section>'.repeat(2)}`, asInABrowser);
  const expected = [...twice.document.querySelectorAll("input")];
  assert.deepEqual(twice.forms.flatMap((form) => form.fields).map(({ selector }) => [...twice.document.querySelectorAll(selector)]), expected.map((el) => [el]));
});

test("a field and a button belong to the form that their form attribute names", async () => {
  const { forms } = await detect(`<form id="cart"><input name="qty"></form><input form="cart" name="coupon" placeholder="Coupon"><button form="cart" name="buy">Buy now</button><button>Menu</button>`);
  assert.deepEqual([forms.length, names(forms[0]), forms[0].hasSubmit, forms[0].submit], [1, ["qty", "coupon"], true, [{ text: "Buy now", selector: '[name="buy"]' }]]);
});

test("the fields that no form holds are told too, also on a page that has a form", async () => {
  const login = '<div><input id="user"><input type="password" id="pw"><input type="checkbox" name="stay" checked><button>Log in</button></div>';
  const alone = await detect(login);
  assert.deepEqual(alone.forms.map((form) => [form.action, form.method, form.fieldCount, names(form)]), [["(no form tag)", "", 3, ["user", "pw", "stay"]]]);
  const beside = await detect(`<form action="/search"><input name="q"></form>${login}`);
  assert.deepEqual(beside.forms.map((form) => [form.index, form.action, names(form)]), [[0, "https://shop.example/search", ["q"]], [1, "(no form tag)", ["user", "pw", "stay"]]]);
  assert.deepEqual((await detect("<h1>Nothing to fill in</h1>")).forms, []);
});

test("fields in web components and in a frame of the site are told, with their form", async () => {
  const { document, forms } = await detect('<form action="/order"><my-field id="a"></my-field><my-field id="b"></my-field><my-field name="street"></my-field><input name="note"></form><my-login></my-login><iframe></iframe>', (page) => {
    const into = (host, html) => { host.attachShadow({ mode: "open" }).innerHTML = html; };
    into(page.getElementById("a"), '<input class="inner">');
    into(page.getElementById("b"), '<input class="inner">');
    into(page.querySelector("[name=street]"), '<input name="street">');
    into(page.querySelector("my-login"), '<form action="/login"><input name="user"><input name="note"><button>Log in</button></form>');
    page.querySelector("iframe").contentDocument.body.innerHTML = '<form action="https://shop.example/pay"><input name="card"></form>';
  });
  assert.deepEqual(forms.map(({ action, fieldCount }) => [action, fieldCount]), [["https://shop.example/order", 4], ["https://shop.example/login", 2], ["https://shop.example/pay", 1]]);
  const [order, login, pay] = forms;
  assert.deepEqual([order.fields[0].selector, login.fields[0].selector, pay.fields[0].selector], ['[name="note"]', '[name="user"]', '[name="card"]']);
  // The component around a field often has its name too.
  assert.equal(order.fields.find(({ name }) => name === "street").selector, 'input[name="street"]');
  // Two components of one kind: a selector would lead to the first of them. A "note" of the login is not the one of the order.
  for (const field of order.fields.filter(({ name }) => !name)) assert.deepEqual([field.selector, field.note], [null, "No selector leads to it alone. Take its ref from safari_snapshot."]);
  assert.notEqual(login.fields[1].selector, '[name="note"]');
  assert.equal(document.querySelectorAll('[name="note"]').length, 1);
});

test("a field is told with the words beside it, whether it is ticked or switched off, and not with what it hides", async () => {
  const { forms } = await detect(`<form><input type="hidden" name="token" value="t"><label>City <select name="city"><option>Haifa</option><option selected>Acre</option></select></label>
    <span id="who">Full name</span><input name="n" aria-labelledby="who" value="${"x".repeat(80)}" required><label><input type="checkbox" name="news"> Send me news</label>
    <fieldset disabled><input name="old"></fieldset><input type="password" name="pw" value="made-up"><input name="cc" autocomplete="cc-number" value="4111">
    <input type="submit" value="Order"><input type="image" alt="Pay" name="pay"><input type="reset"><button type="button">Help</button><my-button type="submit">Send</my-button></form>`, undefined, true);
  const [form] = forms;
  const field = (name) => form.fields.find((one) => one.name === name);
  assert.deepEqual([field("city").label, field("city").value, field("n").label, field("n").value.length, field("n").required], ["City", "Acre", "Full name", 50, true]);
  assert.deepEqual([field("news").label, field("news").checked, field("old").disabled, "disabled" in field("n"), "label" in field("old")], ["Send me news", false, true, false, false]);
  assert.deepEqual([field("pw").value, field("cc").value], ["[redacted 7 chars]", "[redacted 4 chars]"]);
  // A button is no field, and what the page fills in by itself comes last.
  assert.deepEqual([form.fieldCount, names(form)], [7, ["city", "n", "news", "old", "pw", "cc", "token"]]);
  assert.deepEqual(form.submit, [{ text: "Order", selector: 'input[type="submit"]' }, { text: "Pay", selector: '[name="pay"]' }, { text: "Send", selector: 'my-button[type="submit"]' }]);
});
