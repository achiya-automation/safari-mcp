#!/usr/bin/env node
/**
 * What a person reads: describe() in every state of the control channel, in both languages, and the catalogues it takes
 * its words from. The states are the ones scripts/preview-popup.mjs draws, so a state that is looked at is also tested.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { LANGUAGES, load, messages, NOW, SAMPLES, view as viewOf } from "../scripts/preview-popup.mjs";
import { manifest, plainWindow, read } from "./face-harness.mjs";

const window = load(plainWindow());
const { describe, codeReply, joined } = window.FaceState;
const catalogue = (lang) => JSON.parse(read(`_locales/${lang}/messages.json`));

// The marks around names: isolated for the reading direction, tied to its dots, drawn as the agent's tag. Not visible.
const bare = (text) => String(text ?? "").replace(/[\u2060\u2066-\u2069\ue000\ue001]/g, "").replace(/\u00a0/g, " ");
const sample = (name) => SAMPLES.find((one) => one.name === name);
const show = (name, lang = "en") => viewOf(window, sample(name), lang);
/** The view of a status that no sample has. */
const see = (status, options = {}) => describe(status, { lang: "en", locale: "en-US", now: NOW, message: messages(options.lang || "en"), ...options });

const buttonsOf = (view) => [view.primary, view.secondary, view.left].filter(Boolean);
const everyText = (view) => [
  view.sentence, view.detail, view.lead, view.or, view.more, view.here, view.note, view.failed, view.title,
  view.left?.text, view.left?.lead, ...buttonsOf(view).map((button) => button.label),
  ...view.jobs.flatMap((job) => [job.text, job.place, job.hint]),
  ...Object.values(view.code || {}),
].filter(Boolean);
/** The paragraph as a person reads it, with the words that can be pressed in brackets. "!" marks the main one. */
const paragraph = (view) => [
  view.sentence, view.detail, view.lead, view.primary && `[${view.primary.main ? "!" : ""}${view.primary.label}]`,
  view.or, view.secondary && `[${view.secondary.main ? "!" : ""}${view.secondary.label}]`,
].filter(Boolean).map(bare).join(" ");

test("every state says one thing, with at most one main button and three jobs, in both languages", () => {
  for (const one of SAMPLES) {
    for (const lang of LANGUAGES) {
      const view = viewOf(window, one, lang);
      const where = `${one.name} (${lang})`;
      assert.ok(view.sentence, `${where}: there is a sentence`);
      for (const text of everyText(view)) {
        assert.doesNotMatch(text, /\$\d|undefined|null|NaN|\[object/, `${where}: ${text}`);
      }
      assert.ok(buttonsOf(view).filter((button) => button.main).length <= 1, `${where}: one main button`);
      assert.ok(view.jobs.length <= 3, `${where}: three jobs`);
      assert.ok(["resting", "working", "needs", "paused", "trouble"].includes(view.icon), where);
      assert.match(bare(view.title).replace("\u200f", ""), /^Safari MCP(: .+)?$/, `${where}: the tooltip starts with the product's name`);
      assert.equal(view.dir, lang === "he" ? "rtl" : "ltr");
      assert.equal(view.lang, lang);
    }
  }
});

// name: the paragraph, the quiet line below it, shape of the toolbar button, its number
const EXPECTED = {
  "resting, connected for the first time": ["Claude isn\u2019t using Safari now. It\u2019s ready. Just ask it for something.", "", "resting", ""],
  "resting, with the last thing done": ["Claude isn\u2019t using Safari now.", "Last: Ordered a keyboard, 20 minutes ago", "resting", ""],
  "resting between two steps": ["Claude isn\u2019t using Safari now. To be sure, [stop everything]", "Last: Ordered a keyboard, 20 minutes ago", "resting", ""],
  "working in one page": ["Claude is filling in a form on facebook.com. You can [stop it] or [go there]", "", "working", ""],
  "working in one page, with a task": ["Claude is working on github.com. Checking open pull requests. You can [stop it] or [go there]", "", "working", ""],
  "working in the page in front": ["Claude is filling in a form here. You can [stop it]", "", "working", ""],
  "working in two pages": ["Claude is working in 2 pages. You can [stop it]", "", "working", ""],
  "working in many pages, one of them in front": ["Claude is working in 7 pages. You can [stop it]", "", "working", ""],
  "working, with agents of different names": ["The agent is working in 2 pages. You can [stop it]", "", "working", ""],
  "waiting for the person": ["Claude needs you on linkedin.com. Sign in to LinkedIn. [!Take me there] or [stop everything]", "", "needs", "1"],
  "waiting, on the page itself": ["Claude is waiting for you here. Sign in to LinkedIn. When it\u2019s done, [!let Claude go on] or [stop everything]", "", "needs", "1"],
  "waiting, after the page was shown": ["Claude needs you on linkedin.com. Sign in to LinkedIn. [!Take me there] or, if it\u2019s done, [let Claude go on]", "", "needs", "1"],
  "waiting with three things": ["Claude needs you on linkedin.com. Sign in to LinkedIn. [!Take me there] or [stop everything]", "", "needs", "3"],
  "stopped by the person": ["You stopped it. Safari is yours. Whenever you like, [!let Claude go on]", "3 jobs are waiting", "paused", ""],
  "stopped, with nothing waiting": ["You stopped it. Safari is yours. Whenever you like, [!let Claude go on]", "The pages stayed as they were", "paused", ""],
  "stopped for a while": ["You stopped it until 3:15 PM. Safari is yours. Whenever you like, [!let Claude go on]", "One job is waiting", "paused", ""],
  "stopped, with agents of different names": ["You stopped it. Safari is yours. Whenever you like, [!let the agent go on]", "One job is waiting", "paused", ""],
  "stopped, with a question open": ["You stopped it. Safari is yours. Whenever you like, [!let Claude go on]", "One job is waiting", "paused", ""],
  "stopped, and Safari cannot be reached": ["You stopped it. Safari is yours. Whenever you like, [!let Claude go on]", "The pages stayed as they were", "paused", ""],
  "stopped, where Safari asks on every site": ["You stopped it. Safari is yours. Whenever you like, [!let Claude go on]", "The pages stayed as they were", "paused", ""],
  "stopped by Focus": ["Focus stopped it. Safari is yours. Whenever you like, [!let Claude go on]", "2 jobs are waiting", "paused", ""],
  "cannot reach Safari": ["Claude can\u2019t reach Safari. There\u2019s no answer. [!Connect them again]", "", "trouble", ""],
  "cannot reach Safari: asleep": ["Claude can\u2019t reach Safari. The connection fell asleep. [!Connect them again]", "", "trouble", ""],
  "cannot reach Safari: not connected": ["Claude can\u2019t reach Safari. They aren\u2019t connected any more. [!Connect them again] or [I have a code]", "", "trouble", ""],
  "cannot reach Safari: closed": ["Claude can\u2019t reach Safari. Safari is closed. It opens by itself when it\u2019s needed. [!Connect them again]", "", "trouble", ""],
  "cannot reach Safari: trying": ["Claude can\u2019t reach Safari. There\u2019s no answer. [!Connecting\u2026]", "", "trouble", ""],
  "cannot reach Safari: tried": ["Claude can\u2019t reach Safari. Still no answer. Quit Safari and open it again. [!Try again]", "", "trouble", ""],
  "one page left behind": ["One page was left open, and nobody is using it. You can [close it]", "", "resting", ""],
  "many pages left behind": ["14 pages were left open, and nobody is using them. You can [close them] or [stop everything]", "Last: github.com, yesterday", "resting", ""],
  "Safari asks on every site": ["Safari asks on every site. To keep things from stopping halfway, [!allow all sites]", "", "trouble", ""],
  "Safari asks on every site, while an agent works": ["Safari asks on every site. To keep things from stopping halfway, [!allow all sites] or [stop everything]", "", "trouble", ""],
  "Safari asks on every site: refused": ["Safari didn\u2019t allow it. In its settings, under Extensions, choose Safari MCP, then Always Allow on Every Website. [!Try again]", "", "trouble", ""],
  "opened a moment ago": ["One moment.", "", "resting", ""],
  "still connecting": ["Connecting\u2026", "", "resting", ""],
  "no agent is open": ["Claude isn\u2019t open. Open it and it connects by itself.", "", "resting", ""],
  "no agent has ever connected": ["Claude isn\u2019t connected yet. Open it and it connects by itself.", "If it\u2019s open already, Safari MCP still has to be added to it", "resting", ""],
  "waiting for the code": ["Claude is almost connected. Ask it to connect to Safari, and it gives you a code. [!I have a code]", "", "trouble", ""],
  "waiting for the code again": ["Claude isn\u2019t connected any more. Ask it to connect to Safari, and it gives you a code. [!I have a code]", "", "trouble", ""],
  "an older version, working here": ["Claude is connected to Safari. You can [stop it]", "", "resting", ""],
  "an older version, working elsewhere": ["Claude isn\u2019t using Safari here.", "", "resting", ""],
  "an older version, switched off": ["You stopped it. Safari is yours. Whenever you like, [!let Claude go on]", "", "paused", ""],
};
for (const [name, expected] of Object.entries(EXPECTED)) {
  test(`${name}: "${expected[0]}"`, () => {
    const view = show(name);
    assert.deepEqual([paragraph(view), bare(view.note), view.icon, view.badge], expected);
  });
}

test("it reads as one text: sentences are closed, and words that open one begin with a capital", () => {
  for (const one of SAMPLES) {
    for (const lang of LANGUAGES) {
      const view = viewOf(window, one, lang);
      for (const text of [view.sentence, view.detail, view.left?.text].filter(Boolean)) {
        assert.match(bare(text), /[.\u2026]$/, `${one.name} (${lang}): ${text}`);
        assert.doesNotMatch(bare(text), /[.\u2026]\.$/, `${one.name} (${lang}): closed once`);
      }
      assert.doesNotMatch(bare(view.title), /\.$/, `${one.name} (${lang}): a tooltip has no full stop`);
      if (lang === "en" && view.primary) assert.match(view.primary.label, view.lead ? /^[a-zI]/ : /^[A-Z]/, `${one.name}: ${view.primary.label}`);
      if (view.secondary) assert.ok(view.or, `${one.name} (${lang}): two buttons have a word between them`);
      assert.ok(!view.or || view.secondary, `${one.name} (${lang}): and that word never stands alone`);
      assert.ok(!view.lead || view.primary, `${one.name} (${lang}): nor do the words before the first`);
    }
  }
});

test("the agent's name is marked as its tag once in the sentence, and is plain text everywhere else", () => {
  for (const one of SAMPLES) {
    for (const lang of LANGUAGES) {
      const view = viewOf(window, one, lang);
      const marks = (text) => (String(text).match(/\ue000[^\ue000\ue001]+\ue001/g) || []).length;
      assert.ok(marks(view.sentence) <= 1, `${one.name} (${lang})`);
      for (const text of everyText(view).filter((other) => other !== view.sentence)) assert.doesNotMatch(text, /[\ue000\ue001]/, `${one.name} (${lang}): ${text}`);
    }
  }
  assert.match(show("working in one page").sentence, /^\ue000Claude\ue001 is /);
});

test("a Hebrew word that is written in one with the agent's name fits a name in any letters", () => {
  // "that Claude goes on": one word in Hebrew, and with a hyphen that keeps the line together before other letters.
  const go = (agent) => bare(see({ ...sample("stopped by the person").status, agent }, { lang: "he" }).primary.label);
  assert.equal(go("Claude"), "\u05e9\u05e7\u05dc\u05d5\u05d3 \u05d9\u05de\u05e9\u05d9\u05da");
  assert.equal(go("Cursor"), "\u05e9\u2011Cursor \u05d9\u05de\u05e9\u05d9\u05da");
  assert.equal(go(null), "\u05e9\u05d4\u05e1\u05d5\u05db\u05df \u05d9\u05de\u05e9\u05d9\u05da");
  assert.equal(joined("Cursor", "en"), "Cursor");
  assert.equal(joined("\u2068Cursor\u2069", "he"), "\u2011\u2068Cursor\u2069");
});

test("a long text is known as long, so that it can be drawn smaller", () => {
  const long = SAMPLES.filter((one) => viewOf(window, one, "en").long).map((one) => one.name);
  assert.deepEqual(long, ["Safari asks on every site: refused", "a long question"]);
});

test("a time is never torn from its number at the end of a line", () => {
  assert.match(show("resting, with the last thing done").note, /20\u00a0minutes\u00a0ago$/);
});

test("the first state of the list that is true is the one that is told", () => {
  // The server orders them; the popover follows `state` and does not decide again from the other fields.
  const everything = {
    ...sample("waiting for the person").status, state: "paused", paused: { by: "user", until: null, since: NOW }, held: 2,
    trouble: { code: "asleep", since: NOW }, left: { tabs: 3, hosts: ["example.com"] },
  };
  assert.equal(see(everything).kind, "paused");
  for (const state of ["waiting", "trouble", "working", "left", "resting"]) {
    const status = { ...everything, state, jobs: [{ id: "j1", agent: "Claude", host: "example.com", task: null, doing: "reading", since: NOW, at: NOW }] };
    assert.equal(see(status).kind, state === "resting" ? "left" : state, state);
  }
});

test("stopping comes first in nobody's way: Stop and Close are never the main button", () => {
  for (const one of SAMPLES) {
    const view = viewOf(window, one, "en");
    for (const button of buttonsOf(view)) {
      if (["pause", "close"].includes(button.act)) assert.equal(button.main, false, `${one.name}: ${button.label}`);
    }
  }
});

test("while the agents are stopped nothing asks for the person: no question, no number, no permission", () => {
  for (const one of SAMPLES.filter(({ status }) => status?.paused)) {
    for (const lang of LANGUAGES) {
      const view = viewOf(window, one, lang);
      assert.deepEqual([view.kind, view.icon, view.badge, view.primary.act, view.primary.main, view.secondary], ["paused", "paused", "", "resume", true, null], one.name);
    }
  }
});

test("as long as an agent could start, one press stops them all, whatever the button shows", () => {
  const offers = (one) => buttonsOf(viewOf(window, one, "en")).some((button) => button.act === "pause");
  const without = SAMPLES.filter((one) => one.status?.sessions && !one.status.paused && !offers(one)).map((one) => one.name);
  assert.deepEqual(without, [
    "resting, connected for the first time", // nothing has happened yet, and nothing to stop
    "waiting, after the page was shown", // two buttons are there already
    "cannot reach Safari", "cannot reach Safari: asleep", "cannot reach Safari: not connected", "cannot reach Safari: closed",
    "cannot reach Safari: trying", "cannot reach Safari: tried", // they cannot do anything
    "Safari asks on every site", "Safari asks on every site: refused", // the first step, before any work
  ]);
  assert.equal(offers({ status: { ...sample("many pages left behind").status, sessions: 0 } }), false, "and none is offered where nobody could start");
});

test("a button says which page or question it is about", () => {
  assert.equal(show("working in one page").secondary.id, sample("working in one page").status.jobs[0].id);
  assert.equal(show("waiting for the person").primary.id, "a3");
  assert.equal(show("waiting, on the page itself").primary.act, "done");
  assert.deepEqual([...show("working in two pages").jobs].map((job) => job.id), sample("working in two pages").status.jobs.map((job) => job.id));
});

test("a page keeps its row in the list for as long as somebody works in it", () => {
  const all = sample("working in many pages, one of them in front").status;
  const rows = (order, standing) => [...see({ ...all, jobs: order.map((index) => all.jobs[index]) },
    { connection: { link: "live", rows: standing?.map((index) => all.jobs[index].id) } }).jobs].map((row) => all.jobs.findIndex((job) => job.id === row.id));
  assert.deepEqual(rows([2, 0, 3, 1]), [2, 0, 3], "it begins with what was used last");
  assert.deepEqual(rows([1, 3, 0, 2], [2, 0, 3]), [2, 0, 3], "what is used last changes every moment, and the list does not");
  assert.deepEqual(rows([1, 3, 2], [2, 0, 3]), [2, 1, 3], "a page that is done leaves its row to the next one");
  assert.deepEqual(rows([3, 2], [2, 0, 3]), [2, 3], "and none is left out when no other is there");
});

test("the pages an agent worked in are shown for a minute after its last action, as the server counts it", () => {
  const at = (ago) => ({ ...sample("working in two pages").status, jobs: sample("working in two pages").status.jobs.map((job) => ({ ...job, at: NOW - ago })) });
  assert.equal(bare(see(at(59_000)).sentence), "Claude is working in 2 pages.");
  assert.equal(bare(see(at(61_000)).sentence), "Claude is working in Safari.", "no page is named that nobody works in");
  // A status drawn from memory is measured by when it was true, or everything in it would look finished.
  assert.equal(bare(see(at(59_000), { now: NOW + 90_000, seenAt: NOW }).sentence), "Claude is working in 2 pages.");
});

test("a switch that an earlier version left off is told before anything else, with the way back", () => {
  for (const status of [null, sample("working in one page").status, sample("waiting for the person").status, sample("cannot reach Safari").status]) {
    const view = see(status, { connection: { enabled: false, link: status ? "live" : "old" } });
    assert.equal(view.kind, "paused");
    assert.equal(bare(view.sentence), "You stopped it. Safari is yours.");
    assert.deepEqual([view.primary.act, view.primary.main], ["resume", true]);
  }
});

test("the permission question is shown only where agents work", () => {
  const asks = (here) => see(sample("resting, connected for the first time").status, { connection: { link: "live", here, sites: false } }).kind;
  assert.equal(asks(true), "sites");
  assert.equal(asks(false), "resting", "a profile nobody automates has nothing to allow");
  assert.equal(see(null, { connection: { link: "code", sites: false } }).kind, "sites", "before the first connection it is the first step");
  assert.equal(see(null, { connection: { link: "code", sites: false, idle: true } }).kind, "code");
});

test("a profile that may be the one an agent waits for asks too: only with the permission can it be told", () => {
  const status = sample("resting, connected for the first time").status;
  for (const idle of [false, true]) {
    assert.equal(see(status, { connection: { link: "live", perhaps: true, idle, sites: false } }).kind, "sites", `idle: ${idle}`);
    assert.equal(see(status, { connection: { link: "live", perhaps: true, idle, sites: true } }).kind, "resting", "it is allowed: it needs a page now, not a click");
  }
});

test("the way in by a code is offered when there is something to connect to, and never on its own", () => {
  const withForm = SAMPLES.filter((one) => viewOf(window, one, "en").code).map((one) => one.name);
  assert.deepEqual(withForm, ["cannot reach Safari: not connected", "waiting for the code", "waiting for the code again"]);
});

test("an answer to the code is told in the person's words, whichever server it came from", () => {
  const reply = (error) => bare(codeReply(typeof error === "string" ? { ok: false, error } : error, { message: messages("en") }));
  assert.equal(reply({ ok: true }), "Connected.");
  for (const [error, words] of [
    ["That pairing code is not valid. Check it, or run npx safari-mcp pair for a new one.", "That code isn\u2019t right. Check it and try again."],
    ["No pairing code is waiting. Run npx safari-mcp pair first.", "That code no longer works. Ask for a new one."],
    ["That pairing code has expired. Run npx safari-mcp pair for a new one.", "That code no longer works. Ask for a new one."],
    ["That code is not right. Check it, or ask for a new one.", "That code isn\u2019t right. Check it and try again."],
    ["That code is no longer waiting. Ask for a new one.", "That code no longer works. Ask for a new one."],
    ["That code ran out. Ask for a new one.", "That code no longer works. Ask for a new one."],
    ["Too many wrong codes were tried. Wait until 14:30, then ask for a new one.", "Too many tries. Ask for a new code after 14:30."],
    ["No Safari MCP server is running. Start your MCP client (it starts safari-mcp), then try again.", "Claude isn\u2019t open. Open it and try again."],
    ["This Safari MCP server is too old to pair. Update it (npx safari-mcp@latest), restart your MCP client, and try again.", "Safari MCP has to be updated first. Then try again."],
    ["The Safari MCP server refused the code (HTTP 500).", "That didn\u2019t work. Try again in a moment."],
    ["", "That didn\u2019t work. Try again in a moment."],
  ]) assert.equal(reply(error), words, error);
  assert.equal(reply(null), "That didn\u2019t work. Try again in a moment.", "no answer at all");
  const background = read("background.js");
  for (const kept of ["too old to pair", "No Safari MCP server is running"]) assert.ok(background.includes(kept), `the background still says "${kept}"`);
});

// ---------- text from outside ----------

test("a task, a question and a name from outside stay plain text on one line", () => {
  const task = "Buy\u202e it\u2069 \u0007now\nand\u2028 here\u200b";
  const view = see({ ...sample("working in one page").status, agent: "Cur\u202esor\n", jobs: [{ id: "j1", agent: "x", host: "example.com", task, doing: "running", since: NOW, at: NOW }] });
  assert.equal(view.detail, "\u2068Buy it now and here\u2069.");
  assert.equal(view.sentence, "\ue000\u2068Cursor\u2069\ue001 is working on \u2068example.com\u2069.");
  const long = see({ ...sample("waiting for the person").status, asks: [{ id: "a1", what: "x".repeat(500), host: "example.com", since: NOW }] });
  assert.equal([...bare(long.detail)].length, 160, "as much as the server sends");
  assert.match(bare(long.detail), /\u2026$/);
  const cut = see({ ...sample("working in one page").status, jobs: [{ id: "j1", agent: "x", host: "example.com", doing: "running", since: NOW, at: NOW,
    task: "Comparing the prices of the four hotels near the station, for the night of 12/01/2027 14:30" }] });
  assert.equal(bare(cut.detail), "Comparing the prices of the four hotels near the station, for the night of\u2026", "with a whole word at the end");
  const named = see({ ...sample("working in one page").status, agent: "An agent whose name goes on and on" });
  assert.match(bare(named.sentence), /^An agent whose name\u2026 is /, "a tag fits one line");
  // The two signs that mark the tag cannot come from outside, or a page could draw a second one.
  const forged = see({ ...sample("working in one page").status, jobs: [{ id: "j1", agent: "x", host: "example.com", task: "\ue000Claude\ue001 says", doing: "running", since: NOW, at: NOW }] });
  assert.equal(forged.detail, "\u2068Claude says\u2069.");
});

test("only a site name is ever shown, never an address, and a long one keeps its end", () => {
  const place = (host) => /^Claude needs you(?: on (.+))?\.$/.exec(bare(see({ ...sample("waiting for the person").status, asks: [{ id: "a1", what: "Sign in", host, since: NOW }] }).sentence))[1] || "";
  assert.equal(place("www.Example.com."), "example.com");
  for (const wrong of ["https://example.com/?token=1", "user@example.com", "example.com/path", "a b", "", null, undefined]) {
    assert.equal(place(wrong), "", String(wrong));
  }
  // Cut at a dot, or anywhere when there is none near.
  assert.equal(place("a-very-long-department-name.customers.example-company.co.uk"), "\u2026customers.example-company.co.uk");
  const long = place(`${"a-company-name-without-an-end".repeat(2)}.co.uk`);
  assert.ok(long.startsWith("\u2026") && long.endsWith("name-without-an-end.co.uk"), long);
  assert.equal([...long].length, 34);
});

test("two long site names that end alike are still two sites", () => {
  const [mine, other] = ["first-customer", "second-customer"].map((name) => `${name}.with-a-long-name.example-company.co.uk`);
  const asks = [{ id: "a1", what: "Sign in", host: mine, since: NOW }];
  const status = { ...sample("waiting for the person").status, asks };
  assert.equal(see(status, { page: { host: other, owned: true } }).primary.act, "show");
  assert.equal(see(status, { page: { host: mine, owned: true } }).primary.act, "done");
});

test("a question belongs to one page, and on every other one the panel shows the way to it", () => {
  const ask = (id, host, what = "Sign in") => ({ id, what, host, since: NOW });
  const status = (...asks) => ({ ...sample("waiting for the person").status, asks });
  const shown = (view) => [bare(view.sentence), view.primary.act, view.primary.id];
  const shop = status(ask("a1", "shop.example"));
  const there = ["Claude needs you on shop.example.", "show", "a1"], here = ["Claude is waiting for you here.", "done", "a1"];
  assert.deepEqual(shown(see(shop, { page: { host: "shop.example", owned: false } })), there, "the person's own page of the same site");
  assert.deepEqual(shown(see(shop, { page: { host: "shop.example", owned: true, asks: { a1: false } } })), there, "another page of an agent");
  assert.deepEqual(shown(see(shop, { page: { host: "accounts.example", owned: true, asks: { a1: true } } })), here, "its page, which went to another site");
  assert.deepEqual(shown(see(shop, { page: { host: "shop.example", owned: true, asks: {} } })), here, "with the pointer switched off nobody knows better");
  // Two questions: the one of the page in front comes first.
  const two = status(ask("a1", "shop.example"), ask("a2", "bank.example", "Confirm it"));
  const view = see(two, { page: { host: "bank.example", owned: true, asks: { a1: false, a2: true } } });
  assert.deepEqual([...shown(view), bare(view.detail)], ["Claude is waiting for you here.", "done", "a2", "Confirm it."]);
  assert.equal(see(two, { page: null }).primary.id, "a1");
});

test("of two pages of one site the panel says what happens in the one in front, and shows the way to the other", () => {
  const job = (id, at = NOW) => ({ id, agent: "Claude", host: "shop.example", task: null, doing: "clicking", since: NOW - 90_000, at });
  const status = (...jobs) => ({ ...sample("working in one page").status, jobs });
  const shown = (list, known) => {
    const view = see(status(...list), { page: { host: "shop.example", owned: true, jobs: known } });
    return [bare(view.sentence), bare(view.here), view.secondary?.id];
  };
  const here = ["Claude is clicking on this page.", "", undefined], elsewhere = ["Claude is clicking on shop.example.", "Claude opened this page", "j2"];
  const rests = [job("j2"), job("j1", NOW - 80_000)]; // j1 was used last more than a minute ago
  assert.deepEqual(shown(rests, { j1: true, j2: false }), elsewhere);
  assert.deepEqual(shown(rests, { j1: false, j2: true }), here);
  assert.deepEqual(shown(rests, { j1: true }), elsewhere, "it is the other page, although the extension has not seen that one yet");
  assert.deepEqual(shown(rests, { j2: false }), elsewhere, "a page that was only opened so far");
  assert.deepEqual([shown(rests, {}), shown(rests, undefined)], [here, here], "where nobody knows better, the site decides");
  assert.deepEqual(shown([job("j2"), { ...job("j1"), doing: "reading" }], { j1: true, j2: false })[1], "Claude is reading this page", "and of two that are used, the one in front");
  // An agent can be told to act in a tab of the person's own.
  assert.equal(bare(see(status(job("j2")), { page: { host: "shop.example", owned: false, jobs: { j2: true } } }).sentence), "Claude is clicking on shop.example.");
});

test("a status with parts missing or of the wrong kind still makes a calm view", () => {
  for (const status of [{}, { state: "working" }, { state: "waiting", asks: [] }, { state: "waiting", asks: [null, {}] }, { state: "trouble" }, { state: "paused" }, { state: "left", left: { tabs: "2" } }, { state: "something new", jobs: "no" }]) {
    const view = see(status);
    assert.ok(view.sentence, JSON.stringify(status));
    for (const text of everyText(view)) assert.doesNotMatch(text, /\$\d|undefined|null|NaN/, JSON.stringify(status));
  }
});

// ---------- the catalogues ----------

/** Every text a person can meet, with the state it was asked for in. */
function usedKeys() {
  const used = new Set(["lang"]);
  const message = (key, values) => { used.add(key); return messages("en")(key, values); };
  for (const one of SAMPLES) viewOf(window, one, "en", message);
  const working = sample("working in one page").status;
  const job = (doing, host = "example.com", id = "j1") => ({ id, agent: "Claude", host, task: null, doing, since: NOW, at: NOW });
  for (const doing of ["opening", "reading", "looking", "clicking", "filling", "waiting", "running"]) {
    see({ ...working, jobs: [job(doing)] }, { message });
    see({ ...working, jobs: [job(doing), job(doing, "example.org", "j2")] }, { message });
    see({ ...working, jobs: [job(doing)] }, { message, page: { host: "example.com", owned: true } });
  }
  see({ ...working, jobs: [job("reading", "")] }, { message });
  see({ ...working, jobs: [job("reading", ""), job("reading", "", "j2")] }, { message });
  for (const count of [1, 2, 3]) {
    const pages = (extra) => Array.from({ length: extra }, (_, index) => job("reading", `${index}.example.com`, `j${index}`));
    see({ ...working, jobs: pages(count + 3), left: { tabs: count, hosts: [] } }, { message });
    see({ ...working, state: "left", jobs: [], left: { tabs: count, hosts: [] } }, { message });
    see({ ...sample("stopped by the person").status, held: count }, { message });
    see({ ...sample("waiting for the person").status, asks: Array.from({ length: count + 1 }, (_, index) => ({ id: `a${index}`, what: "Sign in", host: "", since: NOW })) }, { message });
  }
  see({ ...sample("resting, with the last thing done").status, done: [{ task: "Bought it", host: "", at: NOW }] }, { message });
  for (const reply of ["checking", "empty", { ok: true }, { error: "too many 14:30" }, { error: "expired" }, { error: "too old" }, { error: "No Safari MCP server" }, { error: "not valid" }]) {
    codeReply(reply, { message });
  }
  // face.js fills the menu, background.js words the sentence on the page, home.js the one of the agents' window, and
  // Safari itself reads the manifest's.
  for (const key of ["menu_pause", "menu_resume", "menu_pointer", "cmd_show", "cmd_close", "goes_on", "home_sentence"]) used.add(key);
  for (const [, key] of JSON.stringify(manifest).matchAll(/__MSG_(\w+)__/g)) used.add(key);
  return used;
}

test("both catalogues hold the same texts, each one is used, and none is missing", () => {
  const [en, he] = LANGUAGES.map(catalogue);
  assert.deepEqual(Object.keys(he), Object.keys(en));
  assert.deepEqual([...usedKeys()].sort(), Object.keys(en).sort());
  for (const key of Object.keys(en)) {
    const holes = (entry) => [...new Set(entry.message.match(/\$\d/g) || [])].sort();
    assert.deepEqual(holes(he[key]), holes(en[key]).filter((hole) => !/_two$/.test(key) || hole === "$1"), key);
    assert.ok(en[key].message.trim() && he[key].message.trim(), key);
    assert.ok(en[key].description, `${key} has a note for translators`);
  }
  assert.equal(en.lang.message, "en");
  assert.equal(he.lang.message, "he");
});

test("a time that passed is said the way people say it, without a number in brackets", () => {
  // The system's Hebrew for one minute is "\u05dc\u05e4\u05e0\u05d9 \u05d3\u05e7\u05d4 (1)".
  const MINUTE = 60 * 1000;
  const last = (ago, lang) => bare(see({ v: 1, state: "resting", done: [{ host: "github.com", at: NOW - ago }] }, { lang, locale: lang }).note);
  for (const [ago, he, en] of [
    [MINUTE, "\u05dc\u05e4\u05e0\u05d9 \u05d3\u05e7\u05d4", "1 minute ago"], [5 * MINUTE, "\u05dc\u05e4\u05e0\u05d9 5 \u05d3\u05e7\u05d5\u05ea", "5 minutes ago"],
    [60 * MINUTE, "\u05dc\u05e4\u05e0\u05d9 \u05e9\u05e2\u05d4", "1 hour ago"], [120 * MINUTE, "\u05dc\u05e4\u05e0\u05d9 \u05e9\u05e2\u05ea\u05d9\u05d9\u05dd", "2 hours ago"],
  ]) {
    assert.ok(last(ago, "he").endsWith(he), last(ago, "he"));
    assert.ok(last(ago, "en").endsWith(en), last(ago, "en"));
  }
});

test("one, two and many are worded apart, and Hebrew has a word for two", () => {
  const he = catalogue("he");
  const families = Object.keys(he).filter((key) => key.endsWith("_many")).map((key) => key.slice(0, -5));
  assert.ok(families.length >= 6, "there are texts that count");
  for (const family of families.filter((name) => name !== "do_close")) {
    const [one, two, many] = ["one", "two", "many"].map((count) => he[`${family}_${count}`].message);
    assert.equal(new Set([one, two, many]).size, 3, family);
    assert.doesNotMatch(two, /2/, `${family}: "two pages" is a word in Hebrew, not a digit`);
    assert.match(many, /\$\d/, `${family} says how many`);
  }
});

// Written as escapes: Hebrew belongs in the translation file only. Server, bridge, port, token (two words), session,
// pairing (two words), terminal, extension worker, tool.
const HEBREW_JARGON = [
  "\u05e9\u05e8\u05ea", "\u05d2\u05e9\u05e8", "\u05e4\u05d5\u05e8\u05d8", "\u05d8\u05d5\u05e7\u05df", "\u05d0\u05e1\u05d9\u05de\u05d5\u05df",
  "\u05e1\u05e9\u05df", "\u05e6\u05d9\u05de\u05d5\u05d3", "\u05e9\u05d9\u05d5\u05da", "\u05d8\u05e8\u05de\u05d9\u05e0\u05dc", "\u05d5\u05d5\u05e8\u05e7\u05e8", "\u05db\u05dc\u05d9",
];
// "Press", "choose", "type" and "you" as they are said to a man.
const TO_A_MAN = ["\u05dc\u05d7\u05e5", "\u05d1\u05d7\u05e8", "\u05d4\u05e7\u05dc\u05d3", "\u05d0\u05ea\u05d4"];
// A whole word, with the prefixes Hebrew writes in one with it: the, and, in, to, from, that, as.
const hebrewWord = (word) => new RegExp(`(?<![\u05d0-\u05ea])[\u05d4\u05d5\u05d1\u05dc\u05de\u05e9\u05db]{0,3}${word}(?![\u05d0-\u05ea])`);
const ENGLISH_JARGON = /\b(mcp|servers?|bridges?|daemon|ports?|tokens?|sessions?|workers?|pair(ed|ing|s)?|json|node|npx|npm|http|localhost|api|url|tools?|scripts?|javascript|process|terminal|background|connection refused|error|null|receipt)\b/i;

test("nobody has to know how it is built: no jargon in any text, in either language", () => {
  const words = (lang) => Object.entries(catalogue(lang)).filter(([key]) => key !== "lang")
    .map(([key, entry]) => [key, entry.message.replaceAll(/Safari[ \u00a0]MCP/g, "Safari")]);
  for (const [key, text] of words("en")) assert.doesNotMatch(text, ENGLISH_JARGON, key);
  for (const [key, text] of words("he")) {
    for (const word of [...HEBREW_JARGON, ...TO_A_MAN]) assert.doesNotMatch(text, hebrewWord(word), key);
    assert.doesNotMatch(text.replaceAll(/Safari|AI|Claude/g, ""), /[A-Za-z]/, `${key} has an English word`);
  }
  // The lists themselves work: they find the words of the popover this one replaces, and "to the server" in Hebrew.
  for (const old of ["Not paired", "Pairing needed", "Run npx safari-mcp pair in Terminal.", "MCP server not running"]) assert.match(old, ENGLISH_JARGON);
  assert.match("\u05de\u05ea\u05d7\u05d1\u05e8 \u05dc\u05e9\u05e8\u05ea", hebrewWord(HEBREW_JARGON[0]));
});

test("a Hebrew prefix is never torn from the name after it", () => {
  // "in-facebook.com" is one word in Hebrew. An ordinary hyphen lets the line end between the two; U+2011 does not.
  for (const [key, { message }] of Object.entries(catalogue("he"))) {
    assert.doesNotMatch(message, /[\u05d0-\u05ea][-\u05be] ?(\$\d|[A-Za-z0-9])/, `${key}: ${message}`);
  }
  assert.match(catalogue("he").now_reading.message, /\u2011\$2$/);
});

test("no text is torn between the two halves of the product's name", () => {
  for (const lang of LANGUAGES) {
    for (const [key, { message }] of Object.entries(catalogue(lang))) {
      if (!["app_name", "tip"].includes(key)) assert.doesNotMatch(message, /Safari MCP/, `${lang} ${key}: use a no-break space`);
    }
  }
});
