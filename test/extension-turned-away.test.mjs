// A background that finds its place taken. Another one leads, often its own predecessor, whose place the
// server keeps for some seconds, and Safari can unload this one before they are over. No alarm fires in
// these tests: on a locked screen it once stayed away for almost four hours. So the server has to be able
// to call the background, whatever it was before, and then it has to take the lead.
import { test } from "node:test";
import assert from "node:assert/strict";
import { sleep, startLab, until } from "./extension-lab.mjs";

const works = async (bridge) => {
  const answer = await Promise.race([bridge.send("list_tabs"), sleep(8000)]);
  assert.ok(answer, "nobody took the command");
  assert.equal(answer.error, null);
};

/** Turned away, it is unloaded before it has asked again, and only then the server finds that nobody leads. */
async function unloadedWhileItWaits({ safari, bridge }, refusals = 1) {
  await until(() => bridge.state.turnedAway >= refusals, "the refusal");
  if (bridge.state.wake === "bell") await until(() => bridge.held(), "a page", 4000).catch(() => {}); // or no page comes
  await sleep(50);
  safari.unload();
  await sleep(200);
  bridge.state.taken = false;
  await sleep(200);
  assert.equal(safari.background.running, null, "something loaded it without a reason");
}

const callsBack = ({ safari, bridge }) =>
  safari.deliver({ action: "mcpContentKeepalivePingV1" }, { url: `${bridge.base}/wake?n=1`, tab: { id: 100 } });

const BEFORE = {
  "a server has called before": { stored: { mcpRole: "automation", mcpWake: "bell" } },
  "has just been updated": {},
  "is new to every server": { known: false },
};
for (const [server, profile] of [["a server for this profile", "Home"], ["a server for any profile", null]]) {
  for (const [before, options] of Object.entries(BEFORE)) {
    test(`${server} calls a background that ${before}, turned away once and unloaded`, async (t) => {
      const lab = await startLab({ bridge: { profile, taken: true }, ...options });
      t.after(() => lab.stop());
      const { bridge, safari } = lab;
      await unloadedWhileItWaits(lab);
      await works(bridge);
      assert.equal(safari.seen.loaded, 2, "loaded once, for the ring");
    });
  }
}

test("Safari starts while the place is taken, and nothing was known before", async (t) => {
  const lab = await startLab({ bridge: { taken: true }, known: false });
  t.after(() => lab.stop());
  const { bridge, safari } = lab;
  await until(() => bridge.state.turnedAway, "the refusal");
  safari.quit();
  const before = bridge.state.turnedAway;
  safari.launch();
  await unloadedWhileItWaits(lab, before + 1);
  await works(bridge);
});

test("a Mac too busy to answer in time after the profile was proven loses nobody", async (t) => {
  const lab = await startLab({ bridge: { profile: "Home" }, known: false });
  t.after(() => lab.stop());
  const { bridge, safari } = lab;
  bridge.state.silent = "/extension-verified";
  await until(() => lab.extension.peek("!_connecting && Boolean(_reconnectTimer)"), "the end of the first attempt");
  assert.equal(bridge.state.connects.length, 1);
  await sleep(50);
  safari.unload();
  bridge.state.silent = null;
  await sleep(200);
  await works(bridge);
  assert.equal(safari.seen.loaded, 2);
});

test("in a Safari that keeps no page for it, a page that the server opens is enough", async (t) => {
  const lab = await startLab({ bridge: { profile: "Home", taken: true, wake: "tab" }, safari: { offscreen: "missing" }, known: false });
  t.after(() => lab.stop());
  await unloadedWhileItWaits(lab);
  await callsBack(lab);
  await works(lab.bridge);
});

for (const [name, call] of [["a ring", () => {}], ["a page of the server", callsBack]]) {
  test(`a background that another one has replaced, and that is still loaded, leads again after ${name}`, async (t) => {
    const lab = await startLab(name === "a ring" ? {} : { bridge: { wake: "tab" } });
    t.after(() => lab.stop());
    const { bridge, safari } = lab;
    await lab.connected();
    await sleep(100);
    bridge.state.taken = true;
    await until(() => lab.extension.peek("_bridgeWorkerSuperseded"), "the news that another one leads");
    bridge.state.taken = false;
    const work = works(bridge);
    await call(lab);
    await work;
    assert.equal(safari.seen.loaded, 1);
  });
}

test("a ring does not take the place from the one that has it", async (t) => {
  const lab = await startLab();
  t.after(() => lab.stop());
  const { bridge } = lab;
  await until(() => bridge.held() === 1, "the page's request");
  bridge.state.taken = true;
  await until(() => lab.extension.peek("_bridgeWorkerSuperseded"), "the news that another one leads");
  const polls = () => lab.extension.requests.filter(({ path }) => path === "/poll").length;
  const before = polls();
  for (let n = 1; n <= 3; n++) {
    bridge.ring(n);
    await until(() => bridge.state.turnedAway === n, "a look");
    await until(() => bridge.held() === 1, "the page's next request");
    await sleep(50);
  }
  assert.equal(polls(), before);
});

test("one that never gets the place comes to rest all the same", async (t) => {
  const lab = await startLab({ bridge: { taken: true }, known: false });
  t.after(() => lab.stop());
  const { bridge, safari } = lab;
  const waits = (on) => until(() => bridge.state.bells.at(-1)?.on === on && bridge.held() === 1, `a page that waits as "${on}"`);
  await waits("automation");
  assert.equal(safari.kept.alarms.get("keepalive")?.periodInMinutes, 1, "it no longer looks by itself");
  await until(() => safari.kept.local.mcpTurnedAwayV1, "the count of its refusals");
  safari.kept.local.mcpTurnedAwayV1 = { times: 4, at: Date.now() - 61000 };
  safari.unload();
  bridge.ring(); // whoever leads was called for a command, and every page that may lead is rung with it
  await waits("idle");
  assert.equal(safari.kept.local.mcpRole, "idle");
  await until(() => !safari.kept.alarms.size, "the end of its alarm");
});
