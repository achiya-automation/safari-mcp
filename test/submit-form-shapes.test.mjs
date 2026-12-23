#!/usr/bin/env node
/**
 * safari_fill_and_submit presses only a button that surely sends the filled fields.
 *
 * It took the first submit button of the form, which is the search in the header where ASP.NET wraps one form around the
 * whole page, and without a form any lone button on the page: "Deactivate account" in another section was pressed, and the
 * reply was a success. Each shape here stands with the labels of five languages. The letters are escapes, and what they
 * say is in the same place of the English row.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { pageLab } from "./page-lab.mjs";

const LABELS = {
  English: { login: "Log in", forgot: "Forgot password?", back: "Back", next: "Next", cancel: "Cancel", save: "Save changes", update: "Update", search: "Search", subscribe: "Subscribe", logout: "Log out", show: "Show password", leave: "Delete account" },
  Hebrew: {
    login: "\u05D4\u05EA\u05D7\u05D1\u05E8\u05D5\u05EA", forgot: "\u05E9\u05DB\u05D7\u05EA\u05D9 \u05E1\u05D9\u05E1\u05DE\u05D4", back: "\u05D7\u05D6\u05E8\u05D4", next: "\u05D4\u05D1\u05D0",
    cancel: "\u05D1\u05D9\u05D8\u05D5\u05DC", save: "\u05E9\u05DE\u05D9\u05E8\u05EA \u05E9\u05D9\u05E0\u05D5\u05D9\u05D9\u05DD", update: "\u05E2\u05D3\u05DB\u05D5\u05DF", search: "\u05D7\u05D9\u05E4\u05D5\u05E9",
    subscribe: "\u05D4\u05E8\u05E9\u05DE\u05D4", logout: "\u05D4\u05EA\u05E0\u05EA\u05E7\u05D5\u05EA", show: "\u05D4\u05E6\u05D2 \u05E1\u05D9\u05E1\u05DE\u05D4", leave: "\u05DE\u05D7\u05D9\u05E7\u05EA \u05D7\u05E9\u05D1\u05D5\u05DF",
  },
  Arabic: {
    login: "\u062A\u0633\u062C\u064A\u0644 \u0627\u0644\u062F\u062E\u0648\u0644", forgot: "\u0647\u0644 \u0646\u0633\u064A\u062A \u0643\u0644\u0645\u0629 \u0627\u0644\u0645\u0631\u0648\u0631\u061F", back: "\u0631\u062C\u0648\u0639",
    next: "\u0627\u0644\u062A\u0627\u0644\u064A", cancel: "\u0625\u0644\u063A\u0627\u0621", save: "\u062D\u0641\u0638 \u0627\u0644\u062A\u063A\u064A\u064A\u0631\u0627\u062A", update: "\u062A\u062D\u062F\u064A\u062B", search: "\u0628\u062D\u062B",
    subscribe: "\u0627\u0634\u062A\u0631\u0627\u0643", logout: "\u062A\u0633\u062C\u064A\u0644 \u0627\u0644\u062E\u0631\u0648\u062C", show: "\u0625\u0638\u0647\u0627\u0631 \u0643\u0644\u0645\u0629 \u0627\u0644\u0645\u0631\u0648\u0631", leave: "\u062D\u0630\u0641 \u0627\u0644\u062D\u0633\u0627\u0628",
  },
  German: { login: "Anmelden", forgot: "Passwort vergessen?", back: "Zur\u00FCck", next: "Weiter", cancel: "Abbrechen", save: "\u00C4nderungen speichern", update: "Aktualisieren", search: "Suchen", subscribe: "Newsletter abonnieren", logout: "Abmelden", show: "Passwort anzeigen", leave: "Konto l\u00F6schen" },
  Japanese: {
    login: "\u30ED\u30B0\u30A4\u30F3", forgot: "\u30D1\u30B9\u30EF\u30FC\u30C9\u3092\u5FD8\u308C\u305F\u5834\u5408", back: "\u623B\u308B", next: "\u6B21\u3078", cancel: "\u30AD\u30E3\u30F3\u30BB\u30EB", save: "\u5909\u66F4\u3092\u4FDD\u5B58",
    update: "\u66F4\u65B0", search: "\u691C\u7D22", subscribe: "\u8CFC\u8AAD\u3059\u308B", logout: "\u30ED\u30B0\u30A2\u30A6\u30C8", show: "\u30D1\u30B9\u30EF\u30FC\u30C9\u3092\u8868\u793A", leave: "\u30A2\u30AB\u30A6\u30F3\u30C8\u3092\u524A\u9664",
  },
};

// Fills `fields` and gives the ids of what was pressed, the forms that were submitted, and what the tool said.
async function submit(body, fields, { prepare = () => {}, ...more } = {}) {
  const { document, window, tools } = pageLab(`<!doctype html><body>${body}</body>`, ["fillAndSubmit"], { asOneLine: true });
  const pressed = [];
  const sent = [];
  document.addEventListener("click", (event) => pressed.push(event.target.id || event.target.textContent), true);
  document.addEventListener("submit", (event) => { event.preventDefault(); sent.push(event.target.id); }, true);
  prepare(window);
  const said = await tools.fillAndSubmit({ fields: fields.map((selector) => ({ selector, value: "x" })), ...more }).then(JSON.parse, (err) => err.message);
  return { pressed, sent, said };
}

const icon = "<svg></svg>";
const button = (id, label, more = "") => `<button id="${id}" ${more}>${label}</button>`;
const plain = 'type="button"';

for (const [language, says] of Object.entries(LABELS)) {
  // name of the shape: [the page, the fields, the id of the button that sends them, or null when none may be pressed]
  const shapes = {
    "a login whose other button is for a forgotten password": [
      `<form><input id="user"><input id="pass" type="password">${button("lost", says.forgot)}${button("go", says.login)}</form>`, ["#user", "#pass"], "go"],
    "the same without a form": [
      `<div><input id="user"><div><input id="pass" type="password">${button("eye", says.show, plain)}</div>${button("lost", says.forgot, plain)}${button("go", says.login, plain)}</div>`, ["#user", "#pass"], "go"],
    "a login over the newsletter of the footer": [
      `<div><div><input id="user"><input id="pass" type="password">${button("go", says.login, plain)}</div><footer><input id="mail" type="email">${button("news", says.subscribe, plain)}</footer></div>`, ["#user", "#pass"], "go"],
    "the newsletter of the footer under a login": [
      `<div><div><input id="user"><input id="pass" type="password">${button("go", says.login, plain)}</div><footer><input id="mail" type="email">${button("news", says.subscribe, plain)}</footer></div>`, ["#mail"], "news"],
    "a step of a wizard": [
      `<form><input id="a">${button("back", says.back)}${button("next", says.next)}</form>`, ["#a"], "next"],
    "a step of a wizard without a form": [
      `<div><div><input id="a"></div><div>${button("back", says.back, plain)}${button("next", says.next, plain)}</div></div>`, ["#a"], "next"],
    "a dialog over a page with a button of its own": [
      `<div role="dialog"><section><input id="a"></section><footer>${button("no", says.cancel, plain)}${button("yes", says.save, plain)}</footer></div><div>${button("far", says.search, plain)}</div>`, ["#a"], "yes"],
    "a dialog that only its class calls so": [
      `<div class="modal"><div class="modal-dialog"><div class="modal-body"><input id="a"></div><div class="modal-footer">${button("yes", says.save, plain)}${button("no", says.cancel, plain)}</div></div></div><div>${button("far", says.search, plain)}</div>`, ["#a"], "yes"],
    "one row of a table with a button in each": [
      `<form><table><tr><td><input id="q1"></td><td>${button("u1", says.update)}</td></tr><tr><td><input id="q2"></td><td>${button("u2", says.update)}</td></tr></table>${button("all", says.next)}</form>`, ["#q2"], "u2"],
    "one row of a table without a form": [
      `<table><tr><td><input id="q1"></td><td>${button("u1", says.update, plain)}</td></tr><tr><td><input id="q2"></td><td>${button("u2", says.update, plain)}</td></tr></table>`, ["#q2"], "u2"],
    "a search with a picture for a button": [
      `<form><input id="q" type="search"><button id="go">${icon}</button></form>`, ["#q"], "go"],
    "a search with a picture for a button, without a form": [
      `<div><input id="q" type="search"><button type="button" id="go" aria-label="${says.search}">${icon}</button></div>`, ["#q"], "go"],
    "one form around the whole page": [
      `<form id="page"><div><input id="q">${button("find", says.search)}${button("out", says.logout)}<button id="bars">${icon}</button></div><div><input id="user"><input id="pass" type="password">${button("go", says.login)}</div><div><input id="mail">${button("news", says.subscribe)}</div></form>`,
      ["#user", "#pass"], "go"],
    "one form around the whole page, whose search is folded in": [
      `<form id="page"><header><input id="q" style="display:none">${button("find", says.search)}</header><main><input id="user"><input id="pass" type="password">${button("go", says.login)}</main></form>`, ["#user", "#pass"], "go"],
    "one form around the whole page, with a link that sends the login": [
      `<form id="page"><header><input id="q">${button("find", says.search)}<button id="bars">${icon}</button></header><div><input id="user"><input id="pass" type="password"><a id="go" href="javascript:void(0)">${says.login}</a></div></form>`, ["#user", "#pass"], "go"],
    "a lone button that leaves or destroys": [
      `<div><input id="a">${button("bad", says.leave, plain)}</div>`, ["#a"], null],
    "a lone button that leaves, in another section": [
      `<section><input id="a"></section><section>${button("bad", says.logout, plain)}</section>`, ["#a"], null],
    "a button that sends the fields of another section": [
      `<section><input id="a"></section><section>${button("bad", says.subscribe, plain)}</section>`, ["#a"], null],
  };
  test(`the button that sends the fields is found, or none is pressed: ${language}`, async () => {
    for (const [name, [page, fields, wanted]] of Object.entries(shapes)) {
      const { pressed, said } = await submit(page, fields);
      assert.deepEqual(pressed, wanted ? [wanted] : [], `${name}: ${said.clicked || said}`);
      if (!wanted) assert.match(said, /^Nothing was submitted: /, name);
    }
  });
}

test("a button whose words do not say that it sends is not pressed, and the reply gives its selector", async () => {
  const other = ["Deactivate account", "Discard", "Log out", "Leave group", "Decline", "Revoke access", "Erase everything", "Pay now", "Copy", "Download", "Buy", "Unfriend", "Call",
    "Send later", "Search by voice", "Add photo", "Continue with Google", "Go premium", "Report a problem", "Tallenna"];
  for (const says of other) {
    const beside = await submit(`<div><input id="a">${button("b", says, plain)}</div>`, ["#a"]);
    assert.deepEqual(beside.pressed, [], says);
    assert.match(beside.said, /^Nothing was submitted: the fields are in no form, and /, says);
  }
  // It asks once, and the selector it gives sends the fields.
  const page = `<div><input id="a"><p><button type="button">Pay now</button></p><p><button type="button">Buy</button></p></div>`;
  const { said } = await submit(page, ["#a"]);
  const named = Array.from(said.matchAll(/BUTTON "([^"]+)" \(([^,]+)\)/g), ([, label, selector]) => [label, selector]);
  assert.deepEqual(named.map(([label]) => label), ["Pay now", "Buy"], said);
  assert.deepEqual((await submit(page, ["#a"], { submitSelector: named[1][1] })).pressed, ["Buy"]);
});

test("of two buttons that submit the form, only one that says it sends all of it is taken for sure", async () => {
  const press = async (inside, fields) => (await submit(`<form id="f">${inside}</form>`, fields)).pressed;
  assert.deepEqual(await press(`<input id="a">${button("one", "Tarkista")}${button("two", "Send")}`, ["#a"]), ["two"], "the other says nothing that is known");
  assert.deepEqual(await press(`<input id="a">${button("one", "Takaisin")}${button("two", "Seuraava")}`, ["#a"]), [], "neither does");
  assert.deepEqual(await press(`<input id="name"><p><input id="coupon">${button("apply", "Apply")}</p>${button("order", "Order")}`, ["#name", "#coupon"]), [], "one of them belongs to one field");
  assert.deepEqual(await press(`<input id="name"><p><input id="coupon">${button("apply", "Apply")}</p>${button("order", "Order")}`, ["#name"]), ["order"]);
  assert.deepEqual(await press(`<input id="name"><p><input id="coupon">${button("apply", "Apply")}</p>${button("order", "Order")}`, ["#coupon"]), ["apply"]);
});

test("the button of a form is not pressed for fields that stand outside it", async () => {
  const { pressed, said } = await submit(`<div><input id="a"><form><input name="q" style="display:none">${button("find", "Search")}</form></div>`, ["#a"]);
  assert.deepEqual(pressed, []);
  assert.match(said, /^Nothing was submitted: the fields are in no form, and no button near them looks like the one that sends them\./);
});

test("a form whose only button leaves is not submitted with it", async () => {
  const { pressed, sent, said } = await submit(`<form><input id="pass" type="password">${button("gone", "Delete my account")}</form>`, ["#pass"]);
  assert.deepEqual([pressed, sent], [[], []]);
  assert.match(said, /^Nothing was submitted: the form has no other button to send it than BUTTON "Delete my account" \(#gone\)\.\n/);
});

test("ASP.NET's own word for what Enter presses is taken", async () => {
  const login = `<div onkeypress="javascript:return WebForm_FireDefaultButton(event, 'ctl00_btnLogin')"><input id="user"><a id="ctl00_btnLogin" href="javascript:void(0)">Tunnusta</a></div>`;
  const { pressed } = await submit(`<form id="page"><header><input id="q">${button("find", "Search")}</header>${login}</form>`, ["#user"]);
  assert.deepEqual(pressed, ["ctl00_btnLogin"]);
});

test("a form around the whole page is not sent by the hidden search of its header", async () => {
  const page = `<form id="page"><header style="display:none"><input id="q">${button("find", "Search")}</header><main><input id="a"></main></form>`;
  assert.deepEqual((await submit(page, ["#a"])).pressed, []);
});
