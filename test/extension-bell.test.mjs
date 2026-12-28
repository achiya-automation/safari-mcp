// The page that waits at the server while Safari has the background unloaded (extension/popup/bell.js),
// and the background's side of it. Its script runs here as it is, with shorter pauses.
import { test } from "node:test";
import assert from "node:assert/strict";
import { fakeSafari, sleep, startBridge, startExtension, startLab, until } from "./extension-lab.mjs";

const BELL = { url: "safari-web-extension://0123ABCD-test/popup/bell.html" };
const can = (bridge) => bridge.state.connects.at(-1).can.split(",");
const works = async (bridge) => {
  const { result, error, ms } = await bridge.send("list_tabs");
  assert.equal(error, null);
  assert.equal(result.length, 1);
  return ms;
};

test("a server that rings gets a page that waits at it, and the page never knows the key", async (t) => {
  const lab = await startLab();
  t.after(() => lab.stop());
  const { safari, bridge } = lab;
  await until(() => bridge.held() === 1, "the page's request");
  assert.ok(can(bridge).includes("bell"));
  assert.equal(safari.kept.bell.url, "popup/bell.html");
  const [asked] = bridge.state.bells;
  assert.equal(asked.ok, true, "the capability is not the one the server expects");
  assert.match(asked.ctx, /^[0-9a-f]{32}$/);
  assert.equal(asked.on, "automation");
  assert.doesNotMatch(asked.url, new RegExp(bridge.token));
  assert.deepEqual(Object.keys(await safari.deliver({ type: "mcpBell" }, BELL)).sort(), ["cap", "ctx", "on", "url"]);
});

test("a command wakes a background that Safari has unloaded", async (t) => {
  const lab = await startLab();
  t.after(() => lab.stop());
  const { safari, bridge } = lab;
  await until(() => bridge.held() === 1, "the page's request");
  safari.unload();
  await until(() => !bridge.polling(), "the end of the last poll");
  await sleep(50);
  assert.ok(!safari.background.running, "something loaded it without a command");

  const ms = await works(bridge);
  assert.ok(ms < 5000, `it took ${ms} ms`);
  assert.equal(safari.seen.loaded, 2, "loaded once, for the ring");
  await until(() => bridge.held() === 1, "the page's next request");
  assert.equal(safari.seen.bells, 1, "the page that was there is still the one");
});

test("a ring changes nothing while the background works", async (t) => {
  const lab = await startLab();
  t.after(() => lab.stop());
  const { bridge } = lab;
  await until(() => bridge.held() === 1, "the page's request");
  for (let n = 0; n < 3; n++) {
    bridge.ring(n);
    await until(() => bridge.state.bells.length >= n + 2 && bridge.held() === 1, "the page's next request");
  }
  await works(bridge);
  assert.equal(bridge.state.connects.length, 1);
});

// ---------- The last seconds before Safari unloads the background ----------
// A command that is handed to an open poll at that moment is lost with it.

const RESTS = { bridge: { holdMs: 40 }, tune: { _REST_AFTER_MS: 250 } };
const asksFor = (bridge, path) => bridge.state.requests.filter((request) => request.path === path).length;
const rests = (lab) => until(() => lab.extension.peek("Boolean(_resting)"), "the end of the polls");

test("with a bell the background stops asking before Safari unloads it, and a ring starts it again", async (t) => {
  const lab = await startLab(RESTS);
  t.after(() => lab.stop());
  const { safari, bridge } = lab;
  await until(() => bridge.held() === 1, "the page's request");
  for (let round = 1; round <= 2; round++) {
    await rests(lab);
    const asked = asksFor(bridge, "/poll");
    await sleep(300);
    assert.equal(asksFor(bridge, "/poll"), asked, "it still asks");
    const ms = await works(bridge);
    assert.ok(ms < 5000, `it took ${ms} ms`);
    assert.ok(asksFor(bridge, "/poll") > asked + 1, "it asked only once more");
  }
  assert.equal(safari.seen.loaded, 1);
  assert.equal(bridge.state.connects.length, 1, "it connected again for a ring");
});

test("a command that comes just as Safari unloads the background is not lost", async (t) => {
  const lab = await startLab(RESTS);
  t.after(() => lab.stop());
  const { safari, bridge } = lab;
  await until(() => bridge.held() === 1, "the page's request");
  for (let round = 2; round <= 4; round++) {
    await rests(lab);
    safari.unload();
    const ms = await Promise.race([works(bridge), sleep(8000)]);
    assert.ok(ms, "nobody took the command");
    assert.equal(safari.seen.loaded, round);
  }
});

for (const [name, wake] of [["opens a page of its own to wake it", "tab"], ["is one from before the bell", null]]) {
  test(`it asks for as long as it is loaded when the server ${name}`, async (t) => {
    const lab = await startLab({ ...RESTS, bridge: { ...RESTS.bridge, wake } });
    t.after(() => lab.stop());
    await lab.connected();
    await sleep(600);
    const asked = asksFor(lab.bridge, "/poll");
    await until(() => asksFor(lab.bridge, "/poll") > asked + 3, "more polls");
  });
}

test("while a command runs it goes on asking, so another tab is served meanwhile", async (t) => {
  const lab = await startLab(RESTS);
  t.after(() => lab.stop());
  const { safari, bridge } = lab;
  await until(() => bridge.held() === 1, "the page's request");
  const slow = await bridge.open("A", "https://a.example/");
  const other = await bridge.open("B", "https://b.example/");
  const tab = [...safari.tabs.values()].find(({ url }) => url === "https://a.example/");
  let release;
  safari.pages.get(tab.id).busy = new Promise((resolve) => { release = resolve; });
  const waits = slow.send("evaluate", { script: "1" });
  await until(() => lab.extension.peek("_running.size") === 1, "the start of the slow command");
  await sleep(600);
  const rung = bridge.state.bells.length;
  assert.equal((await other.send("evaluate", { script: "2" })).error, null);
  assert.equal(bridge.state.bells.length, rung, "it had to be rung for");
  release();
  assert.equal((await waits).error, null);
  await rests(lab);
});

test("a ring that nobody heard is repeated", async (t) => {
  const lab = await startLab();
  t.after(() => lab.stop());
  const { safari, bridge } = lab;
  await until(() => bridge.held() === 1, "the page's request");
  safari.unload();
  safari.background.deaf = 1;
  bridge.ring(); // no command waits, so the server has no reason to ring again
  await until(() => safari.background.running, "the background, on the second message");
});

test("a page whose question where to ask got no answer asks once more", async (t) => {
  const lab = await startLab();
  t.after(() => lab.stop());
  const { safari, bridge } = lab;
  safari.background.deaf = 1; // the page's own question is the first message there is
  await until(() => bridge.held() === 1, "the page's request");
  assert.equal(safari.background.deaf, 0, "nothing was lost, so this test shows nothing");
  safari.unload();
  await until(() => !bridge.polling(), "the end of the last poll");
  assert.ok(await works(bridge) < 5000);
});

test("the page is told anew when the background finds another server", async (t) => {
  const safari = fakeSafari();
  const token = "ab".repeat(32);
  const [first, second] = [await startBridge({ token }), await startBridge({ token })];
  t.after(async () => { safari.quit(); await second.stop(); });
  startExtension({ safari, bridges: [first, second], tune: { _RECONNECT_MAX: 50 } });
  await until(() => first.held() === 1, "the page at the first server");
  const { ctx } = first.state.bells[0];
  await first.stop();
  await until(() => second.held() === 1, "the page at the second server");
  assert.equal(second.state.bells[0].ok, true);
  assert.equal(second.state.bells[0].ctx, ctx, "still the same page to a server that knew it");
  assert.equal(safari.seen.bells, 2);
});

test("the background hears once that the server has gone, and then sleeps while the page asks now and then", async (t) => {
  const lab = await startLab({ safari: { bellPauses: [20, 40, 80, 160] } });
  const { safari, bridge } = lab;
  let next = null;
  t.after(async () => { safari.quit(); await next?.stop(); });
  await until(() => bridge.held() === 1, "the page's request");
  safari.unload();
  await bridge.stop();
  await until(() => safari.background.running, "the news"); // the button and the pages still say what the agents did last
  safari.unload();
  await sleep(700);
  assert.ok(!safari.background.running, "the page woke the background for nothing");
  assert.ok(safari.kept.bell, "the page gave up");

  next = await startBridge({ token: bridge.token, port: Number(new URL(bridge.base).port) });
  await works(next);
  assert.equal(safari.seen.loaded, 3);
});

test("a server that answers at once is not asked without end", async (t) => {
  const lab = await startLab({ safari: { bellPauses: [30, 60, 120, 240] } });
  t.after(() => lab.stop());
  const { bridge } = lab;
  await until(() => bridge.held() === 1, "the page's request");
  bridge.state.bells.length = 0;
  bridge.state.bellSays = 503;
  bridge.ring();
  await sleep(700);
  assert.ok(bridge.state.bells.length >= 2, "it stopped asking");
  assert.ok(bridge.state.bells.length <= 6, `${bridge.state.bells.length} requests in 700 ms`);
});

for (const [name, wake] of [["says that it does not ring", "tab"], ["is one from before the bell", null]]) {
  test(`the page goes when the server ${name}`, async (t) => {
    const lab = await startLab();
    t.after(() => lab.stop());
    const { safari, bridge } = lab;
    await until(() => bridge.held() === 1, "the page's request");
    safari.unload();
    await until(() => !bridge.polling(), "the end of the last poll");
    bridge.state.wake = wake;
    bridge.drop();
    await until(() => !safari.kept.bell, "the end of the page");
    await until(() => bridge.polling(), "the background's own connection");
    assert.ok(!can(bridge).includes("bell"), "the server was promised a bell again");
    const asked = bridge.state.bells.length;
    await sleep(300);
    assert.equal(bridge.state.bells.length, asked, "something still asks");
    await works(bridge);
  });

  test(`no page is opened when the server ${name}`, async (t) => {
    const lab = await startLab({ bridge: { wake } });
    t.after(() => lab.stop());
    await lab.connected();
    await works(lab.bridge);
    assert.equal(lab.safari.seen.bells, 0);
    assert.ok(can(lab.bridge).includes("bell"), "the server should know that it could ring");
  });
}

test("a Safari without browser.offscreen works, and promises no bell", async (t) => {
  const lab = await startLab({ safari: { offscreen: "missing" } });
  t.after(() => lab.stop());
  await lab.connected();
  assert.ok(!can(lab.bridge).includes("bell"));
  await works(lab.bridge);
});

test("a page that cannot be opened costs nothing, and is not promised again", async (t) => {
  const lab = await startLab({ safari: { offscreen: "fails" } });
  t.after(() => lab.stop());
  const { bridge, extension } = lab;
  await until(() => extension.log.some((line) => line.includes("no bell in this Safari")), "the failed attempt");
  await works(bridge);
  assert.equal(bridge.state.connects.length, 1);
  assert.ok(!extension.peek("_capabilities()").split(",").includes("bell"));
});

test("only the page itself is heard", async (t) => {
  const lab = await startLab();
  t.after(() => lab.stop());
  const { safari, bridge } = lab;
  await until(() => bridge.held() === 1, "the page's request");
  const others = [
    { url: "https://person.example/", tab: { id: 1 } },
    { ...BELL, tab: { id: 1 } }, // the same file, opened in a tab
    { url: "safari-web-extension://0123ABCD-test/popup/popup.html" },
    {},
  ];
  for (const sender of others) {
    for (const type of ["mcpBell", "mcpRing", "mcpBellRetire"]) {
      assert.equal(await safari.deliver({ type }, sender) || undefined, undefined, `${type} from ${JSON.stringify(sender)}`);
    }
  }
  assert.ok(safari.kept.bell);
  assert.equal(bridge.held(), 1);
});
