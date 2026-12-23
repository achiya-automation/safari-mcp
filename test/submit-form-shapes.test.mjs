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
    "ASP.NET's form around the whole page, where a link saves and the one button is about something else": [
      `<form id="page"><input type="hidden" name="__VIEWSTATE" value="1"><div><h1>1</h1><input id="a"><a id="go" href="javascript:__doPostBack('a','')">${says.save}</a></div><div>${button("bad", "Empty basket")}</div></form>`, ["#a"], "go"],
    "the same with the button in the box of the fields": [
      `<form id="page"><input type="hidden" name="__EVENTTARGET"><div><input id="a"><a id="go" href="javascript:__doPostBack('a','')">${says.save}</a>${button("bad", "Empty basket", 'type="submit"')}</div></form>`, ["#a"], "go"],
    "JSF's form around the whole page, where a link saves and the one button searches": [
      `<form id="page"><div><input id="q">${button("find", says.search)}</div><div><input id="a"><input id="b"><a id="go" href="#" onclick="return false">${says.save}</a></div><input type="hidden" name="javax.faces.ViewState" value="1"></form>`, ["#a", "#b"], "go"],
    "the same with a button for another language": [
      `<form id="page"><div>${button("lang", "Deutsch")}</div><div><input id="a"><a id="go" href="#" onclick="return false">${says.save}</a></div><input type="hidden" name="jakarta.faces.ViewState" value="1"></form>`, ["#a"], "go"],
    "a form whose one submit button cancels": [
      `<form><input id="a">${button("no", says.cancel)}${button("yes", says.save, plain)}</form>`, ["#a"], "yes"],
    "a form in steps, whose submit button waits for the last one": [
      `<form><div><input id="a">${button("on", says.next, plain)}</div><div style="display:none"><input id="pay">${button("early", says.save)}</div></form>`, ["#a"], "on"],
    "the same, with the button itself hidden": [
      `<form><input id="a">${button("on", says.next, plain)}${button("early", says.save, 'type="submit" style="display:none"')}</form>`, ["#a"], "on"],
    "a form with a hidden question before it deletes": [
      `<form><input id="a">${button("go", says.save, plain)}<div style="display:none">${button("bad", "Yes, delete it")}</div></form>`, ["#a"], "go"],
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

test("the one button of a form is pressed, also when it only shows or fetches something", async () => {
  // Each of these stood in the list of what leaves, and the form was refused, although it has no other button.
  for (const says of ["Show results", "View offers", "Download the guide", "Open account", "Unsubscribe", "Report a problem", "Edit profile", "Print label", "Share", "Upload", "Get a quote", "Tallenna",
    "Ergebnisse anzeigen", "Afficher les r\u00E9sultats", "Mostrar resultados", "\u05D4\u05E6\u05D2 \u05EA\u05D5\u05E6\u05D0\u05D5\u05EA", "\u041F\u043E\u043A\u0430\u0437\u0430\u0442\u044C", "\u8868\u793A\u3059\u308B", "\u663E\u793A\u7ED3\u679C"]) {
    assert.deepEqual((await submit(`<form><input id="a"><input id="b">${button("go", says)}</form>`, ["#a"])).pressed, ["go"], says);
    assert.deepEqual((await submit(`<form><input type="hidden" name="javax.faces.ViewState"><input id="a"><input id="b">${button("go", says)}</form>`, ["#a", "#b"])).pressed, ["go"], `${says}, in a form of JSF`);
    // Without a form nothing says that it belongs to the fields. The reply names it.
    const bare = await submit(`<div><input id="a">${button("go", says, plain)}</div>`, ["#a"]);
    assert.deepEqual(bare.pressed, [], says);
    assert.ok(bare.said.includes(`BUTTON "${says}" (#go)`), bare.said);
  }
  // Beside one that sends, it is not the one.
  assert.deepEqual((await submit(`<form><input id="a">${button("look", "Preview")}${button("go", "Tallenna")}</form>`, ["#a"])).pressed, ["go"]);
});

test("a button that saves and then does something more saves", async () => {
  // The three of an older Django. Enter presses the first one.
  const all = ["Save and add another", "Save and continue editing", "SAVE"].map((says, i) => button(`b${i}`, says)).join("");
  assert.deepEqual((await submit(`<form><input id="a"><input id="b">${all}</form>`, ["#a", "#b"])).pressed, ["b0"]);
  assert.deepEqual((await submit(`<div><input id="a">${button("x", "Add another", plain)}</div>`, ["#a"])).pressed, []);
});

test("a button beside the one field that was given has to say that it sends", async () => {
  // Each stands in a box with the field, and the button of the whole form below it.
  for (const helper of ["+", "Find address", "Disconnect", "Generate", "Check availability", "Swap origin and destination", "Redeem"]) {
    const { pressed, sent, said } = await submit(`<form id="f"><input id="name"><div><input id="a">${button("help", helper)}</div>${button("go", "Save changes")}</form>`, ["#a"]);
    assert.deepEqual([pressed, sent], [[], []], helper);
    assert.ok(said.startsWith(`Nothing was submitted: the form has more than one button that sends it: BUTTON "${helper}" (#help), BUTTON "Save changes" (#go).`), said);
  }
});

test("a search goes as Enter sends it, whatever its buttons say", async () => {
  const google = (more, first = "Google Search", second = "I'm Feeling Lucky") => `<div><form id="f" ${more}><textarea id="q"></textarea><center><input type="submit" id="go" value="${first}"><input type="submit" id="luck" value="${second}"></center></form></div>`;
  assert.deepEqual((await submit(google('action="/search"'), ["#q"])).pressed, ["go"]);
  assert.deepEqual((await submit(google('action="/search" method="GET"', "Buscar con Google", "Voy a tener suerte"), ["#q"])).pressed, ["go"]);
  // What a form that posts does cannot be taken back, and a form without an address belongs to a script.
  assert.deepEqual((await submit(google('action="/search" method="post"'), ["#q"])).pressed, []);
  for (const none of ["", 'action=""', 'action="#"', 'action="javascript:void(0)"']) assert.deepEqual((await submit(google(none), ["#q"])).pressed, [], none);
});

test("a submit button that nobody sees is pressed only when nothing on show could be meant", async () => {
  const press = async (inside) => (await submit(`<form id="f"><input id="a"><input id="b">${inside}</form>`, ["#a", "#b"]));
  const hidden = 'type="submit" style="display:none"';
  assert.deepEqual((await press(`${button("enter", "Log in", hidden)}<div>Log in</div>`)).pressed, ["enter"], "a login that a drawn button sends");
  assert.deepEqual((await press(`<input id="enter" ${hidden}>${button("sms", "Send code", plain)}`)).pressed, ["enter"], "one without a word is there for Enter");
  const asks = await press(`${button("bad", "Yes, delete it", hidden)}${button("go", "Tallenna", plain)}`);
  assert.deepEqual(asks.pressed, []);
  assert.match(asks.said, /^Nothing was submitted: nobody sees the form's submit button now, and it is not certain that a button near them sends them: BUTTON "Tallenna" \(#go\)\./);
  const only = await press(`<div style="display:none">${button("bad", "Delete project")}</div>`);
  assert.deepEqual(only.pressed, []);
  assert.match(only.said, /^Nothing was submitted: nobody sees the form's submit button now: BUTTON "Delete project" \(#bad\)\./);
});

test("in a page-wide form a button that says nothing is pressed only when no link could be meant", async () => {
  const state = '<input type="hidden" name="__VIEWSTATE" value="1">';
  const link = `<a id="link" href="javascript:__doPostBack('a','')">Tallenna</a>`;
  const both = await submit(`<form>${state}<div><input id="a">${link}${button("bad", "Tyhjenn\u00E4")}</div></form>`, ["#a"]);
  assert.deepEqual(both.pressed, []);
  assert.ok(both.said.startsWith('Nothing was submitted: the fields are in one form with the whole page, and it is not certain that a button near them sends them: A "Tallenna" (#link), BUTTON "Tyhjenn\u00E4" (#bad).'), both.said);
  // One above the fields is the page's own.
  const above = await submit(`<form>${state}<div>${button("bad", "Deutsch")}</div><input id="a">${link}</form>`, ["#a"]);
  assert.deepEqual(above.pressed, []);
  assert.ok(above.said.includes('BUTTON "Deutsch" (#bad), A "Tallenna" (#link)'), above.said);
  const alone = await submit(`<form>${state}<div>${button("bad", "Deutsch")}</div><input id="a"></form>`, ["#a"]);
  assert.deepEqual(alone.pressed, []);
  assert.match(alone.said, /^Nothing was submitted: the fields are in one form with the whole page, and the only button near them stands above them: BUTTON "Deutsch" \(#bad\)\./);
  // A link to another page, and one of an ordinary form that a script listens to, are links.
  for (const other of ['href="/other"', 'href="#" onclick="return false"']) {
    assert.deepEqual((await submit(`<form><input id="a"><a id="link" ${other}>${LABELS.English.save}</a>${button("go", "Tallenna")}</form>`, ["#a"])).pressed, ["go"], other);
    const none = await submit(`<form><input id="a"><input id="b"><a id="link" ${other}>${LABELS.English.save}</a></form>`, ["#a", "#b"]);
    assert.deepEqual(none.pressed, [], other);
    assert.match(none.said, /^Nothing was submitted: the form has no submit button\./);
  }
});

test("a button counts by the words that stand on it, where it stands, and by what it is", async () => {
  const loose = (inside, fields = ["#a"], more = {}) => submit(`<div><input id="a">${inside}</div>`, fields, more);
  // The letters of an icon font are a picture, and what only a screen reader gets does not stand there.
  assert.deepEqual((await loose(button("x", '<i style="font-family:\'Material Icons\'">add</i>Valikko', plain))).pressed, []);
  assert.deepEqual((await loose(button("go", '<i style="font-family:\'Material Symbols Outlined\'">undo</i>Save', plain))).pressed, ["go"]);
  assert.deepEqual((await loose(button("go", '<span style="position:absolute;width:1px">Close and</span>Save', plain))).pressed, ["go"]);
  // What opens a menu or switches something, or empties the fields, sends nothing.
  for (const kind of ['aria-expanded="false"', 'aria-haspopup="menu"', 'aria-pressed="false"', 'aria-checked="false"', 'aria-selected="false"', 'type="reset"']) {
    const { pressed, said } = await loose(button("x", "Send", kind));
    assert.deepEqual(pressed, [], kind);
    assert.match(said, /^Nothing was submitted: the fields are in no form, and no button near them looks like the one that sends them\. There is only BUTTON "Send" \(#x\)\./);
  }
  // Of two that submit, the one below the fields is meant.
  assert.deepEqual((await submit(`<form>${button("top", "Valikko")}<input id="a"><input id="b">${button("go", "Tallenna")}</form>`, ["#a", "#b"])).pressed, ["go"]);
  // A dialog that only its class calls one: what stands behind it is not asked.
  const dialog = await submit(`<div class="Modal__box"><div><input id="a"></div>${button("own", "Tallenna", plain)}</div>${button("behind", "Send", plain)}`, ["#a"]);
  assert.deepEqual(dialog.pressed, []);
  assert.ok(dialog.said.includes('BUTTON "Tallenna" (#own)') && !dialog.said.includes("#behind"), dialog.said);
  // Beside the menu of the page, "OK" answers its cookies, and "Send" is one of several.
  const page = (more) => submit(`<nav>Menu</nav><div><input id="a"></div><div>${more}</div>`, ["#a"]);
  assert.deepEqual((await page(button("ok", "OK", plain))).pressed, []);
  assert.deepEqual((await page(button("send", "Send", plain) + button("chat", "Valikko", plain))).pressed, []);
  assert.deepEqual((await page(button("send", "Send", plain))).pressed, ["send"]);
  // Enter in a list sends no form.
  const list = await submit(`<form id="f"><input id="a"><select id="b"><option>x</option></select></form>`, ["#a", "#b"]);
  assert.deepEqual([list.pressed, list.sent], [[], []]);
  assert.match(list.said, /^Nothing was submitted: the form has no submit button\./);
  assert.deepEqual((await submit(`<form id="f"><select id="b"><option>x</option></select><input id="a"></form>`, ["#b", "#a"])).sent, ["f"]);
  // A component that is switched off as a whole, around a button that does not know it.
  const off = await loose(`<my-button id="w" aria-disabled="true">${button("in", "Save", plain)}</my-button>`, ["#a"], { submitSelector: "my-button" });
  assert.deepEqual(off.pressed, []);
  assert.match(off.said, /^No button was pressed: BUTTON "Save" is disabled\./);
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
