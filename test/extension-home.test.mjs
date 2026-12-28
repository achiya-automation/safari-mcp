// What the window of the agents shows (popup/home.html): a page of the extension's own that does not move. Safari
// never puts the page in front to sleep, so a website left there costs as much as if somebody looked at it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { sleep, startLab, until } from "./extension-lab.mjs";

const HOME = "safari-web-extension://0123ABCD-test/popup/home.html";
const read = (name) => readFileSync(new URL(`../extension/popup/${name}`, import.meta.url), "utf8");

/** The extension connected, in a Safari without a window unless the test asks for the person's. */
async function lab(t, options) {
  const made = await startLab({ window: false, ...options });
  t.after(() => made.stop());
  await made.connected();
  const { safari } = made;
  made.tabs = () => [...safari.tabs.values()];
  made.at = (url) => made.tabs().find((tab) => tab.url === url);
  made.inFront = () => made.tabs().filter((tab) => tab.active).map((tab) => tab.url);
  made.personOpens = (url) => safari.asPerson(({ select }) => select(made.at(url).id));
  return made;
}

test("the window that is opened for the agents shows it, and their tabs open behind it", async (t) => {
  const { bridge, safari, tabs, inFront } = await lab(t);
  await Promise.all(["A", "B"].map((name) => bridge.open(name, `https://${name}.example/`)));
  assert.equal(safari.seen.windowsCreated, 1);
  assert.deepEqual(inFront(), [HOME]);
  assert.equal(tabs().length, 3, "one page of ours and one tab for each of the two");
  assert.deepEqual(safari.seen.selected.length, 1, "a tab came to the front on the way");

  const { result } = await bridge.send("list_tabs", { sessionId: "A" }, "A");
  assert.deepEqual(result.map((tab) => new URL(tab.safeUrl).host).sort(), ["a.example", "b.example"]);
});

test("where Safari does not open it, the agent's tab is the window's only one, as before", async (t) => {
  const { bridge, safari, tabs } = await lab(t);
  const create = safari.browser.windows.create;
  safari.browser.windows.create = async (options) => {
    if (options.url === HOME) throw new Error("Invalid call to windows.create()");
    return create(options);
  };
  const a = await bridge.open("A", "https://a.example/");
  assert.deepEqual(tabs().map((tab) => tab.url), ["https://a.example/"]);
  assert.equal((await a.send("read_page")).error, null);
});

test("the last tab of a window turns into it", async (t) => {
  const { bridge, safari, mine, tabs } = await lab(t, { window: true });
  const a = await bridge.open("A", "https://a.example/");
  safari.asPerson(({ removeTab }) => removeTab(mine.id));
  const { result } = await a.send("close_tab");
  assert.match(result, /^Last remaining tab blanked instead of closed/);
  assert.equal(safari.seen.lastTabClosed, 0);
  assert.deepEqual(tabs().map((tab) => tab.url), [HOME]);

  // And it serves the next agent like the one of a new window.
  await bridge.open("B", "https://b.example/");
  assert.deepEqual(tabs().map((tab) => [tab.url, tab.active]), [[HOME, true], ["https://b.example/", false]]);
});

test("when the tab in front is closed it comes there, and not the tab beside it", async (t) => {
  const { bridge, safari, inFront, personOpens } = await lab(t);
  const urls = ["https://a.example/", "https://b.example/", "https://c.example/"];
  const [, b] = [await bridge.open("A", urls[0]), await bridge.open("B", urls[1]), await bridge.open("C", urls[2])];
  personOpens(urls[1]);
  safari.seen.selected.length = 0;
  assert.equal((await b.send("close_tab")).result, "Tab closed");
  await until(() => inFront()[0] === HOME, "the page in front");
  await sleep(50);
  assert.equal(safari.seen.selected.length, 1, "another tab was in front for a moment");
});

test("closing a tab behind it changes nothing in front", async (t) => {
  const { bridge, safari, inFront, personOpens } = await lab(t);
  const a = await bridge.open("A", "https://a.example/");
  await bridge.open("B", "https://b.example/");
  personOpens("https://b.example/");
  assert.equal((await a.send("close_tab")).result, "Tab closed");
  await sleep(50);
  assert.deepEqual(inFront(), ["https://b.example/"]);
  assert.equal(safari.tabs.size, 2);
});

test("it comes back when the person had closed it, and never into a window with a tab of the person", async (t) => {
  const { bridge, safari, at, tabs, inFront, personOpens } = await lab(t);
  const a = await bridge.open("A", "https://a.example/");
  const b = await bridge.open("B", "https://b.example/");
  await bridge.open("C", "https://c.example/");
  safari.asPerson(({ removeTab }) => removeTab(at(HOME).id));
  personOpens("https://a.example/");
  assert.equal((await a.send("close_tab")).result, "Tab closed");
  await until(() => inFront()[0] === HOME, "the page in front");
  assert.equal(tabs()[0].url, HOME, "it is the window's first tab");

  safari.asPerson(({ removeTab }) => removeTab(at(HOME).id));
  safari.openTab({ url: "https://person.example/" });
  personOpens("https://b.example/");
  assert.equal((await b.send("close_tab")).result, "Tab closed");
  await sleep(50);
  assert.deepEqual(tabs().map((tab) => tab.url), ["https://c.example/", "https://person.example/"]);
});

test("after a picture it is in front again, also when the tab that was there has gone meanwhile", async (t) => {
  const { bridge, safari, inFront, at, personOpens } = await lab(t, { safari: { captureMs: 150 } });
  const a = await bridge.open("A", "https://a.example/");
  await bridge.open("B", "https://b.example/");
  assert.equal((await a.send("screenshot")).error, null);
  await until(() => inFront()[0] === HOME, "the page in front");

  personOpens("https://b.example/");
  const picture = a.send("screenshot");
  await until(() => safari.seen.captures === 2, "the second picture");
  safari.asPerson(({ removeTab }) => removeTab(at("https://b.example/").id));
  assert.equal((await picture).error, null);
  await until(() => inFront()[0] === HOME, "the page in front after the second picture");
});

test("a session without a tab is told what to do, and is not given this page", async (t) => {
  const { bridge, at } = await lab(t);
  await bridge.open("A", "https://a.example/");
  for (const type of ["read_page", "snapshot", "screenshot"]) {
    const { error } = await bridge.send(type, { sessionId: "new" }, "new");
    assert.match(error, new RegExp(`^${type} did not start: this session has no tab yet.*safari_new_tab first`));
  }
  assert.match((await bridge.send("navigate", { sessionId: "new", url: "https://new.example/" }, "new")).error, /safari_new_tab first/);
  assert.equal((await bridge.send("list_tabs", { sessionId: "new" }, "new")).error, null);
  assert.ok(at(HOME));
});

test("a window that Safari brings back gets the page under its present address", async (t) => {
  const { bridge, safari, at, tabs } = await lab(t);
  const a = await bridge.open("A", "https://a.example/");
  await bridge.open("B", "https://b.example/");
  Object.assign(at(HOME), { url: HOME.replace("0123ABCD", "9999FFFF") });
  assert.equal((await a.send("close_tab")).result, "Tab closed");
  await until(() => at(HOME), "the page under its present address");
  assert.equal(tabs().length, 2);
  assert.equal(safari.seen.windowsCreated, 1);
});

/** Runs the page's script with the few things of a page that it may use. A timer or a request would throw. */
async function written({ agent, words = {} }) {
  const line = { parts: [], replaceChildren(...parts) { this.parts = parts; } };
  const element = () => ({ children: [], append(...parts) { this.children.push(...parts); } });
  const heard = [];
  const document = {
    documentElement: {}, hidden: false, createElement: element,
    querySelector: (selector) => (selector === "p" ? line : null),
    addEventListener: (name, call) => heard.push([name, call]),
  };
  const kept = { mcpFaceAgent: agent };
  const world = vm.createContext({
    document,
    browser: {
      i18n: { getMessage: (key, values) => (words[key] || "").replace("$1", values[0]) },
      storage: { local: { get: async (key) => ({ [key]: kept[key] }) } },
    },
  });
  vm.runInContext(read("home.js"), world);
  const text = () => line.parts.map((part) => (typeof part === "string" ? part : `[${part.children[0].textContent}]`)).join("");
  await sleep(5);
  return { text: text(), page: document.documentElement, again: async (name) => {
    kept.mcpFaceAgent = name;
    for (const [event, call] of heard) { assert.equal(event, "visibilitychange"); call(); }
    await sleep(5);
    return text();
  } };
}

test("its sentence names the agent, in the person's language", async () => {
  assert.equal((await written({ agent: "claude" })).text, "[Claude] works in this window.");
  assert.equal((await written({})).text, "[The agent] works in this window.");
  const hebrew = await written({ agent: "Claude", words: {
    lang: "he", agent_claude: "\u05e7\u05dc\u05d5\u05d3", home_sentence: "$1 \u05e2\u05d5\u05d1\u05d3 \u05d1\u05d7\u05dc\u05d5\u05df \u05d4\u05d6\u05d4",
  } });
  assert.equal(hebrew.text, "[\u05e7\u05dc\u05d5\u05d3] \u05e2\u05d5\u05d1\u05d3 \u05d1\u05d7\u05dc\u05d5\u05df \u05d4\u05d6\u05d4.");
  assert.deepEqual({ ...hebrew.page }, { lang: "he", dir: "rtl" });

  // A name comes from outside: one short line, and nothing in it that turns the direction of the sentence.
  const strange = await written({ agent: "\u202eEvil\n  \uE000 $1 agent with a very long name" });
  assert.match(strange.text, /^\[Evil \uE000 \$1 agent wit\u2026\] works in this window\.$/);
  assert.equal(await strange.again("Cursor"), "[Cursor] works in this window.");
});

test("nothing in it moves or repeats", () => {
  assert.doesNotMatch(read("home.css"), /animation|transition|@keyframes|\bgif\b/);
  assert.doesNotMatch(read("home.js"), /setTimeout|setInterval|requestAnimationFrame|fetch\(|onChanged/);
  assert.doesNotMatch(read("home.html"), /<(?:video|canvas|img|iframe|marquee)\b|https?:/);
});
