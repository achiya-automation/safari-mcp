#!/usr/bin/env node
/**
 * An element keeps its ref for as long as it is on the page and in its row, and a ref never leads to
 * another one.
 *
 * Each snapshot used to take all refs off the page and give new ones, so a ref from an earlier look
 * was dead, also when the later look was at one dialog, and an open dialog's own refs were dead at
 * once. A page can also carry the mark of a ref elsewhere: it clones a row to make a new one, or
 * makes a list what the server sent and drops what it does not know. snapshot-refs.js keeps a book
 * of what was given to which element, and every lookup asks it first.
 *
 * Runs the extension's page function, its commands in the whole background, and the tools of the
 * whole safari.js, over jsdom pages, and the server over MCP with an extension that a test makes up. The extension has a world of its own in every page, as in
 * Safari: the same document, and none of the page's variables.
 *
 * Run:  node --test --test-force-exit test/snapshot-refs.test.mjs
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { JSDOM } from "jsdom";
import { diffSnapshots } from "../src/snapshot-diff.js";
import { openRefBook } from "../src/snapshot-refs.js";
import { fakeSafari, startBridge, startExtension } from "./extension-lab.mjs";
import { startSafari } from "./fake-extension.mjs";
import { mac } from "./fake-mac.mjs";
import { wholeSafari } from "./whole-safari.mjs";

const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");
const BACKGROUND = read("../extension/background.js");
const COMMAND_CONTENT = read("../extension/hand.js") + read("../extension/command-content.js");

const LOOK = (() => {
  const begin = BACKGROUND.indexOf("(rootSelector, snapshotGen) => {", BACKGROUND.indexOf('case "snapshot":'));
  return BACKGROUND.slice(begin, BACKGROUND.indexOf("}, [payload.selector || null", begin) + 1);
})();

function layout(window) {
  const { Element, document } = window;
  Element.prototype.getBoundingClientRect = () => ({ left: 0, top: 0, right: 40, bottom: 20, x: 0, y: 0, width: 40, height: 20 });
  Element.prototype.getClientRects = function () { return [this.getBoundingClientRect()]; };
  Element.prototype.getAnimations = () => [];
  Element.prototype.scrollIntoView = () => {};
  document.elementFromPoint = () => null;
  return window;
}

function open(body, url = "https://app.example/") {
  const window = layout(new JSDOM(`<body>${body}</body>`, { url, runScripts: "outside-only", pretendToBeVisual: true }).window);
  const { document } = window;
  const look = (gen, selector = null) => String(window.eval(`(${LOOK})(${JSON.stringify(selector)}, ${gen})`));
  /** The elements that carry the mark of a ref after the page was asked for it. */
  const carries = (ref, page = document) => {
    page.dispatchEvent(new page.defaultView.InputEvent("__mcp_ref", { data: ref, cancelable: true }));
    return [...page.querySelectorAll(`[data-mcp-ref="${ref}"]`)];
  };
  return { window, document, look, carries };
}

/** The ref in front of these words. */
const refOf = (snapshot, words) => new RegExp(`ref="?([\\w-]+)"?[^>\\n]*[>"]${words}`).exec(snapshot)?.[1];

// ---------- the book ----------

test("an element keeps its ref in every later snapshot, and a new one gets a number nobody had", () => {
  const { document, look } = open('<h1>Inbox</h1><button id="a">Compose</button><a href="/1">One</a><a id="b" href="/2">Two</a>');
  const first = look(3);
  assert.deepEqual(first.match(/ ref="[^"]+"/g), [' ref="3_1"', ' ref="3_2"', ' ref="3_3"']);
  assert.equal(look(4), first);

  document.getElementById("a").insertAdjacentHTML("beforebegin", '<button>New</button>');
  const third = look(5);
  assert.equal(refOf(third, "New"), "3_4", "the first in the page is the last that was given");
  assert.equal(diffSnapshots(first, third), 'Changes since the previous snapshot (1 added, 0 removed):\n+ <button ref="3_4">New</button>');

  // The number of an element that is gone is not given again.
  document.getElementById("b").remove();
  document.body.insertAdjacentHTML("beforeend", '<a href="/3">Three</a>');
  assert.equal(refOf(look(6), "Three"), "3_5");
});

test("a look at one part of the page takes nothing from the rest", () => {
  const { document, look, carries } = open('<button id="a">Outside</button><div id="part"><button>Inside</button></div>');
  const all = look(3);
  const part = look(4, "#part");
  assert.equal(refOf(part, "Inside"), refOf(all, "Inside"));
  assert.deepEqual(carries(refOf(all, "Outside")), [document.getElementById("a")]);
});

test("an open dialog, which a snapshot shows first and again in its place, has one ref for both", () => {
  const { document, look, carries } = open('<button>Behind</button><div role="dialog"><button id="yes">Yes, delete</button></div>');
  document.querySelector("div").getBoundingClientRect = () => ({ left: 0, top: 0, right: 400, bottom: 200, x: 0, y: 0, width: 400, height: 200 });
  const refs = look(3).match(/ref="[^"]+"(?=[^>]*>Yes, delete)/g);
  assert.equal(refs.length, 2);
  assert.equal(new Set(refs).size, 1);
  assert.deepEqual(carries(refs[0].slice(5, -1)), [document.getElementById("yes")]);
});

test("a copy of an element gets a ref of its own, wherever it stands", () => {
  const { document, look, carries } = open('<ul><li id="row"><button>Delete</button> Ada</li></ul>');
  const ref = refOf(look(3), "Delete");
  const row = document.getElementById("row");
  const [before, after] = [row.cloneNode(true), row.cloneNode(true)];
  row.before(before);
  row.after(after);
  assert.equal(document.querySelectorAll(`[data-mcp-ref="${ref}"]`).length, 3, "the page copied the mark");
  assert.deepEqual(carries(ref), [row.firstChild]);
  assert.deepEqual(look(4).match(/ref="[^"]+"(?=[^>]*>Delete)/g), ['ref="3_2"', 'ref="3_1"', 'ref="3_3"']);

  // The one that had it is gone: a copy does not take its place.
  row.remove();
  assert.deepEqual(carries(ref), []);
  document.querySelector("ul").innerHTML += "<li>Bob</li>"; // makes every row anew, marks and all
  assert.deepEqual(carries("3_2"), []);
  assert.deepEqual(look(5).match(/ref="[^"]+"(?=[^>]*>Delete)/g), ['ref="3_4"', 'ref="3_5"']);
});

test("an element whose mark the page took off, or that left the page and came back, is still found", () => {
  const { document, look, carries } = open('<ul id="list"><li><button id="b">Delete</button></li></ul>');
  const ref = refOf(look(3), "Delete");
  const button = document.getElementById("b");
  button.removeAttribute("data-mcp-ref"); // as a morph does that makes the row what the server sent
  assert.deepEqual(carries(ref), [button]);
  const row = button.parentNode;
  row.remove();
  assert.deepEqual(carries(ref), []);
  assert.doesNotMatch(look(4), /Delete/);
  document.getElementById("list").append(row);
  assert.deepEqual(carries(ref), [button]);
  assert.equal(refOf(look(5), "Delete"), ref);
});

test("a frame and a web component keep the refs of their elements too", () => {
  const { window, document, look, carries } = open('<div id="open"></div><div id="closed"></div><iframe></iframe><button>Top</button>');
  const roots = { open: document.getElementById("open").attachShadow({ mode: "open" }), closed: document.getElementById("closed").attachShadow({ mode: "closed" }) };
  for (const [name, root] of Object.entries(roots)) root.innerHTML = `<button>In the ${name} one</button>`;
  window.__mcpGetShadowRoot = (el) => (el.id === "closed" ? roots.closed : el.shadowRoot); // content.js
  const first = look(3);
  for (const [name, root] of Object.entries(roots)) {
    const ref = refOf(first, `In the ${name} one`);
    const button = root.querySelector("button");
    root.prepend(button.cloneNode(true)); // the copy comes first
    carries(ref);
    assert.deepEqual([...root.querySelectorAll(`[data-mcp-ref="${ref}"]`)], [button], name);
  }

  const frame = layout(/** @type {any} */ (document.querySelector("iframe")).contentWindow);
  frame.document.body.innerHTML = "<button>In the frame</button>";
  const inFrame = (gen) => String(frame.eval(`(${LOOK})(null, ${gen})`));
  const ref = refOf(inFrame(3), "In the frame");
  assert.match(ref, /^3_\w{7}_1$/, "a frame's refs carry its own name");
  assert.equal(refOf(inFrame(4), "In the frame"), ref);
  assert.deepEqual(carries(ref, frame.document), [frame.document.querySelector("button")]);

  // What the page shows of the frame's content is a copy: the frame's ref leads into the frame.
  document.body.insertAdjacentHTML("afterbegin", frame.document.body.innerHTML);
  assert.equal(document.querySelectorAll(`[data-mcp-ref="${ref}"]`).length, 1);
  assert.deepEqual(carries(ref), []);
});

test("two worlds that both took the same snapshot give no ref twice, and each finds its own", () => {
  const { window, document, carries } = open('<button id="a">Save</button>');
  // Safari gives a script that hangs in the page's world a second chance in the extension's: both may end up running.
  const other = new Function("window", "document", "InputEvent", `return ${openRefBook}`)({}, document, window.InputEvent);
  const a = document.getElementById("a");
  const mine = window.eval(`(${openRefBook})(3, "")`)(a);
  const theirs = other(3, "")(a);
  assert.equal(mine, "3_1");
  assert.match(theirs, /^3_\w{7}_1$/);
  for (const ref of [mine, theirs, mine]) assert.deepEqual(carries(ref), [a]);
});

test("a page that writes itself anew is still the page, and answers after the next look", () => {
  const { window, document, look, carries } = open("<button>Old</button>");
  look(3);
  document.open();
  document.write("<body><button>New</button></body>");
  document.close();
  layout(window);
  const ref = refOf(look(4), "New");
  assert.equal(ref, "3_2", "the number of the old button stays its own");
  assert.equal(carries(ref).length, 1);
});

test("the extension runs the same book as the server", () => {
  const begin = BACKGROUND.indexOf("        function openRefBook(first, frame) {");
  const end = BACKGROUND.indexOf("\n        }\n", begin) + "\n        }".length;
  assert.equal(BACKGROUND.slice(begin, end).replace(/^ {8}/gm, ""), String(openRefBook));
});

// ---------- a page that fills its rows by place ----------

/**
 * A page that draws its list by place, as React does without keys and a table that uses its rows
 * again: each element stays, and gets the words of the next one.
 */
function drawing(html) {
  const page = open('<header><h1>Team</h1><a href="/">Home</a></header><main></main><footer>Made by us</footer>');
  const { window, document } = page;
  const openBook = window.eval(`(${openRefBook})`);
  const every = (root) => [...root.querySelectorAll("*")].flatMap((el) => [el, ...(el.shadowRoot ? every(el.shadowRoot) : [])]);
  const kids = (node) => [...node.childNodes];
  const fill = (old, next) => {
    if (old.nodeType === 3) { if (old.data !== next.data) old.data = next.data; return; }
    for (const { name } of [...old.attributes]) if (name !== "data-mcp-ref" && !next.hasAttribute(name)) old.removeAttribute(name);
    for (const { name, value } of [...next.attributes]) if (old.getAttribute(name) !== value) old.setAttribute(name, value);
    if (old.localName === "input") old.value = next.getAttribute("value") || "";
    if (old.shadowRoot && next.shadowRoot) fillAll(old.shadowRoot, next.shadowRoot);
    fillAll(old, next);
  };
  const fillAll = (old, next) => {
    const [here, there] = [kids(old), kids(next)];
    there.forEach((node, i) => {
      if (!here[i]) old.append(node);
      else if (here[i].nodeName === node.nodeName) fill(here[i], node);
      else here[i].replaceWith(node);
    });
    for (const node of here.slice(there.length)) node.remove();
  };
  let gen = 0;
  return {
    ...page,
    draw(people, minutes = 0) {
      const next = document.createElement("main");
      next.innerHTML = html(people, minutes);
      for (const inside of next.querySelectorAll("template")) {
        inside.parentNode.attachShadow({ mode: "open" }).append(inside.content);
        inside.remove();
      }
      fill(document.querySelector("main"), next);
    },
    /** A look: what each ref that it gave does when it is pressed. */
    take() {
      const refOf = openBook(++gen, "");
      return every(document).filter((el) => el.hasAttribute("data-does")).map((el) => [refOf(el), el.getAttribute("data-does")]);
    },
    /** What the element does that a ref leads to, or undefined. */
    leadsTo(ref) {
      page.carries(ref);
      const [el, ...more] = every(document).filter((one) => one.getAttribute("data-mcp-ref") === ref);
      assert.equal(more.length, 0, "one element for a ref");
      return el?.getAttribute("data-does");
    },
  };
}

const PEOPLE = [["Alice Jones", "Paris"], ["Bob Stone", "London"], ["Carol Reed", "Rome"], ["Dan Wood", "Paris"]].map(([name, city], i) => ({ name, city, id: 1041 + i }));
const OTHERS = [["Zoe Hart", "Bonn"], ["Yan Fox", "Kyiv"], ["Xia Lee", "Rome"], ["Will Kay", "Riga"]].map(([name, city], i) => ({ name, city, id: 1090 + i }));
const press = (word, does, name) => `<button data-does="${does} ${name}">${word}</button>`;
const rows = (row, [before, after] = ["", ""]) => (people, minutes) => before + people.map((one, i) => row(one, i, minutes)).join("") + after;
const inside = (html) => `<template>${html}</template>`;

/** Lists as pages build them. What a control does stands in `data-does`, which the book does not read. */
const LISTS = {
  "a table": rows(({ name, city }) => `<tr><td>${name}</td><td>${city}</td><td>${press("Edit", "edit", name)}${press("Delete", "delete", name)}</td></tr>`, ["<table>", "</table>"]),
  "a list with links": rows(({ name, id }) => `<li><a href="/p/${id}" data-does="open ${name}">${name}</a> ${press("Delete", "delete", name)}</li>`, ["<ul>", "</ul>"]),
  "names behind the buttons": rows(({ name }) => `<li>${press("Delete", "delete", name)}<p>${name}</p></li>`, ["<ul>", "</ul>"]),
  "cards with one button twice": rows(({ name }) => `<div class="card">${press("Buy", "buy", name)}<h3>${name}</h3>${press("Buy", "buy", name)}</div>`),
  "cards with a button for each line": rows(({ name, city }) => `<div class="card"><h3>${name}</h3><p>${city} ${press("Change", "move", name)}</p><p>Phone ${press("Change", "call", name)}</p></div>`),
  "a chat": rows(({ name, city }, i, minutes) => `<div class="message"><b>${name}</b><p>I am in ${city} today</p><time>${i + minutes} minutes ago</time>${press("Reply", "reply", name)}${press("Like", "like", name)}</div>`),
  "a mail list": rows(({ name, city }, i, minutes) => `<div role="row"><input type="checkbox" aria-label="Select" data-does="select ${name}"><b>${name}</b><span>Your order for ${city}</span><i>${i + minutes} min</i>${press("Archive", "archive", name)}</div>`),
  "a grid without rows": rows(({ name, city }) => `<div>${name}</div><div>${city}</div><div>${press("Delete", "delete", name)}</div>`, ['<div class="grid">', "</div>"]),
  "pictures without words": rows(({ name, id }) => `<figure><img src="/i/${id}.jpg">${press("Delete", "delete", name)}</figure>`),
  "rows told by a number": rows(({ id }) => `<li>Invoice ${id} ${press("Pay", "pay", id)}</li>`, ["<ul>", "</ul>"]),
  "a form whose labels change": rows(({ name }, i) => `<div><label for="f${i}">${name}</label><input id="f${i}" data-does="ask ${name}"></div>`, ["<form>", "</form>"]),
  "rows of fields": rows(({ name }) => `<div class="line"><input placeholder="Item" value="${name}">${press("Remove", "remove", name)}</div>`),
  "names that one can write over": rows(({ name }) => `<li><span contenteditable>${name}</span> ${press("Delete", "delete", name)}</li>`, ["<ul>", "</ul>"]),
  "tick boxes called by the name": rows(({ name }) => `<div class="line"><input type="checkbox" aria-label="${name}" data-does="tick ${name}">${press("Delete", "delete", name)}</div>`),
  "pictures called by the name": rows(({ name }) => `<figure aria-label="${name}"><img src="/i/portrait.jpg">${press("Delete", "delete", name)}</figure>`),
  "a menu": rows(({ name }) => press(name, "go to", name), ["<nav>", "</nav>"]),
  "rows to click, one chosen": rows(({ name, city }, i) => `<div class="row${i ? "" : " chosen"}" tabindex="0" data-does="open ${name}">${name} <i>${city}</i></div>`),
  "comments within comments": (people) => people.reduceRight((below, { name }) => `<div class="comment"><p>${name} says hello</p>${press("Reply", "reply", name)}${below}</div>`, ""),
  "a component for each row": rows(({ name }) => `<my-row>${inside(`<span>${name}</span>${press("Delete", "delete", name)}`)}</my-row>`),
  "a component for each button": rows(({ name }) => `<li>${name} <my-button>${inside(press("Delete", "delete", name))}</my-button></li>`, ["<ul>", "</ul>"]),
};
const CHANGES = {
  "the first one goes": (people) => people.slice(1),
  "the second one goes": (people) => people.filter((_, i) => i !== 1),
  "another order": (people) => [...people].reverse(),
  "a new one on top": (people) => [OTHERS[0], ...people],
  "scrolled by two": (people) => [...people.slice(2), ...OTHERS.slice(0, 2)],
  "the next page": () => OTHERS,
};

/** What stands in a field may have been typed there: when every row says something else, nothing tells before the next look. */
const TYPED = ["rows of fields", "names that one can write over"];

for (const [name, html] of Object.entries(LISTS)) {
  test(`${name}: filled by place, and no ref leads to what another row shows now`, () => {
    const page = drawing(html);
    for (const [change, next] of Object.entries(CHANGES)) {
      for (const looks of [false, true]) {
        page.draw(PEOPLE);
        const given = page.take();
        page.draw(next(PEOPLE));
        const later = looks ? page.take() : [];
        if (TYPED.includes(name) && change === "the next page" && !looks) continue;
        for (const [ref, does] of given) {
          assert.ok([does, undefined].includes(page.leadsTo(ref)), `${change}, ${looks ? "after" : "without"} a look: ${does} leads to ${page.leadsTo(ref)}`);
        }
        for (const [ref, does] of later) assert.equal(page.leadsTo(ref), does, "a ref that was just given leads to its element");
      }
    }
    // One alone, and another comes on top of it.
    for (const looks of [false, true]) {
      if (TYPED.includes(name) && !looks) continue;
      page.draw(PEOPLE.slice(0, 1));
      const given = page.take();
      page.draw([OTHERS[0], PEOPLE[0]]);
      if (looks) page.take();
      for (const [ref, does] of given) assert.ok([does, undefined].includes(page.leadsTo(ref)), `one alone: ${does} leads to ${page.leadsTo(ref)}`);
    }
  });

  test(`${name}: the clock goes on and one more comes at the end, and every ref stays`, () => {
    const page = drawing(html);
    page.draw(PEOPLE);
    const given = page.take();
    page.draw(PEOPLE, 7);
    page.document.querySelector("h1").textContent = "Team (4)";
    page.document.querySelector("header").insertAdjacentHTML("beforeend", "<p>Saved at 12:40</p>");
    for (const [ref, does] of given) assert.equal(page.leadsTo(ref), does, "without a look");
    assert.deepEqual(page.take(), given);
    page.draw([...PEOPLE, OTHERS[0]], 8);
    for (const [ref, does] of given) assert.equal(page.leadsTo(ref), does, "one more, without a look");
    const later = page.take();
    // In a grid without boxes for its rows the last one ends where the page goes on.
    const known = given.slice(0, name === "a grid without rows" ? -1 : undefined);
    for (const one of known) assert.ok(later.some(([ref, does]) => ref === one[0] && does === one[1]), `one more: ${one[1]}`);
  });
}

test("a row that the page fills with something else gets a new ref, and the diff shows it", () => {
  const { document, look, carries } = open('<ul><li tabindex="0">Ada</li><li tabindex="0">Bob</li><li tabindex="0">Cy</li></ul>');
  const before = look(3);
  const rows = document.querySelectorAll("li");
  [rows[0].textContent, rows[1].textContent] = ["Bob", "Dee"]; // scrolled by one
  assert.deepEqual(carries("3_1"), [], "Ada is gone");
  assert.equal(diffSnapshots(before, look(4)), [
    "Changes since the previous snapshot (1 added, 1 removed, 1 with a new ref):",
    '~ <li ref="3_4">Bob</li>', '+ <li ref="3_5">Dee</li>', "- <li>Ada</li>",
  ].join("\n"));
  assert.equal(carries("3_3").length, 1);
});

test("what an agent does to a row itself takes no ref away", () => {
  const row = (name) => `<li>${name} <input aria-label="Note"><select aria-label="Role"><option>Guest</option><option>Admin</option></select><button>Follow</button><button>Save</button></li>`;
  const { document, look, carries } = open(`<ul>${["Ada", "Bob", "Cy"].map(row).join("")}</ul>`);
  const snapshot = look(3);
  const bob = document.querySelectorAll("li")[1];
  const refs = [...bob.children].map((el) => el.getAttribute("data-mcp-ref"));
  bob.querySelector("input").value = "Call him";
  bob.querySelector("select").value = "Admin";
  bob.querySelector("button").textContent = "Following";
  bob.insertAdjacentHTML("beforeend", "<p>Saved</p>");
  refs.forEach((ref, i) => assert.deepEqual(carries(ref), [bob.children[i]]));
  // The row says more now than it did: its controls get new refs, and those of the others stay.
  const later = look(4);
  assert.equal(later.match(/ref="3_\d+"/g).filter((ref) => snapshot.includes(ref)).length, 8);
  for (const ref of refs) assert.deepEqual(carries(ref), []);
});

test("fields that only what stands in them tells apart keep their refs while an agent types", () => {
  const { document, look, carries } = open(`${'<div class="line"><input placeholder="Item"><input placeholder="Price"><button>Remove</button></div>'.repeat(3)}<button>Add</button>`);
  look(3);
  const all = [...document.querySelectorAll("input, button")];
  const refs = all.map((el) => el.getAttribute("data-mcp-ref"));
  document.querySelectorAll("input").forEach((field, i) => { field.value = `Typed ${i}`; });
  refs.forEach((ref, i) => assert.deepEqual(carries(ref), [all[i]]));
});

/** A control that is used again and again by the ref of one look: the page, the control, and what stands beside it, time after time. */
const DRAWN = '<svg viewBox="0 0 9 9"><path d="M0 0h9"/></svg>';
const AGAIN = {
  "the + of a quantity": ['<div><button>-</button><span>1</span><button id="it">+</button></div><button>Add to cart</button>', "span", ["2", "3", "12"]],
  "the - of a quantity": ['<div><button id="it">-</button><span>1</span><button>+</button></div>', "span", ["2", "3", "12"]],
  "the arrow of a calendar": ['<div><button>\u2039</button><span>November 2026</span><button id="it">\u203a</button></div>', "span", ["December 2026", "January 2027"]],
  "the drawn arrow of a carousel": [`<div><button>${DRAWN}</button><div><h2>Summer sale</h2></div><button id="it">${DRAWN}</button></div>`, "h2", ["Free delivery", "Gift cards"]],
  "the star beside the state of a document": [`<header><span>Saved</span><button id="it">${DRAWN}</button><button>${DRAWN}</button></header>`, "span", ["Saving", "Synced", "Offline"]],
  "the button beside the name of a song": [`<footer><p>Yesterday</p><button id="it">${DRAWN}</button><button>${DRAWN}</button><button>${DRAWN}</button></footer>`, "p", ["Imagine", "Hallelujah"]],
};

for (const [name, [html, beside, words]] of Object.entries(AGAIN)) {
  test(`${name}: one ref for every press, whatever stands beside it`, () => {
    const { document, look, carries } = open(`<main>${html}</main>`);
    look(3);
    const it = document.getElementById("it");
    const ref = it.getAttribute("data-mcp-ref");
    for (const [i, said] of words.entries()) {
      document.querySelector(beside).textContent = said;
      assert.deepEqual(carries(ref), [it], `beside "${said}", without a look`);
      look(4 + i);
      assert.deepEqual(carries(ref), [it], `beside "${said}", after a look`);
    }
  });
}

test("the only row of a list may say something else as a whole, and is still that row", () => {
  const month = (second = "") => `<table><thead><tr><th><button aria-label="Previous month">\u2039</button></th><th class="says">December 2026</th><th><button class="it" aria-label="Next month">\u203a</button></th></tr>${second}</thead></table>`;
  for (const [html, words] of [
    ['<ul><li><b class="says">Off</b> <button class="it">Switch</button></li></ul>', ["On", "Off", "Not reachable"]],
    [month(), ["January 2027", "February 2028"]],
    [month("<tr><th>Su</th><th>Mo</th><th>Tu</th></tr>"), ["January 2027", "February 2028"]],
    ['<article><p class="says">hello</p><button class="it">Next</button></article>', ["goodbye", "please"]],
  ]) {
    const { document, look, carries } = open(html);
    look(3);
    const it = document.querySelector(".it");
    const ref = it.getAttribute("data-mcp-ref");
    for (const said of words) {
      document.querySelector(".says").textContent = said;
      assert.deepEqual(carries(ref), [it], `"${said}" in ${html}`);
    }
  }
});

test("one of several rows that says something else as a whole is another row, also when its button is the only one of its name", () => {
  for (const button of [(name) => `<button aria-label="Delete ${name}">x</button>`, (name) => `<button>${name === "Bob" ? "Following" : "Follow"}</button>`]) {
    const { document, look, carries } = open(`<ul>${["Ada", "Bob", "Cy"].map((name) => `<li><span>${name}</span> ${button(name)}</li>`).join("")}</ul>`);
    look(3);
    const it = document.querySelectorAll("button")[1];
    document.querySelectorAll("span")[1].textContent = "Dee";
    if (it.getAttribute("aria-label")) it.setAttribute("aria-label", "Delete Dee");
    assert.deepEqual(carries(it.getAttribute("data-mcp-ref")), []);
  }
});

test("a row with a tick box for each day of a month is a row too", () => {
  const { document, look, carries } = open(`<table>${["Ada", "Bob", "Cy"].map((name) => `<tr><td>${name}</td>${'<td><input type="checkbox"></td>'.repeat(31)}</tr>`).join("")}</table>`);
  const before = look(3);
  const [ada, bob] = document.querySelectorAll("td:first-child");
  const ref = document.querySelector("input").getAttribute("data-mcp-ref");
  assert.equal(look(4), before);
  [ada.textContent, bob.textContent] = ["Bob", "Ada"];
  assert.deepEqual(carries(ref), [], "without a look");
  look(5);
  assert.deepEqual(carries(ref), [], "after a look");
});

test("a search box whose placeholder shows one example after the other keeps its ref, and a field with another label does not", () => {
  const { document, look, carries } = open('<header><input id="q" type="text" placeholder="Pizza"><button>Search</button></header><label for="f">Street</label><input id="f" placeholder="Main Road 1">');
  look(3);
  const [box, field] = document.querySelectorAll("input");
  const [ref, other] = [box, field].map((el) => el.getAttribute("data-mcp-ref"));
  for (const example of ["Sushi", "Falafel with salad", ""]) {
    box.placeholder = example;
    assert.deepEqual(carries(ref), [box], example);
  }
  document.querySelector("label").textContent = "Card holder";
  assert.deepEqual(carries(other), []);
});

test("a button that says how many liked it keeps its ref when one more does", () => {
  const { document, look, carries } = open(`<div><p>Hello all</p>${[3, 5, 8].map((n) => `<button>${DRAWN} ${n}</button>`).join("")}</div>`);
  look(3);
  const like = document.querySelector("button");
  like.lastChild.data = " 4";
  assert.deepEqual(carries(like.getAttribute("data-mcp-ref")), [like]);
});

test("when a line changes in every list of a long page, the next look reads each list once, not once for each of its buttons", () => {
  const tasks = (project) => rows(({ name, id }) => `<li>Call ${name} about ${project * 1000 + id} <button>Edit</button><button>Done</button></li>`, ["<ul>", "</ul>"])(PEOPLE);
  const { window, document } = open(Array.from({ length: 30 }, (_, i) => `<section class="project"><h2>Project ${i}</h2><p class="who">Changed by Ada</p>${tasks(i)}</section>`).join(""));
  const openBook = window.eval(`(${openRefBook})`);
  const count = window.eval("(() => { const { match } = String.prototype; let read = 0; String.prototype.match = function (...how) { read++; return match.apply(this, how); }; return () => { const times = read; read = 0; return times; }; })()");
  const look = (gen) => { const refOf = openBook(gen, ""); document.querySelectorAll("button").forEach(refOf); return count(); };
  const first = look(1);
  document.querySelectorAll(".who").forEach((line, i) => { line.textContent = `Changed by ${i % 2 ? "Bob" : "Cy"}`; });
  const second = look(2);
  assert.ok(second < 10 * first, `the first look read ${first} texts, the second one ${second}`); // it was 83 times as many
});

test("a page that has put a Map of its own in the place of the browser's still gets refs that work", () => {
  const { window, document, look, carries } = open('<ul><li>Ada <button>Delete</button></li><li>Bob <button>Delete</button></li></ul>');
  window.eval("Map = function () { this.items = {}; }");
  const first = look(3);
  assert.deepEqual(first.match(/ref="[^"]+"/g), ['ref="3_1"', 'ref="3_2"']);
  assert.equal(look(4), first);
  assert.deepEqual(carries("3_2"), [document.querySelectorAll("button")[1]]);
});

// ---------- the first number, which tells one page's refs from another's ----------

/** What gives the snapshots of one server process their numbers. `chance` is what Math.random says as it starts. */
function numbersOf(chance) {
  const world = chance === undefined ? {} : { Math: Object.assign(Object.create(Math), { random: () => chance }) };
  const { getNextSnapshotGen, stepOverRefsOf } = wholeSafari({ replaced: "", give: "getNextSnapshotGen, stepOverRefsOf", ...world });
  return { next: getNextSnapshotGen, saw: stepOverRefsOf };
}

test("a page that is opened later starts with a number that no page has shown", () => {
  const after = (...snapshots) => {
    const { next, saw } = numbersOf(0);
    snapshots.forEach(saw);
    return Array.from({ length: 6 }, next);
  };
  assert.deepEqual(after("", "Element not found", undefined), [100, 101, 102, 103, 104, 105], "one for each look");
  // This server was started again, and the page still has the refs of the one before it.
  assert.deepEqual(after('<button ref="102_3">Save</button>\n  <a ref="102_x8Gz01q_1" href="/">Home</a>'), [100, 101, 103, 104, 105, 106]);
  assert.deepEqual(after('ref=104_1 button "Save"\n  ref=101_4 link "Home"', 'ref=100_1 button "Old"', 'ref=7_1 link "Older"'), [102, 103, 105, 106, 107, 108]);
  assert.deepEqual(after('<h1 ref="102_1">Refs</h1>\n<p ref="7_2">Write &lt;a ref="101_1"&gt; or ref=103_1 in a line</p>'), [100, 101, 103, 104, 105, 106], "words of the page are not refs");
});

test("a server that was started again gives no page the numbers of the one before it", () => {
  const { window, look } = open("<button>Cancel</button>");
  const old = refOf(look(numbersOf(0.3).next()), "Cancel");
  window.close();
  // The same tab, on another page: the new server never saw the one before.
  const later = open("<button>Pay 900</button>");
  const pay = refOf(later.look(numbersOf(0.7).next()), "Pay 900");
  assert.deepEqual(later.carries(old), [], `${old} was Cancel, and Pay 900 is ${pay}`);
  assert.equal(later.carries(pay).length, 1);

  assert.deepEqual([numbersOf(0).next(), numbersOf(1 - Number.EPSILON).next()], [100, 999], "short, wherever it begins");
  assert.ok(new Set(Array.from({ length: 12 }, () => numbersOf().next())).size > 1);
});

test("both of the server's ways to a snapshot step over the numbers that a page shows", async (t) => {
  const s = await startSafari({ sites: { "https://app.example/": { title: "App", text: "Hello" } } });
  t.after(() => s.close());
  const { receipt } = JSON.parse((await s.call("safari_new_tab", { url: "https://app.example/" })).text);
  let shows = 0;
  s.safari._snapshot = () => `<button ref="${shows}_1">Save</button>`;
  const asked = async (tool, more) => {
    await s.call(tool, { receipt, ...more });
    return s.safari.sent("snapshot").at(-1).payload.gen;
  };
  const first = await asked("safari_snapshot");
  shows = first + 2;
  assert.equal(await asked("safari_snapshot"), first + 1);
  assert.equal(await asked("safari_snapshot"), first + 3);
  shows = first + 5;
  assert.equal(await asked("safari_run_script", { steps: [{ action: "snapshot" }] }), first + 4);
  assert.equal(await asked("safari_snapshot"), first + 6);
});

test("a call that names no field is told so, and nothing is sent", async (t) => {
  const s = await startSafari({ sites: { "https://app.example/": { title: "App", text: "Hello" } } });
  t.after(() => s.close());
  const { receipt } = JSON.parse((await s.call("safari_new_tab", { url: "https://app.example/" })).text);
  for (const [tool, type] of [["safari_fill", "fill"], ["safari_select_option", "select_option"]]) {
    const { text } = await s.call(tool, { receipt, value: "Dana" });
    assert.match(text, new RegExp(`Nothing ran\\. ${tool} needs a ref from safari_snapshot, or a selector\\.`));
    assert.equal(s.safari.sent(type).length, 0);
  }
});

test("a snapshot by AppleScript and one by the extension give an element the same ref", async () => {
  const page = open('<button id="a">Save</button><a href="/1">One</a>');
  const { takeSnapshot } = serverOver(page.window);
  const refs = (snapshot) => [refOf(snapshot, "Save"), refOf(snapshot, "One")];
  const first = await takeSnapshot({ _gen: 3 });
  assert.deepEqual(refs(first), ["3_1", "3_2"]);
  assert.deepEqual(refs(page.look(4)), ["3_1", "3_2"]);
  page.document.getElementById("a").before(page.document.getElementById("a").cloneNode(true));
  assert.deepEqual(refs(await takeSnapshot({ _gen: 5 })), ["3_3", "3_2"], "the copy stands first");
  assert.deepEqual(page.carries("3_1"), [page.document.querySelectorAll("button")[1]]);
});

// ---------- every tool that is given a ref ----------

/**
 * A page that was looked at, with a copy of its controls in front of them. The copy carries the marks,
 * and the originals have lost theirs, as when the page draws a list anew: by the mark alone every ref
 * leads to the copy.
 */
const ROW = `<div class="row"><button id="b" type="button">Save</button><input id="i" value="a"><select id="s"><option>One</option><option>Two</option></select><input id="f" type="file"></div>`;
function copied(body = ROW) {
  const page = open(body);
  const { window, document } = page;
  const heard = [];
  const spoil = (doc, snapshot) => {
    const row = doc.querySelector(".row");
    const copy = row.cloneNode(true);
    row.before(copy);
    const refs = {};
    for (const el of row.children) {
      refs[el.id] = el.getAttribute("data-mcp-ref");
      assert.ok(snapshot.includes(refs[el.id]), `${el.id} has a ref`);
      el.removeAttribute("data-mcp-ref");
    }
    for (const el of copy.children) el.id = `copy of ${el.id}`;
    const { Element } = doc.defaultView;
    Element.prototype.scrollIntoView = function () { heard.push(`scroll ${this.id}`); };
    for (const type of ["click", "dblclick", "contextmenu", "mouseover", "focusin", "input", "change"]) {
      doc.addEventListener(type, (event) => {
        heard.push(`${type} ${event.target.id}`);
        if (type === "click") doc.body.append("."); // the page changes, so the click has landed
      }, true);
    }
    doc.execCommand = (_command, _ui, words) => { doc.activeElement.value += words; return true; };
    return refs;
  };
  return { ...page, window, document, heard, spoil };
}

const byRef = (ref) => `[data-mcp-ref="${ref}"]`;
const onlyThe = (heard, wanted, tool) => {
  assert.ok(heard.includes(wanted), `${tool}: no "${wanted}" in ${JSON.stringify(heard)}`);
  assert.deepEqual(heard.filter((line) => / copy of /.test(line)), [], tool);
};

/** What each tool is given, by the element it is to act on, and what the page hears then. */
const SERVER_TOOLS = {
  click: ["b", (ref) => ({ ref }), "click b"],
  doubleClick: ["b", (ref) => ({ ref }), "dblclick b"],
  rightClick: ["b", (ref) => ({ selector: byRef(ref) }), "contextmenu b"],
  hover: ["b", (ref) => ({ ref }), "mouseover b"],
  scrollToElement: ["b", (ref) => ({ selector: byRef(ref) }), "scroll b"],
  fill: ["i", (ref) => ({ ref, value: "x" }), "input i"],
  typeText: ["i", (ref) => ({ ref, text: "x" }), "focusin i"],
  clearField: ["i", (ref) => ({ selector: byRef(ref) }), "input i"],
  fillForm: ["i", (ref) => ({ fields: [{ selector: byRef(ref), value: "x" }] }), "input i"],
  selectOption: ["s", (ref) => ({ ref, value: "Two" }), "change s"],
  // These say what they found.
  verifyState: ["i", (ref) => ({ ref, expected: "mine" }), /"match":true/],
  getElementInfo: ["b", (ref) => ({ selector: byRef(ref) }), /"id":"b"/],
  reactSelectSet: ["s", (ref) => ({ ref, value: "Two" }), null],
  reactSelectListOptions: ["s", (ref) => ({ ref }), null],
  uploadFile: ["f", (ref) => ({ selector: byRef(ref), filePath: "/tmp/a.webp" }), null],
};

/** The tools of safari.js over this page, and every script they sent to it: as one line, the way AppleScript sends it. */
function serverOver(window) {
  const names = ["takeSnapshot", ...Object.keys(SERVER_TOOLS)];
  const sent = [];
  const safari = wholeSafari({
    replaced: "", give: `withPageRoute, ${names.join(", ")}`,
    readFile: async () => Buffer.from("a picture"), statSync: () => ({ isFile: () => true, size: 9, mtimeMs: 0 }), promisify: () => async () => ({ stdout: "" }),
  });
  const run = async (script) => {
    sent.push(script);
    return window.eval(script.replace(/^\s*\/\/[^\n]*$/gm, "").replace(/[\n\t]/g, " "));
  };
  return { sent, ...Object.fromEntries(names.map((name) => [name, (args) => safari.withPageRoute({ run }, () => safari[name](args))])) };
}

for (const [tool, [id, args, wanted]] of Object.entries(SERVER_TOOLS)) {
  test(`${tool} in safari.js acts on the element that has the ref, not on its copy`, async () => {
    const page = copied();
    const server = serverOver(page.window);
    const refs = page.spoil(page.document, await server.takeSnapshot({ _gen: 3 }));
    page.document.getElementById("i").value = "mine";
    const reply = String(await server[tool](args(refs[id])).catch((error) => (wanted ? Promise.reject(error) : error)));
    if (wanted instanceof RegExp) assert.match(reply, wanted);
    else if (wanted) onlyThe(page.heard, wanted, tool);
    const looks = server.sent.filter((script) => script.includes(refs[id]));
    assert.ok(looks.length > 0, `${tool} looked for the ref`);
    for (const script of looks) assert.match(script, /^\s*\(function\(\)\{\[document\][^\n]*'__mcp_ref'/, "each script asks before it looks");
  });
}

test("the native tools act on the element that has the ref, not on its copy", async () => {
  for (const [tool, id, more, wanted] of [
    ["nativeClick", "go", {}, "click go"], ["nativeHover", "go", {}, "scroll go"], ["nativeType", "email", { value: "x" }, "input email"],
  ]) {
    const app = mac();
    const page = app.windows[0].tabs[1].page; // the session's tab
    const { document } = page;
    const el = document.getElementById(id);
    const ref = page.eval(`(${openRefBook})(3, "")`)(el);
    const copy = el.cloneNode(true);
    copy.id = `copy of ${id}`;
    el.before(copy);
    el.removeAttribute("data-mcp-ref");
    const heard = [];
    page.Element.prototype.scrollIntoView = function () { heard.push(`scroll ${this === el ? id : this.id}`); };
    for (const type of ["click", "input"]) document.addEventListener(type, ({ target }) => heard.push(`${type} ${target === el ? id : target.id}`), true);
    await app.call((safari) => safari[tool]({ ref, ...more }));
    onlyThe(heard, wanted, tool);
  }
});

/** The extension's own world beside a page: the same document, and none of the page's variables. */
function besideOf(window) {
  const world = vm.createContext({});
  const own = new Set(vm.runInContext("Object.getOwnPropertyNames(globalThis)", world));
  for (const name of Object.getOwnPropertyNames(window)) {
    if (!own.has(name) && !/^(__mcp.*|\d+|window|self|top|parent|frames)$/.test(name)) world[name] = window[name];
  }
  // An event may only be of a window that jsdom knows, which this world is not.
  for (const name of ["MouseEvent", "PointerEvent"]) {
    const Kind = window[name] || window.MouseEvent;
    window[name] = Kind;
    world[name] = class extends Kind { constructor(type, init) { super(type, { ...init, view: window }); } };
  }
  for (const name of ["addEventListener", "removeEventListener", "dispatchEvent"]) world[name] = window[name].bind(window);
  Object.assign(world, { window: world, self: world, top: window.top === window ? world : {}, browser: {
    runtime: {
      connect: () => ({ postMessage() {}, disconnect() {}, onDisconnect: { addListener() {} } }),
      onMessage: { addListener() {}, removeListener() {} }, sendMessage: async () => {},
    },
    storage: { local: { get: async () => ({ mcpEnabled: false }), set: async () => {} }, onChanged: { addListener() {}, removeListener() {} } },
  } });
  return world;
}

/**
 * `page` in a tab of the whole extension, with its iframes. `bridge: false`: no content script answers
 * there. `blocksMain`: an injection into the page's own world never comes back, as on some big sites.
 */
async function inExtension(t, page, { bridge: hasBridge = true, blocksMain = false } = {}) {
  const URL = "https://app.example/";
  const windows = [page.window, ...[...page.document.querySelectorAll("iframe")].map((frame) => frame.contentWindow)];
  const frames = windows.map((window, frameId) => ({ frameId, window, beside: besideOf(window) }));
  vm.runInContext(COMMAND_CONTENT, frames[0].beside);

  const safari = fakeSafari();
  const { tabs, scripting } = safari.browser;
  let id = null; // of the tab with the page
  const theirs = { sendMessage: tabs.sendMessage, executeScript: scripting.executeScript };
  tabs.sendMessage = async (tabId, message) => {
    if (tabId !== id) return theirs.sendMessage(tabId, message);
    if (!hasBridge) throw new Error("Could not establish connection. Receiving end does not exist.");
    return new Promise((resolve) => {
      if (!frames[0].beside.__mcpContentCommandState.listener(message, {}, resolve)) resolve(undefined);
    });
  };
  scripting.executeScript = async (call) => {
    if (call.target.tabId !== id) return theirs.executeScript(call);
    const { allFrames, frameIds = [0] } = call.target;
    return Promise.all(frames.filter((frame) => allFrames || frameIds.includes(frame.frameId)).map(async ({ frameId, window, beside }) => {
      if (call.world === "MAIN" && blocksMain) return new Promise(() => {});
      const run = call.world === "MAIN" ? window.eval(`(${call.func})`) : vm.runInContext(`(${call.func})`, beside);
      return { frameId, result: await run(...(call.args || []).filter((value) => value !== undefined)) };
    }));
  };
  safari.openTab({ url: "https://person.example/", active: true, windowId: safari.openWindow({ focused: true }) });
  const bridge = await startBridge();
  startExtension({ safari, bridges: [bridge], tune: blocksMain ? { MAIN_WORLD_INJECT_MS: 600 } : {} });
  t.after(async () => {
    safari.quit();
    await bridge.stop();
    for (const { beside } of frames) for (const state of ["__mcpContentCommandState", "__mcpKeepaliveState"]) beside[state]?.cleanup?.();
    page.window.close();
  });
  const tab = await bridge.open("S", URL);
  id = [...safari.pages].find(([, { url }]) => url === URL)[0];
  return async (type, payload) => {
    const { result, error } = await tab.send(type, payload);
    return error || (typeof result === "string" ? result : JSON.stringify(result));
  };
}

const COMMANDS = {
  click: ["b", (ref) => ({ ref }), "click b"],
  click_open_popup: ["b", (ref) => ({ ref }), "click b"],
  double_click: ["b", (ref) => ({ selector: byRef(ref) }), "dblclick b"],
  right_click: ["b", (ref) => ({ selector: byRef(ref) }), "contextmenu b"],
  hover: ["b", (ref) => ({ selector: byRef(ref) }), "mouseover b"],
  scroll_to_element: ["b", (ref) => ({ selector: byRef(ref) }), "scroll b"],
  screenshot_element: ["b", (ref) => ({ selector: byRef(ref) }), "scroll b"],
  fill: ["i", (ref) => ({ selector: byRef(ref), value: "x" }), "input i"],
  type_text: ["i", (ref) => ({ selector: byRef(ref), text: "x" }), "focusin i"],
  clear_field: ["i", (ref) => ({ selector: byRef(ref) }), "input i"],
  select_option: ["s", (ref) => ({ selector: byRef(ref), value: "Two" }), "change s"],
  get_element: ["b", (ref) => ({ selector: byRef(ref) }), /"id":"b"/],
  read_page: ["i", (ref) => ({ selector: byRef(ref) }), /mine/],
};

for (const [how, only, options] of [
  ["", COMMANDS, {}],
  ["when no content script answers", COMMANDS, { bridge: false }],
  ["when the page's own world runs nothing", { double_click: COMMANDS.double_click }, { blocksMain: true }],
]) {
  test(`the extension's commands act on the element that has the ref, not on its copy ${how}`.trim(), async (t) => {
    const page = copied();
    const send = await inExtension(t, page, options);
    for (const [command, [id, args, wanted]] of Object.entries(only)) {
      page.document.querySelectorAll(".row")[1]?.previousSibling.remove();
      const refs = page.spoil(page.document, await send("snapshot", { gen: 3 }));
      page.document.getElementById("i").value = "mine";
      page.document.activeElement.blur();
      page.heard.length = 0;
      const reply = await send(command, args(refs[id]));
      await new Promise((resolve) => setTimeout(resolve, 5)); // a scheduled click comes after the reply
      if (wanted instanceof RegExp) assert.match(reply, wanted, command);
      else onlyThe(page.heard, wanted, `${command} (${reply})`);
    }
  });
}

test("a page with an InputEvent of its own, that is no event, can still be worked in", async (t) => {
  const page = open(ROW);
  const send = await inExtension(t, page);
  page.window.eval("window.InputEvent = class InputEvent { constructor(point) { this.point = point; } }");
  const heard = [];
  page.window.Element.prototype.scrollIntoView = function () { heard.push(`scroll ${this.id}`); };
  for (const type of ["mouseover", "focusin", "input"]) page.document.addEventListener(type, ({ target }) => heard.push(`${type} ${target.id}`), true);
  page.document.execCommand = (_command, _ui, words) => { page.document.activeElement.value += words; return true; };
  await send("snapshot", { gen: 3 });
  for (const command of ["hover", "scroll_to_element", "type_text", "clear_field"]) {
    const [id, args, wanted] = COMMANDS[command];
    page.document.activeElement.blur();
    heard.length = 0;
    const reply = await send(command, { ...args("3_1"), selector: `#${id}` });
    assert.ok(heard.includes(wanted), `${command}: ${reply}`);
  }
});

test("in a frame of the page too", async (t) => {
  const page = copied("<p>Outside</p><iframe></iframe>");
  const frame = layout(page.document.querySelector("iframe").contentWindow);
  frame.document.body.innerHTML = ROW;
  const send = await inExtension(t, page);
  for (const command of ["click", "click_open_popup", "fill", "type_text", "select_option"]) {
    const [id, args, wanted] = COMMANDS[command];
    frame.document.querySelectorAll(".row")[1]?.previousSibling.remove();
    const refs = page.spoil(frame.document, await send("snapshot", { gen: 3 }));
    assert.match(refs[id], /^3_\w{7}_\d+$/);
    frame.document.activeElement.blur();
    page.heard.length = 0;
    onlyThe(page.heard, wanted, `${command} (${await send(command, args(refs[id]))})`);
  }
});
