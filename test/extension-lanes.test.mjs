// Several tabs at once: commands of different lanes run side by side, commands of one lane in the
// order they came, lane "*" alone, and two lanes never disturb each other. The bridge of the lab
// hands everything out at once and in order, so every guarantee here is the extension's own.
import { test } from "node:test";
import assert from "node:assert/strict";
import { sleep, startLab, until } from "./extension-lab.mjs";

const page = (reply) => new URL(JSON.parse(reply.result).url).pathname;

async function lab(t, options) {
  const made = await startLab(options);
  t.after(() => made.stop());
  await made.connected();
  return made;
}

test("the extension offers lanes, and a slow page in one does not hold up another", async (t) => {
  const { bridge } = await lab(t);
  assert.ok(bridge.state.connects[0].can.split(",").includes("lanes"));
  const a = await bridge.open("A", "https://a.example/");
  const b = await bridge.open("B", "https://b.example/");
  // Which one is answered first, and not how fast: the computer that runs this may be busy.
  let slowIsDone = false;
  const slow = a.send("navigate", { url: "https://a.example/slow?load=3000" }).finally(() => { slowIsDone = true; });
  await sleep(20);
  const quick = await b.send("read_page");
  assert.equal(quick.error, null);
  assert.equal(slowIsDone, false, `the other tab waited ${quick.ms}ms, until the slow page was there`);
  assert.equal((await slow).error, null);
});

test("one lane keeps the order its commands came in", async (t) => {
  const { bridge } = await lab(t);
  const a = await bridge.open("A", "https://a.example/");
  const replies = [];
  for (let i = 0; i < 4; i += 1) {
    replies.push(a.send("navigate", { url: `https://a.example/p${i}?load=${160 - i * 40}` }), a.send("read_page"));
  }
  const pages = (await Promise.all(replies)).filter((_, i) => i % 2).map(page);
  assert.deepEqual(pages, ["/p0", "/p1", "/p2", "/p3"]);
});

test("a command whose text arrives late still counts as the earlier one", async (t) => {
  const { bridge } = await lab(t);
  bridge.state.slowBodies.push(250);
  await Promise.all([bridge.open("A", "https://first.example/"), bridge.open("A", "https://second.example/")]);
  const { result } = await bridge.send("read_page", { sessionId: "A" }, "A");
  assert.equal(new URL(JSON.parse(result).url).host, "second.example");
});

test("a command in lane * runs alone", async (t) => {
  const { bridge, safari } = await lab(t);
  const a = await bridge.open("A", "https://a.example/");
  const b = await bridge.open("B", "https://b.example/");
  const c = await bridge.open("C", "https://c.example/");
  safari.seen.maxLoads = 0;
  const all = [
    a.send("navigate", { url: "https://a.example/n?load=200" }),
    b.send("navigate", { url: "https://b.example/n?load=200" }, "*"),
    c.send("navigate", { url: "https://c.example/n?load=200" }),
  ];
  for (const reply of await Promise.all(all)) assert.equal(reply.error, null);
  assert.equal(safari.seen.maxLoads, 1, "a page loaded beside the command that had to be alone");
});

test("a command without a lane counts as one that runs alone", async (t) => {
  const { bridge, safari } = await lab(t);
  const a = await bridge.open("A", "https://a.example/");
  const b = await bridge.open("B", "https://b.example/");
  safari.seen.maxLoads = 0;
  await Promise.all([
    a.send("navigate", { url: "https://a.example/n?load=150" }),
    bridge.send("navigate", { sessionId: "B", receipt: b.receipt, url: "https://b.example/n?load=150" }),
  ]);
  assert.equal(safari.seen.maxLoads, 1);
});

test("two lanes that name the same tab take turns on it", async (t) => {
  const { bridge, safari } = await lab(t);
  const a = await bridge.open("A", "https://a.example/");
  safari.seen.maxLoads = 0;
  // One names the tab by its receipt, the other through its session, whose current tab it is.
  const [first, second] = await Promise.all([
    a.send("navigate", { url: "https://a.example/one?load=200" }, "lane 1"),
    bridge.send("navigate", { sessionId: "A", url: "https://a.example/two?load=100" }, "lane 2"),
  ]);
  assert.equal(first.result.url, "https://a.example/one?load=200");
  assert.equal(second.result.url, "https://a.example/two?load=100");
  assert.equal(safari.seen.maxLoads, 1);
});

test("the heartbeat names the commands that still run", async (t) => {
  const { bridge } = await lab(t);
  const a = await bridge.open("A", "https://a.example/");
  const b = await bridge.open("B", "https://b.example/");
  const one = a.send("navigate", { url: "https://a.example/n?ready=5600&load=5600" });
  const two = b.send("navigate", { url: "https://b.example/n?ready=5600&load=5600" });
  const beat = await until(() => bridge.state.beats.find((each) => each.running?.length === 2), "a heartbeat");
  assert.deepEqual([...beat.running].sort(), [one.id, two.id].sort());
  await Promise.all([one, two]);
});

test("a dialog holds its own tab only, and closing that tab still gets through", async (t) => {
  const { bridge, safari } = await lab(t, { tune: { _TURN_WAIT_MS: 1500 } });
  const a = await bridge.open("A", "https://a.example/");
  const b = await bridge.open("B", "https://b.example/");
  const tabOfA = [...safari.tabs.values()].find((tab) => tab.url === "https://a.example/").id;
  safari.pages.get(tabOfA).dialogOnClick = true;
  const click = a.send("click", { selector: "#delete" });
  await until(() => Boolean(safari.pages.get(tabOfA).blocked), "the dialog");

  const other = await b.send("read_page");
  assert.equal(other.error, null);
  assert.ok(other.ms < 1500, `the other tab waited ${other.ms}ms`);

  const behind = await a.send("read_page");
  assert.match(behind.error, /^Not run: this command comes after "click", which has not finished/);

  const close = await a.send("close_tab");
  assert.equal(close.result, "Tab closed");
  assert.equal(safari.tabs.has(tabOfA), false);
  await click;
});

test("the close of a page whose agent is gone waits a moment for what runs there, and no longer", async (t) => {
  const { bridge, safari } = await lab(t);
  const a = await bridge.open("A", "https://a.example/");
  let isDone = false;
  const slow = a.send("navigate", { url: "https://a.example/slow?load=6000" }).finally(() => { isDone = true; });
  await sleep(20);
  const close = await a.send("close_tab", { agentGone: true });
  assert.equal(close.result, "Tab closed");
  assert.equal(isDone, false, `the close waited ${close.ms}ms, until the slow page was there`);
  assert.equal([...safari.tabs.values()].some((tab) => tab.url.startsWith("https://a.example/")), false);
  await slow;
});

test("a click that opens a dialog is answered as sent, and nothing clicks a second time", async (t) => {
  const { bridge, safari } = await lab(t, { tune: { _PAGE_ANSWER_MS: 300 } });
  const a = await bridge.open("A", "https://a.example/");
  const tab = [...safari.tabs.values()].find((each) => each.url === "https://a.example/");
  safari.pages.get(tab.id).dialogOnClick = true;
  const reply = await a.send("click", { selector: "#delete" });
  assert.match(reply.error, /^it was sent, and there is no answer \(the page is not answering\)/);
  assert.equal(safari.pages.get(tab.id).clicks, 1);
});

test("each picture shows its own tab, and the person's page is in front again", async (t) => {
  const { bridge, safari, mine } = await lab(t);
  const tabs = [];
  for (const name of ["A", "B", "C"]) tabs.push(await bridge.open(name, `https://${name}.example/`));
  const ids = [...safari.tabs.keys()].filter((id) => id !== mine.id);
  const pictures = await Promise.all(tabs.map((tab) => tab.send("screenshot")));
  assert.deepEqual(pictures.map((reply) => Buffer.from(reply.result, "base64").toString()), ids.map((id) => `picture of tab ${id}`));
  await until(() => safari.tabs.get(mine.id).active, "the person's page in front");
});

test("two tabs closed at once do not take their window with them", async (t) => {
  const { bridge, safari, mine } = await lab(t);
  const a = await bridge.open("A", "https://a.example/");
  const b = await bridge.open("B", "https://b.example/");
  safari.asPerson(({ removeTab }) => removeTab(mine.id));
  const replies = await Promise.all([a.send("close_tab"), b.send("close_tab")]);
  assert.equal(replies.filter((reply) => reply.result === "Tab closed").length, 1);
  assert.equal(safari.seen.lastTabClosed, 0, "Safari lost its last window");
});

test("three first tabs at once open one window", async (t) => {
  const { bridge, safari } = await lab(t, { window: false });
  await Promise.all(["A", "B", "C"].map((name) => bridge.open(name, `https://${name}.example/`)));
  assert.equal(safari.seen.windowsCreated, 1);
});

test("a slow command does not take its session back from a tab opened after it", async (t) => {
  const { bridge } = await lab(t);
  const first = await bridge.open("A", "https://first.example/");
  const slow = first.send("navigate", { url: "https://first.example/n?load=400" });
  await sleep(20);
  await bridge.open("A", "https://second.example/", "another lane");
  await slow;
  const { result } = await bridge.send("read_page", { sessionId: "A" }, "A");
  assert.equal(new URL(JSON.parse(result).url).host, "second.example");
});

// _resolveReceiptTab reads storage again when it meets a receipt it does not know. Storage proves
// ownership only through a receipt, and the tab the other lane is opening has none yet.
test("a tab that is being opened keeps its owner when another lane makes the worker read storage again", async (t) => {
  const { bridge, extension, safari } = await lab(t);
  const opening = bridge.open("A", "https://a.example/?accept=300");
  await until(() => extension.peek('_sessionOwnedTabs.get("A")?.size'), "the new tab's owner");
  const unknown = await bridge.send("read_page", { sessionId: "B", receipt: "0123456789abcdef0123456789abcdef" }, "B");
  assert.match(unknown.error, /no record of that receipt/);
  const a = await opening;
  const tab = [...safari.tabs.values()].find((each) => each.url.startsWith("https://a.example/"));
  safari.moveQuietly(tab.id, "https://a.example/other");
  assert.equal(page(await a.send("read_page")), "/other");
});

test("closing and reloading get through when every lane is taken", async (t) => {
  const { bridge } = await lab(t, { tune: { _TURN_WAIT_MS: 200 } });
  const tabs = [];
  for (const name of ["A", "B", "C"]) tabs.push(await bridge.open(name, `https://${name}.example/`));
  const extra = await bridge.open("D", "https://d.example/");
  let free = 0;
  const slow = tabs.map((tab) => tab.send("navigate", { url: `https://${tab.sessionId}.example/n?load=2500` }).finally(() => { free += 1; }));
  await sleep(20);
  const close = await extra.send("close_tab");
  assert.equal(close.result, "Tab closed");
  assert.equal(free, 0, `the close waited ${close.ms}ms, until a lane was free`);
  await Promise.all(slow);
});

test("a server from before lanes gets one command after the other, and plain heartbeats", async (t) => {
  const { bridge, safari } = await lab(t, { bridge: { lanes: null } });
  const a = await bridge.open("A", "https://a.example/", undefined);
  const b = await bridge.open("B", "https://b.example/", undefined);
  safari.seen.maxLoads = 0;
  await Promise.all([
    a.send("navigate", { url: "https://a.example/n?ready=5300&load=5300" }, undefined),
    b.send("navigate", { url: "https://b.example/n?load=100" }, undefined),
  ]);
  assert.equal(safari.seen.maxLoads, 1);
  assert.equal(bridge.state.maxPolls, 1);
  assert.ok(bridge.state.beats.length >= 1, "no heartbeat during a five second command");
  assert.ok(bridge.state.beats.every((beat) => beat.running === null));
});
