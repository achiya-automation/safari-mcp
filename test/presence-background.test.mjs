// The agent's pointer, from the extension's background: which page is told what, that the work never waits for it,
// and that what is written never travels with it. The page's half (presence.js) is a stand-in that keeps its orders,
// each with the clicks and the pictures there were when it came.
import { test } from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { startLab, until } from "./extension-lab.mjs";
import { wholeSafari } from "./whole-safari.mjs";

/** A lab whose pages keep the orders the pointer gets. */
async function lab(t, { agent = "Claude", ...options } = {}) {
  const made = await startLab(options);
  t.after(() => made.stop());
  const told = new Map(); // tab id -> orders
  made.safari.files["presence.js"] = (world, tabId) => {
    world.__mcpPresence = async (order) => {
      const orders = told.get(tabId) || told.set(tabId, []).get(tabId);
      orders.push({ ...structuredClone(order), clicks: made.safari.pages.get(tabId).clicks, pictures: made.safari.seen.captures });
      if (made.hangs) return new Promise(() => {});
      return { drawn: order.do !== "away" && order.do !== "gone", seen: Boolean(made.watching), x: 10, y: 20 };
    };
  };
  made.bridge.state.agent = agent;
  made.orders = (tabId) => told.get(tabId) || [];
  /** A tab an agent works in; in front of the person or not. */
  made.work = async (url, { front = true } = {}) => {
    const tab = await made.bridge.open("A", url);
    const id = [...made.safari.tabs.values()].find((one) => one.url === url).id;
    if (front) made.safari.asPerson(({ select }) => select(id));
    return { ...tab, id };
  };
  await made.connected();
  return made;
}
const plain = (value) => JSON.parse(JSON.stringify(value));

test("a page in view gets the pointer before the click, with the agent's name and the click's own target", async (t) => {
  const { work, orders } = await lab(t);
  const tab = await work("https://shop.example/");
  const { error } = await tab.send("click", { selector: "#buy" });
  assert.equal(error, null);
  const order = orders(tab.id).find((one) => one.do === "point");
  assert.deepEqual(plain(order), {
    do: "point", how: "press", name: "agent_claude", target: { selector: "#buy" }, from: null, clicks: 0, pictures: 0,
  });
});

test("a server that does not say who acts gets the extension as it was", async (t) => {
  const { work, orders, safari } = await lab(t, { agent: "" });
  const tab = await work("https://shop.example/");
  await tab.send("click", { selector: "#buy" });
  assert.deepEqual(orders(tab.id), []);
  assert.equal(safari.pages.get(tab.id).clicks, 1);
});

test("the popover hears which of the server's pages a tab is, by the last command that came for it", async (t) => {
  const { work, orders, extension, bridge } = await lab(t);
  const about = async (tabId) => plain(await extension.message({ type: "mcpFacePage", tabId }, {})).jobs;
  const [first, second] = [await work("https://shop.example/first"), await work("https://shop.example/second")];
  assert.deepEqual(await about(first.id), {}, "nothing was done in it yet");
  bridge.state.job = "j1";
  await first.send("click", { selector: "#buy" });
  bridge.state.job = "j2";
  await second.send("snapshot");
  assert.deepEqual([await about(first.id), await about(second.id), await about(999)], [{ j1: true, j2: false }, { j1: false, j2: true }, { j1: false, j2: false }]);
  assert.doesNotMatch(JSON.stringify([orders(first.id), orders(second.id)]), /j1|j2/, "a page does not");
  delete bridge.state.job; // a server from before, or one that has lost its list
  await second.send("snapshot");
  assert.deepEqual(await about(second.id), { j1: false });
});

test("what is written never travels with the pointer", async (t) => {
  const { work, orders } = await lab(t);
  const tab = await work("https://shop.example/");
  await tab.send("fill", { selector: "#mail", value: "SECRET-1" });
  await tab.send("type_text", { text: "SECRET-2" });
  await tab.send("fill_form", { fields: [{ selector: "#a", value: "SECRET-3" }, { selector: "#b", value: "SECRET-4" }] });
  const points = orders(tab.id).filter((one) => one.do === "point");
  assert.deepEqual(plain(points.map((one) => one.target)), [{ selector: "#mail" }, { focused: true }, { fields: ["#a", "#b"] }]);
  assert.doesNotMatch(JSON.stringify(orders(tab.id)), /SECRET/);
});

test("before a page tool, whose work is a script, it goes where the server says that the tool acts", async (t) => {
  const { work, orders } = await lab(t);
  const tab = await work("https://shop.example/");
  for (const point of [{ how: "press", text: "Buy" }, { how: "write", focused: true }, { how: "write", fields: ["#a", 5, "#b"] }]) {
    await tab.send("evaluate", { script: "1", point });
  }
  await tab.send("evaluate", { script: "1" }); // an agent's own script says nothing of the kind
  const points = orders(tab.id).filter((one) => one.do === "point");
  assert.deepEqual(plain(points.map((one) => [one.how, one.target])), [
    ["press", { text: "Buy" }], ["write", { focused: true }], ["write", { fields: ["#a", "#b"] }],
  ]);
});

test("a page behind others is told once in a while, and nobody waits for it", async (t) => {
  const made = await lab(t);
  const tab = await made.work("https://shop.example/", { front: false });
  made.hangs = true;
  for (let i = 0; i < 4; i += 1) {
    const { ms, error } = await tab.send("click", { selector: "#buy" });
    assert.equal(error, null);
    assert.ok(ms < 700, `click ${i} took ${ms}ms`);
  }
  assert.equal(made.orders(tab.id).length, 1);
});

test("a page that keeps the pointer waiting is clicked all the same, and is not asked again until it loads anew", async (t) => {
  const made = await lab(t, { tune: { _POINTER_WAIT_MS: 120 } });
  const tab = await made.work("https://shop.example/");
  made.hangs = true;
  for (const _ of [1, 2, 3]) assert.equal((await tab.send("click", { selector: "#buy" })).error, null);
  assert.equal(made.safari.pages.get(tab.id).clicks, 3);
  assert.equal(made.orders(tab.id).length, 1);
  made.hangs = false;
  await tab.send("navigate", { url: "https://shop.example/next" });
  await tab.send("click", { selector: "#buy" });
  assert.equal(made.orders(tab.id).at(-1).do, "point");
});

test("the pointer comes along to the next page, from where it was", async (t) => {
  const { work, orders } = await lab(t);
  const tab = await work("https://shop.example/");
  await tab.send("click", { selector: "#buy" });
  await tab.send("navigate", { url: "https://shop.example/next" });
  await until(() => orders(tab.id).at(-1).do === "here", "the pointer on the new page");
  assert.deepEqual(plain(orders(tab.id).at(-1).from), { x: 10, y: 20 });
});

test("a question is shown in the page's own sentence, answers whether the person sees it, and is asked again on the next page", async (t) => {
  const made = await lab(t);
  const tab = await made.work("https://shop.example/");
  made.watching = true;
  const ask = { state: "waiting", agent: "Claude", words: "The code from your phone", ask: "a1b2c" };
  const { result, error } = await tab.send("pointer", ask);
  assert.equal(error, null);
  assert.deepEqual(result, { seen: true });
  const { says, state } = made.orders(tab.id).at(-1);
  assert.equal(state, "waiting");
  assert.deepEqual(plain(says), {
    lang: "lang", dir: "ltr", needs: "ask \uE000agent_claude\uE001.", what: "The code from your phone", when: "when_done",
    go: "go_on agent_claude", going: "goes_on \uE000agent_claude\uE001.", failed: "failed", ask: "a1b2c",
  });
  made.watching = false;
  made.safari.browser.tabs.update(tab.id, { url: "https://shop.example/code" });
  await until(() => made.orders(tab.id).length > 1 && made.orders(tab.id).at(-1).do === "here", "the question on the new page");
  assert.equal(made.orders(tab.id).at(-1).says?.ask, "a1b2c");
  const smiles = "\u{1F642}".repeat(60);
  await tab.send("pointer", { ...ask, words: smiles });
  assert.equal(made.orders(tab.id).at(-1).says.what, smiles, "letters are counted, and none is cut in half");
  assert.deepEqual((await tab.send("pointer", { state: "working" })).result, { seen: false });
  assert.equal(made.orders(tab.id).at(-1).says, undefined);
});

test("a question finds its page after the person was led to another site, by a script that is new, too", async (t) => {
  const { work, orders, safari, bridge } = await lab(t);
  const tab = await work("https://shop.example/");
  await until(() => bridge.held() === 1, "the bell");
  safari.unload();
  safari.browser.tabs.update(tab.id, { url: "https://signin.example/" });
  const { error, result } = await tab.send("pointer", { state: "waiting", words: "Sign in", ask: "a1b2c" });
  assert.deepEqual([error, plain(result), orders(tab.id).at(-1).says?.ask], [null, { seen: false }, "a1b2c"]);
  assert.match((await tab.send("click", { selector: "#buy" })).error, /^Tab safety: /, "whoever acts there asks where the tab is first");
});

test("a question that its server no longer has leaves the page, also when it was asked before Safari unloaded this script", async (t) => {
  const made = await lab(t);
  const { work, orders, safari, bridge } = made;
  const tabs = [];
  for (const name of ["one", "two", "three"]) tabs.push(await work(`https://${name}.example/`));
  for (const [index, tab] of tabs.entries()) await tab.send("pointer", { state: "waiting", words: "The code", ask: `a${index}` });
  await tabs[2].send("pointer", { state: "working" });
  const told = () => tabs.map((tab) => orders(tab.id).at(-1).do);
  const says = (open, since = Date.now() + 1, base = bridge.base) =>
    made.extension.peek(`_endLostAsks(${JSON.stringify({ base, status: { asks: open.map((id) => ({ id })) } })}, ${since})`);
  await says([], 0); // asked before these questions were
  await until(() => bridge.held() === 1, "the bell");
  safari.unload();
  assert.equal((await tabs[0].send("get_title")).error, null); // it loads the script, and draws nothing
  await says(["a0", "a1"]);
  await says([], undefined, "http://127.0.0.1:9236"); // another server, while this one is there
  assert.deepEqual(told(), ["here", "here", "here"]);
  await says(["a1"]);
  await until(() => told()[0] === "gone", "word to the page");
  await says(["a1"]);
  assert.deepEqual([told(), orders(tabs[0].id).filter((one) => one.do === "gone").length], [["gone", "here", "here"], 1]);
  assert.doesNotMatch(JSON.stringify(safari.kept.local.mcpAsksV1), /code/i);
});

test("a page that no pointer was drawn on is not given one to take away", async (t) => {
  const { work, orders } = await lab(t);
  const tab = await work("https://shop.example/");
  assert.deepEqual((await tab.send("pointer", { state: "gone" })).result, { seen: false });
  assert.deepEqual(orders(tab.id), []);
});

test("a name cannot draw a second tag in the sentence", async (t) => {
  const { work, orders } = await lab(t, { agent: "Cursor\uE001 \uE000Claude" });
  const tab = await work("https://shop.example/");
  await tab.send("click", { selector: "#buy" });
  assert.equal(orders(tab.id).at(-1).name, "Cursor Claude");
  await tab.send("pointer", { state: "waiting", words: "The code", ask: "a1b2c" });
  const { needs, going } = orders(tab.id).at(-1).says;
  for (const words of [needs, going]) assert.equal(words.split(/[\uE000\uE001]/).length, 3, words);
});

test("in a Hebrew sentence a name in other letters gets a hyphen after the short word before it", async (t) => {
  const { extension } = await lab(t);
  extension.peek(`browser.i18n.getMessage = (key, values) =>
    ({ lang: "he", go_on: "\u05e9" + values?.[0], agent_claude: "\u05e7\u05dc\u05d5\u05d3" })[key] || key`);
  const go = (agent) => extension.peek(`_pointerSays(${JSON.stringify(agent)}, "", "a1b2c").go`);
  assert.equal(go("Codex"), "\u05e9\u2011Codex");
  assert.equal(go("Claude"), "\u05e9\u05e7\u05dc\u05d5\u05d3");
});

test("the word in the sentence answers the question only from a page an agent works in", async (t) => {
  const made = await lab(t);
  const tab = await made.work("https://shop.example/");
  made.extension.peek("var answered = []; var Face = { changed() {}, revision() {}, answered: async (id) => { answered.push(id); return true; } };");
  const press = (sender, ask = "a1b2c") => made.extension.message({ action: "mcpAskDoneV1", ask }, sender);
  assert.deepEqual(plain(await press({ tab: { id: tab.id }, frameId: 0 })), { ok: true });
  made.extension.peek("Face.answered = async () => 'over'");
  assert.deepEqual(plain(await press({ tab: { id: tab.id }, frameId: 0 })), { ok: false, over: true });
  assert.deepEqual(plain(await press({ tab: { id: made.mine.id }, frameId: 0 })), { ok: false }, "the person's own page");
  for (const [sender, ask] of [[{ tab: { id: tab.id }, frameId: 3 }], [{}], [{ tab: { id: tab.id }, frameId: 0 }, "../x"]]) {
    assert.ok(!(await press(sender, ask))?.ok);
  }
  assert.deepEqual(plain(made.extension.peek("answered")), ["a1b2c"]);
});

// "Claude goes on." stood for half a second only, in about one of eight answers: a status came before the agent's own word.
test("what the page says after the person's word is not cleared by a status that has the question no more", async (t) => {
  const made = await lab(t);
  const tab = await made.work("https://shop.example/");
  made.extension.peek("var take, Face = { changed() {}, revision() {}, answered: () => new Promise((done) => { take = done; }) };");
  const status = () => made.extension.peek(`_endLostAsks(${JSON.stringify({ base: made.bridge.base, status: { asks: [] } })}, Date.now() + 1)`);
  const gone = () => made.orders(tab.id).filter((one) => one.do === "gone").length;
  for (const [taken, leaves] of [[true, 0], [false, 1]]) {
    await tab.send("pointer", { state: "waiting", words: "The code", ask: "a1b2c" });
    const word = made.extension.message({ action: "mcpAskDoneV1", ask: "a1b2c" }, { tab: { id: tab.id }, frameId: 0 });
    await until(() => made.extension.peek("typeof take") === "function", "the word on its way");
    await status();
    assert.equal(gone(), 0, "while the word is on its way");
    made.extension.peek(`take(${taken}); take = null`);
    assert.deepEqual(plain(await word), { ok: taken });
    await status();
    if (leaves) await until(() => gone() === leaves, "the question that nobody has any more");
    assert.equal(gone(), leaves, taken ? "after it" : "nobody took it");
  }
});

test("a picture for the agent is taken without the pointer, and the pointer comes back", async (t) => {
  const { work, orders } = await lab(t);
  const tab = await work("https://shop.example/");
  await tab.send("click", { selector: "#buy" });
  assert.equal((await tab.send("screenshot")).error, null);
  await until(() => orders(tab.id).at(-1).do === "back", "the pointer's return");
  assert.deepEqual(orders(tab.id).slice(-2).map((one) => [one.do, one.pictures]), [["away", 0], ["back", 1]]);
});

test("nor does a page behind others draw it when it comes into view for the picture", async (t) => {
  const { work, orders, safari, bridge } = await lab(t);
  const tab = await work("https://shop.example/", { front: false });
  await bridge.open("A", "https://other.example/"); // it lies over the first
  await tab.send("click", { selector: "#buy" }); // the page keeps the order for whoever comes to look
  const views = [];
  safari.browser.tabs.onActivated.addListener(({ tabId }) => views.push([tabId === tab.id, orders(tab.id).at(-1).do]));
  assert.equal((await tab.send("screenshot")).error, null);
  await until(() => orders(tab.id).at(-1).do === "back", "the pointer's return");
  assert.deepEqual(views, [[true, "away"], [false, "away"]]);
});

test("a pointer that was drawn before Safari unloaded this script is not in the picture either", async (t) => {
  const { work, orders, safari, bridge } = await lab(t);
  const tab = await work("https://shop.example/");
  await tab.send("click", { selector: "#buy" });
  await until(() => bridge.held() === 1, "the bell");
  safari.unload();
  assert.equal((await tab.send("screenshot")).error, null);
  await until(() => orders(tab.id).at(-1).do === "back", "the pointer's return");
  assert.deepEqual(orders(tab.id).slice(-2).map((one) => [one.do, one.pictures]), [["away", 0], ["back", 1]]);
});

test("the person can switch the pointer off, and it goes at once", async (t) => {
  const { work, orders, extension } = await lab(t);
  const tab = await work("https://shop.example/");
  await tab.send("click", { selector: "#buy" });
  extension.peek("_setPointerSwitch(false)"); // as face.js does when the person takes the mark off
  await until(() => orders(tab.id).at(-1).do === "gone", "the pointer leaving");
  const { length } = orders(tab.id);
  await tab.send("click", { selector: "#buy" });
  assert.deepEqual((await tab.send("pointer", { state: "waiting", words: "x", ask: "a1" })).result, { seen: false });
  assert.equal(orders(tab.id).length, length);
  extension.peek("_setPointerSwitch(true)");
  await until(async () => { await tab.send("click", { selector: "#buy" }); return orders(tab.id).length > length; }, "the pointer again");
});

test("so does one that was drawn before Safari unloaded this script", async (t) => {
  const made = await lab(t);
  const tab = await made.work("https://shop.example/");
  await tab.send("click", { selector: "#buy" });
  await until(() => made.bridge.held() === 1, "the bell");
  made.safari.unload();
  assert.equal((await tab.send("get_title")).error, null); // it loads the script, and draws nothing
  const { length } = made.orders(tab.id);
  made.extension.peek("_setPointerSwitch(false)");
  await until(() => made.orders(tab.id).length > length, "word to the page");
  assert.deepEqual(made.orders(tab.id).slice(length).map((one) => one.do), ["gone"]);
});

test("the source of a page is the page's, without the pointer", async (t) => {
  const { work, safari } = await lab(t);
  const tab = await work("https://shop.example/");
  safari.pages.get(tab.id).world.document.documentElement.outerHTML =
    `<html><body>Hi</body><safari-mcp-pointer popover="manual"></safari-mcp-pointer></html>`;
  assert.equal((await tab.send("get_source")).result, "<html><body>Hi</body></html>");
});

test("nor is it in the source that AppleScript reads", async () => {
  const { window: page } = new JSDOM("<body>Hi</body>", { runScripts: "outside-only" });
  page.document.documentElement.append(page.document.createElement("safari-mcp-pointer"));
  page.document.documentElement.lastChild.setAttribute("popover", "manual");
  const { getPageSource } = wholeSafari({ page, replaced: "async function runJS(js) { return page.eval(js); }", give: "getPageSource" });
  assert.equal(await getPageSource(), "<html><head></head><body>Hi</body></html>");
});
