#!/usr/bin/env node
/**
 * safari_fill_and_submit submits the form it has filled.
 *
 * Without submitSelector it clicked the first submit button of the document. On most pages that is the search box in the
 * header: the login stayed filled and unsent, the page went to a search, and the reply was the same as after a login. It
 * was the same reply, too, when submitSelector named nothing on the page and nothing was clicked at all.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { pageLab } from "./page-lab.mjs";

const HEADER = `<header><button id="menu">Menu</button><form id="search" action="/search"><input name="q"><button>Search</button></form></header>`;

// Fills `fields` on the page and gives what was pressed, what was submitted, and what the tool said.
async function submit(body, fields, { submitSelector, prepare = () => {}, ...lab } = {}) {
  const { document, window, tools } = pageLab(`<!doctype html><body>${body}</body>`, ["fillAndSubmit"], lab);
  const pressed = [];
  const sent = [];
  document.addEventListener("click", (event) => pressed.push(event.target.id || event.target.textContent), true);
  document.addEventListener("submit", (event) => { event.preventDefault(); sent.push(event.target.id); }, true);
  prepare(window);
  const said = await tools.fillAndSubmit({ fields: fields.map((selector) => ({ selector, value: "x" })), submitSelector })
    .then(JSON.parse, (err) => err.message);
  return { pressed, sent, said };
}

const LOGIN = `<form id="login"><input id="user"><input id="pass" type="password"><button id="go">Log in</button></form>`;

for (const way of ["the extension", "AppleScript"]) {
  test(`the form of the filled fields is submitted, not the first one of the page, through ${way}`, async () => {
    const { pressed, sent, said } = await submit(`${HEADER}<main>${LOGIN}</main>`, ["#user", "#pass"], { asOneLine: way === "AppleScript" });
    assert.deepEqual(pressed, ["go"]);
    assert.deepEqual(sent, ["login"]);
    assert.deepEqual(said, { title: "", url: "https://example.com/", clicked: 'BUTTON "Log in"' });
  });
}

test("the form's button is the one that Enter would press", async () => {
  const form = (inside, after = "") => `${HEADER}<form id="f"><input id="a"><input id="b">${inside}</form>${after}`;
  const press = async (...page) => (await submit(form(...page), ["#a", "#b"])).pressed;
  assert.deepEqual(await press(`<button type="button" id="no">Preview</button><button id="draft">Save draft</button><button id="send">Send</button>`), ["draft"], "the first that submits");
  assert.deepEqual(await press(`<input type="image" id="arrow" alt="Go">`), ["arrow"]);
  assert.deepEqual(await press("", `<button form="f" id="outside">Send</button>`), ["outside"], "a button outside the form that belongs to it");
  assert.deepEqual(await press(`<input type="submit" id="hidden" style="display:none"><a role="button" id="link">Send</a>`), ["hidden"], "Enter presses a hidden one as well");
  assert.deepEqual(await press(`<sl-button type="submit" id="own">Send</sl-button>`), ["own"], "an element of the page's own that submits");
});

test("the field filled last says which form it is", async () => {
  const two = `<form id="one"><input id="a"><button>One</button></form><form id="two"><input id="b"><button>Two</button></form>`;
  assert.deepEqual((await submit(two, ["#a", "#b"])).sent, ["two"]);
  assert.deepEqual((await submit(two, ["#b", "#a"])).sent, ["one"]);
});

test("a form without a submit button goes as Enter sends it, or by its one button", async () => {
  const one = await submit(`${HEADER}<form id="f"><input id="a" type="search"></form>`, ["#a"]);
  assert.deepEqual([one.pressed, one.sent], [[], ["f"]]);
  assert.equal(one.said.clicked, "no button: the form has none, so it was submitted as Enter would");

  const button = await submit(`${HEADER}<form id="f"><input id="a"><input id="b"><button type="button" id="save">Save</button><button type="button" aria-haspopup="menu">More</button></form>`, ["#a", "#b"]);
  assert.deepEqual(button.pressed, ["save"]);

  const both = await submit(`${HEADER}<form id="f"><input id="a"><button type="button" id="join">Subscribe</button></form>`, ["#a"]);
  assert.deepEqual([both.pressed, both.sent], [[], []]);
  assert.match(both.said, /^Nothing was submitted: the form has no submit button, and Enter would send it as well as BUTTON "Subscribe"\.\nFilled: #a\nSay which button sends them with submitSelector, or click it with safari_click\.$/);

  const none = await submit(`${HEADER}<form id="f"><input id="a"><input id="b"></form>`, ["#a", "#b"]);
  assert.deepEqual([none.pressed, none.sent], [[], []]);
  assert.match(none.said, /^Nothing was submitted: the form has no submit button\.\nFilled: #a, #b\n/);
});

test("fields that no form holds are sent by the nearest button", async () => {
  const card = await submit(`${HEADER}<div><div><input id="a"></div><div><input id="b"></div><button type="button" id="join">Join</button></div><button id="far">Chat</button>`, ["#a", "#b"]);
  assert.deepEqual(card.pressed, ["join"]);

  // The button inside the field's own box shows the password. It is nearer than the one that logs in.
  const eye = await submit(`<div><div><input id="pass" type="password"><button type="button" aria-label="Show password" id="eye">o</button></div><div role="button" id="in">Log in</div></div>`, ["#pass"]);
  assert.deepEqual(eye.pressed, ["in"]);

  const cancel = await submit(`<div><input id="a"><button id="no">Cancel</button><button id="yes">Save</button></div>`, ["#a"]);
  assert.deepEqual(cancel.pressed, ["yes"]);

  const wrapped = await submit(`<div><input id="a"><app-button><button id="ok">Save</button></app-button></div>`, ["#a"]);
  assert.deepEqual(wrapped.pressed, ["ok"], "a wrapper that calls itself a button is not a second one");

  // Of two, the one that submits by its type.
  const typed = await submit(`<div><input id="a"><button type="button" id="look">Preview</button><button type="submit" id="send">Send</button></div>`, ["#a"]);
  assert.deepEqual(typed.pressed, ["send"]);
});

test("where more than one button could send the fields, nothing is pressed and the reply names them", async () => {
  const { pressed, sent, said } = await submit(`${HEADER}<div><input id="a"><button type="button">Save</button><button type="button">Publish</button></div>`, ["#a"]);
  assert.deepEqual([pressed, sent], [[], []]);
  assert.match(said, /^Nothing was submitted: the fields are in no form, and more than one button near them could send them: BUTTON "Save", BUTTON "Publish"\.\nFilled: #a\nSay which button/);
});

test("a button elsewhere on the page is not taken for the one that sends the fields", async () => {
  // Enter sends a line of a chat like this one. Its page has one more button: the menu above, the consent below.
  const menu = await submit(`<header><button>Account</button></header><div><input id="line"></div>`, ["#line"]);
  assert.deepEqual(menu.pressed, []);
  assert.match(menu.said, /the only button near them stands above them: BUTTON "Account"/);

  for (const part of ["main", 'div role="dialog"']) {
    const outside = await submit(`<${part}><input id="line"></${part.split(" ")[0]}><div><button>Accept</button></div>`, ["#line"]);
    assert.deepEqual(outside.pressed, [], `out of <${part}>`);
    assert.match(outside.said, /no button near them looks like the one that sends them/);
  }

  const hidden = await submit(`<div><input id="a"><button style="display:none">Delete all</button><p style="display:none"><button>Old</button></p></div>`, ["#a"]);
  assert.deepEqual(hidden.pressed, []);
});

test("a button that shows no word is pressed only when its type or its name says that it sends", async () => {
  // An eye, a clip, a microphone, a bin: on a page in another language the name does not tell this script what it does.
  const icon = (name, type = "button") => `<button type="${type}"${name && ` aria-label="${name}"`} id="icon"><svg></svg></button>`;
  const beside = (button) => submit(`${HEADER}<div><div><input id="pass" type="password">${button}</div><button id="in">Anmelden</button></div>`, ["#pass"]);
  for (const button of [icon("Passwort anzeigen"), icon(""), icon("Search by voice"), icon("Send later"), icon("").replace("<svg></svg>", "\u{1F441}"),
    icon("").replace("<svg></svg>", '<i style="font-family: Material Icons">visibility</i>'),
    icon("").replace("<svg></svg>", '<svg></svg><span style="position: absolute; width: 1px">Passwort anzeigen</span>')]) {
    const { pressed, said } = await beside(button);
    assert.deepEqual(pressed, [], button);
    assert.match(said, /^Nothing was submitted: the fields are in no form, and the one button near the fields is a picture whose name does not say that it sends them: BUTTON ".*"\.\nFilled: #pass\n/u);
  }
  for (const button of [icon("Send"), icon("Send message"), icon("Log in"), icon("Senden", "submit"), icon("").replace("<svg></svg>", '<i style="font-family: Material Icons">send</i>'),
    icon("").replace("<svg></svg>", '<svg></svg> <span style="font-family: system-ui, Arial, Segoe UI Symbol">Senden</span>')]) {
    assert.deepEqual((await beside(button)).pressed, ["icon"], button);
  }
  // In a form that has no submit button, and where Enter does not send, it is the same.
  const form = await submit(`<form><input id="a"><input id="b">${icon("Datei anh\u00E4ngen")}</form>`, ["#a", "#b"]);
  assert.deepEqual(form.pressed, []);
  assert.match(form.said, /^Nothing was submitted: the form has no submit button, and the one button near the fields is a picture/);

  // Nor does a clip become the one that sends because its page left out the type and the other button has one.
  const two = await submit(`<div><input id="a"><button id="clip"><svg></svg></button><button type="button">Senden</button></div>`, ["#a"]);
  assert.deepEqual(two.pressed, []);
  assert.match(two.said, /more than one button near them could send them: BUTTON "", BUTTON "Senden"\./);
});

test("a button that asks about a forgotten password is not the one that logs in", async () => {
  const lost = await submit(`<div><div><input id="pass" type="password"><button type="button">Forgot password?</button></div><button id="in">Log in</button></div>`, ["#pass"]);
  assert.deepEqual(lost.pressed, ["in"]);
});

test("a button that is disabled is not pressed, and the reply says it is", async () => {
  const off = async (page, submitSelector) => {
    const { pressed, said } = await submit(page, ["#a"], { submitSelector });
    assert.deepEqual(pressed, []);
    assert.match(String(said), /^Nothing was submitted: BUTTON "Send" is disabled\.\nFilled: #a\nThe page wants something else first: see what with safari_snapshot, then press the button with safari_click\.$/);
  };
  await off(`<form><input id="a"><button disabled>Send</button><button>Send later</button></form>`);
  await off(`<form><input id="a"><button aria-disabled="true">Send</button></form>`);
  await off(`<div><input id="a"><button disabled>Send</button></div>`);
  await off(`<form><input id="a"><button>Search</button></form><button id="send" disabled>Send</button>`, "#send");
});

test("a button that the page switches on a moment after the typing is waited for", async () => {
  const { pressed, said } = await submit(`<form><input id="a"><button id="send" disabled>Send</button></form>`, ["#a"], {
    prepare: ({ document }) => document.getElementById("a").addEventListener("input", () => setTimeout(() => { document.getElementById("send").disabled = false; }, 400)),
    setTimeout: (done, ms) => (ms <= 1000 ? setTimeout(done, ms) : 0), // in this test the tool's short waits last as long as they say
  });
  assert.deepEqual([pressed, said.clicked], [["send"], 'BUTTON "Send"']);
});

test("a form that the browser holds back is not reported as sent", async () => {
  const terms = `<form id="f"><input id="a"><input type="checkbox" name="terms" required><button>Join</button></form>`;
  const { pressed, sent, said } = await submit(terms, ["#a"]);
  assert.deepEqual([pressed, sent], [["Join"], []]);
  assert.match(said, /^Nothing was submitted: BUTTON "Join" was pressed, but the browser holds the form back while a field is not valid: terms \(.*\)\.\nFilled: #a\nCorrect that field and call again\.$/);

  const agreed = await submit(terms, ["#a"], { prepare: (window) => { window.document.querySelector("[name=terms]").checked = true; } });
  assert.deepEqual(agreed.sent, ["f"]);
  // A page that takes the click itself sends what it likes: the browser holds nothing back there.
  const own = await submit(terms, ["#a"], { prepare: (window) => window.document.querySelector("form button").addEventListener("click", (e) => e.preventDefault()) });
  assert.equal(own.said.clicked, 'BUTTON "Join"');
});

test("submitSelector names the button, and one that names nothing is an error", async () => {
  const there = await submit(`${HEADER}${LOGIN}<a id="other">Log in as a guest</a>`, ["#user"], { submitSelector: "#other" });
  assert.deepEqual(there.pressed, ["other"]);
  assert.equal(there.said.clicked, 'A "Log in as a guest"');

  const gone = await submit(`${HEADER}${LOGIN}`, ["#user"], { submitSelector: "#login > .send" });
  assert.deepEqual([gone.pressed, gone.sent], [[], []]);
  assert.match(gone.said, /^Nothing was submitted: nothing on the page matches the submitSelector #login > \.send\.\nFilled: #user\n/);
});

test("fields inside a web component are sent by the form around it, or by the button beside them", async () => {
  const withInside = (html) => ({
    prepare: (window) => {
      const inside = window.document.querySelector("my-part").attachShadow({ mode: "open" });
      inside.innerHTML = html;
      window.mcpCollectRoots = () => [window.document, inside]; // as the helpers of safari.js give it
      inside.addEventListener("click", (event) => { window.inside = event.target.id; });
    },
  });
  const form = await submit(`${HEADER}<form id="f"><my-part></my-part><button>Send</button></form>`, ["#inner"], withInside(`<input id="inner">`));
  assert.deepEqual(form.sent, ["f"]);

  const beside = await submit(`${HEADER}<my-part></my-part><button>Chat</button>`, ["#inner"], withInside(`<input id="inner"><button id="send">Send</button>`));
  assert.equal(beside.said.clicked, 'BUTTON "Send"');

  const outside = await submit(`${HEADER}<div><my-part></my-part><button id="next">Next</button></div>`, ["#inner"], withInside(`<input id="inner">`));
  assert.deepEqual(outside.pressed, ["next"]);
});

test("a pause that begins while the fields are filled keeps the form from being sent", async () => {
  const { document, tools } = pageLab(LOGIN, ["fillAndSubmit", "setPauseCheck"]);
  const sent = [];
  let paused = false;
  document.addEventListener("submit", (event) => { event.preventDefault(); sent.push(event.target.id); });
  document.getElementById("pass").addEventListener("change", () => { paused = true; });
  await tools.setPauseCheck(async () => { if (paused) throw new Error("paused"); });
  await assert.rejects(tools.fillAndSubmit({ fields: ["#user", "#pass"].map((selector) => ({ selector, value: "x" })) }), /^Error: paused$/);
  assert.deepEqual([document.getElementById("pass").value, sent], ["x", []]);
});
