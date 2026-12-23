/**
 * safari_verify_state is the last look before something is sent. It compared the first 30 characters of an editor's text: a
 * letter that said the opposite after a friendly first line was a match, and so was an editor that should have been empty.
 * Two paragraphs that stood there as they should were none, because the page has no space between them.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { pageLab } from "./page-lab.mjs";

const WANTED = "Dear Dana, thank you for the offer. We accept the price of 1,200 and start on Monday.";
const OPPOSITE = "Dear Dana, thank you for the offer. We do not accept it, and nothing starts on Monday.";

// Each page runs its script as the extension sends it and as AppleScript does, in one line.
async function held(html, { selector = "#editor", expected = WANTED, give = () => {}, url } = {}) {
  const answers = [];
  for (const asOneLine of [false, true]) {
    const { window, tools } = pageLab(`<body>${html}</body>`, ["verifyState"], { asOneLine, ...(url ? { url } : {}) });
    Object.defineProperty(window.HTMLElement.prototype, "isContentEditable", {
      get() { return this.closest("[contenteditable]")?.getAttribute("contenteditable") === "true"; },
    });
    give(window.document.querySelector(selector), window);
    answers.push(JSON.parse(await tools.verifyState({ selector, expected })));
  }
  assert.deepEqual(answers[0], answers[1]);
  return answers[0];
}

// What an editor keeps beside its page. A ProseMirror document is made of nodes, Lexical's text is read inside `read`.
const text = (words) => ({ isText: true, text: words });
const leaf = (spec = {}) => ({ isLeaf: true, type: { spec } });
const node = (isBlock, ...children) => ({ isBlock, type: { spec: {} }, forEach: (f) => children.forEach(f) });
const lexical = (words) => {
  let reading = false;
  const root = { getTextContent: () => { assert.ok(reading, "Lexical's text is read inside read()"); return words; } };
  const state = { _nodeMap: new Map([["root", root]]), read: (f) => { reading = true; try { return f(); } finally { reading = false; } } };
  return { getEditorState: () => state };
};
const EDITORS = {
  contenteditable: (words) => [`<div id="editor" contenteditable="true"><p>${words}</p></div>`],
  "prosemirror, by its page": (words) => [`<div id="editor" class="ProseMirror" contenteditable="true"><p>${words}</p></div>`],
  "prosemirror, by its view": (words) => [`<div id="editor" class="ProseMirror" contenteditable="true"></div>`,
    (el) => { el.pmViewDesc = { view: { state: { doc: node(true, node(true, text(words))) } } }; }],
  "prosemirror, by what it drew": (words) => [`<div id="editor" class="ProseMirror" contenteditable="true"></div>`,
    (el) => { el.pmViewDesc = { node: node(true, node(true, text(words))) }; }],
  lexical: (words) => [`<div id="editor" data-lexical-editor="true" contenteditable="true"></div>`, (el) => { el.__lexicalEditor = lexical(words); }],
  closure: (words) => [`<div id="editor">${words}</div>`, (el) => { el.closure_uid_abc = 1; }],
  codemirror: (words) => [`<div class="cm-editor"><div id="editor" class="cm-content" contenteditable="true"></div></div>`,
    (el) => { el.cmView = { view: { state: { doc: words } } }; }],
};

for (const [name, make] of Object.entries(EDITORS)) {
  test(`${name}: the whole text is compared, and the hint says where it parts`, async () => {
    const [right, giveRight] = make(WANTED);
    const good = await held(right, { give: giveRight });
    assert.equal(good.match, true);
    assert.equal(good.hint, undefined);
    assert.equal(good.actual, WANTED);

    const [wrong, giveWrong] = make(OPPOSITE);
    const bad = await held(wrong, { give: giveWrong });
    assert.equal(bad.match, false);
    assert.equal(bad.mode, name.split(",")[0]);
    assert.equal(bad.hint, 'The first difference is at character 40: expected "accept the price of 1,200 and start on M…", ' +
      'the field holds "do not accept it, and nothing starts on …".');
  });

  test(`${name}: an editor is empty only when it is`, async () => {
    const [full, giveFull] = make(WANTED);
    const bad = await held(full, { give: giveFull, expected: "" });
    assert.equal(bad.match, false);
    assert.match(bad.hint, /^The field should be empty, and holds 85 characters: "Dear Dana, /);
    const [empty, giveEmpty] = make("");
    assert.equal((await held(empty, { give: giveEmpty, expected: "" })).match, true);
    assert.equal((await held(empty, { give: giveEmpty })).hint, "The field is empty.");
  });
}

test("text that stands there twice, under an old draft or without its end is no match", async () => {
  const twice = await held(`<div id="editor" contenteditable="true"><p>${WANTED}</p><p>${WANTED}</p></div>`);
  assert.equal(twice.match, false);
  assert.equal(twice.hint, 'The whole text is there, but not alone: 85 characters after it, "Dear Dana, thank you for the offer. We a…".');
  const both = await held(`<div id="editor" contenteditable="true"><p>Old draft</p><p>${WANTED}</p><p>-</p></div>`);
  assert.equal(both.hint, 'The whole text is there, but not alone: 9 characters before it, "Old draft", and 1 character after it, "-".');
  const cut = await held(`<div id="editor" contenteditable="true"><p>${WANTED.slice(0, 68)}</p></div>`);
  assert.equal(cut.match, false);
  assert.equal(cut.hint, 'The field ends after character 68. Missing: " start on Monday.".');
});

test("paragraphs, line breaks and other white space are the same text", async () => {
  const lines = "First line here\n\nSecond  line,\nthird. And 🎉!";
  const page = '<div id="editor" contenteditable="true"><p>First line here</p><p><br></p>\n<ul><li>Second&nbsp; <b>li</b>ne,<br>' +
    'th<span>ird\u200b\ufeff</span>. And <img alt="🎉">!</li></ul><style>p { margin: 0 }</style><p style="display:none">Hidden</p></div>';
  const shown = await held(page, { expected: lines });
  assert.equal(shown.match, true, shown.hint);
  assert.equal(shown.actual.split("\n")[0], "First line here");
  const doc = node(true, node(true, text("First line here")), node(true), node(true, text("Second line,"), leaf(), text("third. And "),
    leaf({ leafText: () => "🎉" }), text("!")));
  const kept = await held('<div id="editor" class="ProseMirror"></div>', { expected: lines, give: (el) => { el.pmViewDesc = { node: doc }; } });
  assert.equal(kept.match, true, kept.hint);
  // A space that is not there at all is a difference.
  assert.equal((await held('<div id="editor" contenteditable="true"><b>First</b><i>line</i></div>', { expected: "First line" })).match, false);
});

test("an emoji drawn as a picture is text, and a photo is none", async () => {
  const shown = (alt, expected) => held(`<div id="editor" contenteditable="true">Yes <img alt="${alt}"> 12</div>`, { expected });
  for (const emoji of ["🎉", "❤️", "🇮🇱", "1️⃣", "🏴󠁧󠁢󠁥󠁮󠁧󠁿", "🧑‍💻"]) {
    const answer = await shown(emoji, `Yes ${emoji} 12`);
    assert.equal(answer.match, true, `${emoji}: ${answer.hint}`);
  }
  for (const photo of ["", "Our office, 2026", "Photo © Dana", "12"]) {
    const answer = await shown(photo, "Yes 12");
    assert.equal(answer.match, true, `${photo}: ${answer.hint}`);
  }
  // Slack gives the name of the emoji. Whoever reads the hint sees that it is there.
  assert.equal((await shown(":tada:", "Yes 🎉 12")).hint, 'The first difference is at character 5: expected "🎉 12", the field holds ":tada: 12".');
});

test("a mention in a ProseMirror document is read from the page, a card beside the text is not", async () => {
  const mention = { isLeaf: true, isInline: true, type: { spec: {} } };
  const card = { isLeaf: true, type: { spec: {} } };
  const page = '<div id="editor" class="ProseMirror" contenteditable="true"><p>Hi <span class="mention" contenteditable="false">@Dana</span>, see:</p>' +
    '<div class="card" contenteditable="false">Watch on YouTube</div></div>';
  const give = (el) => {
    el.pmViewDesc = { node: node(true, node(true, text("Hi "), mention, text(", see:")), card) };
    el.querySelector(".mention").pmViewDesc = { node: mention };
    el.querySelector(".card").pmViewDesc = { node: card };
  };
  const answer = await held(page, { expected: "Hi @Dana, see:", give });
  assert.equal(answer.match, true, answer.hint);
  assert.equal((await held(page, { expected: "Hi @Dan, see:", give })).match, false);
});

test("an editor made with Slate that shows its placeholder holds nothing", async () => {
  const page = (words) => '<div id="editor" data-slate-editor="true" contenteditable="true"><p><span data-slate-zero-width="n">' +
    `${words}<br></span><span data-slate-placeholder="true" contenteditable="false">Enter some text…</span></p></div>`;
  const empty = await held(page("\ufeff"), { expected: "" });
  assert.deepEqual([empty.match, empty.actual], [true, ""]);
  // Slate draws it only while it holds nothing, so words beside it stand on the page alone.
  const shownOnly = await held(page("Yes"), { expected: "Yes" });
  assert.deepEqual([shownOnly.match, shownOnly.hint], [false, "The field is empty."]);
});

test("what is no field is not called an empty one", async () => {
  const page = '<div id="editor"><div contenteditable="true">Old draft</div></div>';
  for (const expected of ["", "Yes"]) {
    const answer = await held(page, { expected });
    assert.deepEqual([answer.match, answer.mode], [false, "no-field"]);
    assert.equal(answer.hint, "This DIV is no field, and no editor that can be asked for its text. Name the element that takes the typing.");
  }
});

test("an emoji is not cut in half where two texts part", async () => {
  const answer = await held('<div id="editor" contenteditable="true">Well done 🎊</div>', { expected: "Well done 🎉" });
  assert.equal(answer.hint, 'The first difference is at character 11: expected "🎉", the field holds "🎊".');
});

test("what the editor will send counts, not what its page shows", async () => {
  const stale = (el) => { el.pmViewDesc = { node: node(true, node(true, text("Old text"))) }; };
  const prose = await held(`<div id="editor" class="ProseMirror" contenteditable="true"><p>${WANTED}</p></div>`, { give: stale });
  assert.deepEqual([prose.match, prose.actual], [false, "Old text"]);
  const lex = await held(`<div id="editor" data-lexical-editor="true" contenteditable="true"><p>${WANTED}</p></div>`,
    { give: (el) => { el.__lexicalEditor = lexical("Old text"); } });
  assert.deepEqual([lex.match, lex.mode, lex.actual], [false, "lexical", "Old text"]);
});

test("in code, white space is part of the text", async () => {
  const code = "if ready:\n    send()\n";
  const make = (doc) => ({ expected: code, give: (el) => { el.cmTile = { view: { state: { doc: { toString: () => doc } } } }; } });
  const page = '<div class="cm-editor"><div id="editor" class="cm-content" contenteditable="true"><div>if ready:</div></div></div>';
  const same = await held(page, make(code));
  assert.deepEqual([same.match, same.mode, same.actual], [true, "codemirror", code]);
  const moved = await held(page, make("if ready:\n        send()\n"));
  assert.deepEqual([moved.match, moved.hint], [false, "Only white space differs, from character 15."]);
});

test("an ordinary field is compared in full, character by character", async () => {
  const long = `${"All as agreed. ".repeat(200)}Yes`;
  const area = (value) => ({ expected: long, give: (el) => { el.value = value; } });
  assert.deepEqual(await held('<textarea id="editor"></textarea>', area(long)).then((a) => [a.match, a.hint]), [true, ""]);
  const other = await held('<textarea id="editor"></textarea>', area(long.replace("Yes", "No")));
  assert.deepEqual([other.match, other.mode], [false, "input"]);
  assert.equal(other.hint, 'The first difference is at character 3001: expected "Yes", the field holds "No".');
  const spaced = await held('<input id="editor" value="12\u00a0345">', { expected: "12 345" });
  assert.deepEqual([spaced.match, spaced.hint], [false, "Only white space differs, from character 3."]);
});

test("a list holds the option its words name, as safari_fill understands them", async () => {
  const list = (chosen, more = "") => `<select id="editor"${more}><option value="">Choose</option>${
    [["IL", "Israel"], ["GB", "United\n Kingdom"], ["US", "United States (+1)"]].map(([value, words]) =>
      `<option value="${value}"${value === chosen ? " selected" : ""}>${words}</option>`).join("")}</select>`;
  const heard = [];
  const give = (el) => {
    for (const type of ["focus", "input", "change", "blur", "focusout"]) el.addEventListener(type, () => heard.push(type));
  };
  for (const [chosen, expected] of [["IL", "Israel"], ["IL", "IL"], ["GB", "United Kingdom"], ["US", "United States"], ["", ""]]) {
    const { match, mode, actual, hint } = await held(list(chosen), { expected, give });
    assert.deepEqual([match, mode, actual, hint], [true, "input", chosen, ""], expected);
  }
  const other = await held(list("GB"), { expected: "Israel", give });
  assert.deepEqual([other.match, other.actual, other.hint], [false, "GB", 'The list shows "United Kingdom", which sends "GB".']);
  assert.equal((await held(list("GB"), { expected: "United", give })).match, false, "two options have this word, so it names neither");
  assert.equal((await held(list("GB"), { expected: "", give })).match, false);
  assert.deepEqual(heard, [], "a question chooses nothing");
  // The usual countries stand on top and once more below, and a list may send the same for two different answers
  const twice = '<select id="editor"><option value="IL">Israel</option><option value="0">None</option><option value="IL" selected>Israel</option>';
  assert.equal((await held(`${twice}</select>`, { expected: "Israel" })).match, true);
  const alike = await held(`${twice}<option value="0" selected>Not said</option></select>`, { expected: "None" });
  assert.deepEqual([alike.match, alike.hint], [false, 'The list shows "Not said", which sends "0".']);
  const card = await held(list("GB", ' autocomplete="cc-type"'), { expected: "Israel" });
  assert.deepEqual([card.match, card.actual, card.hint], [false, "[redacted 2 chars]", ""]);
});

test("an input of a page made with Closure is read as an input", async () => {
  const answer = await held('<input id="editor" value="Dana">', { expected: "Dana", give: (el) => { el.closure_uid_abc = 1; } });
  assert.deepEqual([answer.match, answer.mode, answer.actual], [true, "input", "Dana"]);
  const onMedium = await held('<input id="editor" value="Dana">', { expected: "Dana", url: "https://medium.com/new-story" });
  assert.equal(onMedium.match, true);
});

test("of a field that holds a secret, the answer does not say where a guess goes wrong", async () => {
  const answer = await held('<input id="editor" type="password" value="correct horse">', { expected: "correct house" });
  assert.deepEqual([answer.match, answer.actual, answer.hint], [false, "[redacted 13 chars]", ""]);
});
