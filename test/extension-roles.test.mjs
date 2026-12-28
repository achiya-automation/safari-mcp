// What a profile does while no agent works in it: nothing at all (extension/background.js, WHO WAKES
// THIS SCRIPT). And that it is found again, with a server of this version and with an older one.
import { test } from "node:test";
import assert from "node:assert/strict";
import { fakeSafari, sleep, startBridge, startExtension, startLab, until } from "./extension-lab.mjs";

const POPUP = { url: "safari-web-extension://0123ABCD-test/popup/popup.html" };
const BELL = { url: "safari-web-extension://0123ABCD-test/popup/bell.html" };
const RESTING = { mcpRole: "idle", mcpWake: "bell", mcpVerifiedProfile: "Home" };
const WORKING = { mcpRole: "automation", mcpWake: "bell", mcpVerifiedProfile: "Home" };

const minutes = (safari) => safari.kept.alarms.get("keepalive")?.periodInMinutes || 0;
const works = async (bridge) => assert.equal((await bridge.send("list_tabs")).error, null);

/** Nothing runs in it any more, and nothing that happens in Safari would load it. */
async function atRest({ safari, extension }) {
  await until(() => !safari.kept.alarms.size, "the end of its alarm");
  await until(() => !extension.timers(), "the end of its timers");
  for (const name of ["onUpdated", "onRemoved", "onActivated", "onCreated", "storageChanged"]) {
    assert.equal(extension.hears(name).length, 0, `it listens to ${name}`);
  }
}

/** The person opens a page, goes on to another one and closes it. */
async function browse(safari) {
  const { id } = safari.openTab({ url: "https://person.example/one", active: true });
  await safari.browser.tabs.update(id, { url: "https://person.example/two?load=20" });
  await sleep(40);
  await safari.browser.tabs.remove(id);
  await sleep(100);
}

test("a profile that no server works in comes to rest, and stays there while the person uses it", async (t) => {
  const safari = fakeSafari();
  safari.openTab({ url: "https://person.example/", active: true, windowId: safari.openWindow({ focused: true }) });
  const bridge = await startBridge({ profile: "Work" });
  bridge.state.actual = "Home";
  t.after(async () => { safari.quit(); await bridge.stop(); });
  startExtension({ safari, bridges: [bridge], known: false, tune: { _RECONNECT_MAX: 50 } });
  assert.ok(await until(() => safari.kept.alarms.size, "an alarm while nothing is known yet"));
  await until(() => safari.kept.local.mcpRole === "idle", "the rest");
  assert.equal(bridge.state.connects.length, 3, "once says little: a server that starts again is away for seconds");
  await until(() => bridge.held() === 1, "the page that waits for news");
  assert.equal(bridge.state.bells.at(-1).on, "idle");
  await atRest({ safari, extension: safari.background.running });

  const asked = bridge.state.requests.length;
  const wrote = safari.seen.writes.length;
  await browse(safari);
  safari.unload();
  await browse(safari);
  assert.equal(safari.background.running, null, "the person's pages loaded it");
  assert.equal(safari.seen.writes.length, wrote);

  await safari.deliver({ type: "mcpRing", n: 7 }, BELL); // news for the toolbar button (face.js)
  await sleep(100);
  await atRest({ safari, extension: safari.background.running });
  assert.equal(bridge.state.requests.length, asked, "it asked a server without a reason");
});

const REASONS = {
  "the person opens the popup": ({ safari }) => safari.deliver({ action: "getStatus" }, POPUP),
  "the person switches it on": ({ safari }) => safari.deliver({ action: "setEnabled", enabled: true }, POPUP),
  "the person allows it on every website": ({ safari }) => safari.decide("granted"),
  "the server opens a page of its own": ({ safari, bridge }) =>
    safari.deliver({ action: "mcpContentKeepalivePingV1" }, { url: `${bridge.base}/wake?n=1`, tab: { id: 100 } }),
  "Safari starts": ({ safari }) => { safari.quit(); safari.launch(); },
};
for (const [reason, happens] of Object.entries(REASONS)) {
  test(`a resting profile looks for its server when ${reason}`, async (t) => {
    const lab = await startLab({ bridge: { profile: "Home" }, known: false, stored: RESTING });
    t.after(() => lab.stop());
    await sleep(100);
    await atRest(lab);
    assert.equal(lab.bridge.state.connects.length, 0, "it looked without a reason");
    lab.safari.unload();
    await happens(lab);
    await lab.connected();
    await until(() => lab.safari.kept.local.mcpRole === "automation", "the new role");
    await until(() => lab.bridge.state.bells.at(-1)?.on === "automation" && lab.bridge.held() === 1, "a page that is rung for commands");
    await works(lab.bridge);
  });
}

test("other pages are no reason, whatever they send", async (t) => {
  const lab = await startLab({ bridge: { profile: "Home" }, known: false, stored: RESTING });
  t.after(() => lab.stop());
  await sleep(50);
  for (const url of ["https://person.example/", "http://127.0.0.1:80/wake", lab.bridge.base.replace("127.0.0.1", "127.0.0.1.example.com")]) {
    await lab.safari.deliver({ action: "mcpContentKeepalivePingV1" }, { url, tab: { id: 100 } });
  }
  await sleep(100);
  assert.equal(lab.bridge.state.connects.length, 0);
});

test("a server that comes back is found by the profile it works in, and its neighbours do not change that", async (t) => {
  const safari = fakeSafari();
  safari.openTab({ url: "https://person.example/", active: true, windowId: safari.openWindow({ focused: true }) });
  const token = "ab".repeat(32);
  const home = await startBridge({ token, profile: "Home" });
  const other = await startBridge({ token, profile: "Work" });
  Object.assign(safari.kept.local, WORKING, { mcpTurnedAwayV1: { times: 50, at: 0 } });
  let again = null;
  t.after(async () => { safari.quit(); await other.stop(); await again?.stop(); });
  await home.stop();
  startExtension({ safari, bridges: [home, other], tune: { _RECONNECT_MAX: 50 } });
  await until(() => other.state.connects.length >= 3, "three looks");
  await sleep(100);
  assert.equal(safari.kept.local.mcpRole, "automation");
  assert.equal(safari.background.running.peek("Engine.connection().role"), "automation");
  assert.equal(other.state.bells.length, 0, "the page waits at a server that does not work here");
  safari.unload();
  again = await startBridge({ token, profile: "Home", port: Number(new URL(home.base).port) });
  await works(again);
});

test("a profile rests when its own server has gone over to another one", async (t) => {
  const lab = await startLab({ bridge: { profile: "Work" }, stored: { ...WORKING, mcpTurnedAwayV1: { times: 1, at: 0 } }, tune: { _RECONNECT_MAX: 50 } });
  t.after(() => lab.stop());
  await until(() => lab.safari.kept.local.mcpRole === "idle", "the rest");
  assert.equal(lab.bridge.state.connects.length, 2);
  await atRest(lab);
});

test("refusals of long ago do not count", async (t) => {
  const lab = await startLab({ stored: { ...WORKING, mcpTurnedAwayV1: { times: 2, at: 0 } } });
  t.after(() => lab.stop());
  await lab.connected();
  await until(() => !("mcpTurnedAwayV1" in lab.safari.kept.local), "a new count");
});

test("a profile whose place is taken for minutes rests, and is not hurried", async (t) => {
  const started = (times, at, wake = "bell") => startLab({ bridge: { wake }, stored: { ...WORKING, mcpTurnedAwayV1: { times, at } } });
  const refused = async (lab) => {
    lab.bridge.state.refuse = 423;
    lab.bridge.drop();
    lab.safari.quit();
    lab.safari.launch();
    await until(() => lab.bridge.state.connects.length > 1, "a look");
    await sleep(150);
  };
  const recently = await started(4, Date.now());
  t.after(() => recently.stop());
  await recently.connected();
  recently.safari.kept.local.mcpTurnedAwayV1 = { times: 4, at: Date.now() };
  await refused(recently);
  assert.equal(recently.safari.kept.local.mcpRole, "automation", "that was this script's own predecessor");

  const forLong = await started(4, 0);
  t.after(() => forLong.stop());
  await forLong.connected();
  forLong.safari.kept.local.mcpTurnedAwayV1 = { times: 4, at: Date.now() - 61000 };
  await refused(forLong);
  await until(() => forLong.safari.kept.local.mcpRole === "idle", "the rest");
  await atRest(forLong);
  const { bridge } = forLong;
  await until(() => bridge.state.bells.at(-1).on === "idle" && bridge.held() === 1, "the page that waits for news");
  const looks = bridge.state.connects.length;
  await forLong.safari.deliver({ action: "getStatus" }, POPUP);
  assert.equal(bridge.state.connects.length, looks + 1);
  await sleep(100);
  assert.equal(bridge.held(), 1, "the person has looked, and now the toolbar button hears no more news");

  const older = await started(50, 0, null);
  t.after(() => older.stop());
  await older.connected();
  older.safari.kept.local.mcpTurnedAwayV1 = { times: 50, at: 0 };
  await refused(older);
  assert.equal(older.safari.kept.local.mcpRole, "automation", "a server from before the bell could not call it back");
});

test("a server from before the roles: everything stays in its own profile, and the others rest", async (t) => {
  const own = await startLab({ bridge: { wake: null, profile: "Home" }, stored: { mcpVerifiedProfile: "Home" } });
  t.after(() => own.stop());
  await own.connected();
  const { local } = own.safari.kept;
  await until(() => local.mcpContentWakeTokenV1, "the capability of the pages");
  assert.deepEqual([local.mcpRole, local.mcpWake, minutes(own.safari)], ["automation", "legacy", 1]);
  await until(() => local._heartbeat, "the event that keeps it loaded");
  assert.equal(own.extension.hears("storageChanged").length, 1);
  assert.equal(own.safari.seen.bells, 0);

  const others = await startLab({ bridge: { wake: null, profile: "Work" }, known: false, stored: { mcpVerifiedProfile: "Home", mcpTurnedAwayV1: { times: 4, at: 0 } } });
  t.after(() => others.stop());
  await until(() => others.safari.kept.local.mcpRole === "idle", "the rest");
  assert.equal(others.safari.kept.local.mcpContentWakeTokenV1, undefined);
  await atRest(others);
});

test("an older server cannot call a profile that nobody could tell apart, so that one goes on looking", async (t) => {
  const lab = await startLab({ window: false, bridge: { wake: null, profile: "Work" }, known: false, stored: { mcpTurnedAwayV1: { times: 50, at: 0 } } });
  t.after(() => lab.stop());
  await until(() => lab.bridge.state.connects.length, "a look");
  await sleep(100);
  assert.equal(lab.safari.kept.local.mcpRole, undefined);
  assert.equal(minutes(lab.safari), 1);
});

test("without any server it looks less and less often", async (t) => {
  const lab = await startLab({ known: false });
  t.after(() => lab.stop());
  await lab.bridge.stop();
  lab.safari.quit();
  delete lab.safari.kept.local.mcpRole;
  delete lab.safari.kept.local.mcpBridgeUrl;
  lab.safari.launch();
  for (const expected of [1, 2, 4, 5, 5]) {
    await until(() => minutes(lab.safari) === expected, `a look every ${expected} minutes`);
    lab.extension.alarm("keepalive");
  }
  await sleep(60);
  assert.equal(minutes(lab.safari), 5);
  await lab.safari.deliver({ action: "getStatus" }, POPUP);
  await until(() => minutes(lab.safari) === 1, "a look every minute, because somebody waits for it now");
});

for (const [name, options, stored] of [
  ["opens a page of its own", { bridge: { wake: "tab" } }, "tab"],
  ["rings, in a Safari that opens no page for it", { safari: { offscreen: "fails" } }, "bell"],
]) {
  test(`with a server that ${name} there is one alarm every 5 minutes`, async (t) => {
    const lab = await startLab(options);
    t.after(() => lab.stop());
    await lab.connected();
    await until(() => minutes(lab.safari) === 5, "the alarm");
    assert.deepEqual([...lab.safari.kept.alarms.keys()], ["keepalive"]);
    assert.equal(lab.safari.kept.local.mcpWake, stored);
    assert.equal(lab.safari.kept.local._heartbeat, undefined);
    assert.equal(lab.safari.kept.local.mcpContentWakeTokenV1, undefined);
    lab.safari.unload();
    await until(() => !lab.bridge.polling(), "the end of the last poll");
    lab.safari.events.onAlarm.emit({ name: "keepalive" });
    await works(lab.bridge);
  });
}

test("with a server that rings one alarm every 5 minutes is left between two commands, and no write", async (t) => {
  const lab = await startLab();
  t.after(() => lab.stop());
  await until(() => lab.bridge.held() === 1, "the page");
  await works(lab.bridge);
  await sleep(50);
  assert.deepEqual([...lab.safari.kept.alarms.keys()], ["keepalive"]);
  assert.equal(minutes(lab.safari), 5);
  const wrote = lab.safari.seen.writes.length;
  await sleep(300);
  assert.equal(lab.safari.seen.writes.length, wrote);
});

test("macOS ends the whole extension, the page that rings with it: the alarm brings both back", async (t) => {
  const lab = await startLab();
  t.after(() => lab.stop());
  await until(() => lab.bridge.held() === 1, "the page");
  await until(() => minutes(lab.safari) === 5, "the alarm");
  lab.safari.die();
  await until(() => !lab.bridge.held() && !lab.bridge.polling(), "the end of both");
  lab.safari.events.onAlarm.emit({ name: "keepalive" });
  await until(() => lab.bridge.held() === 1, "the page again");
  await works(lab.bridge);
});

test("Safari starts while the server is away: the page waits for it, and the first command finds this profile", async (t) => {
  const lab = await startLab({ safari: { bellPauses: [20, 40, 80, 160] } });
  const { safari, bridge } = lab;
  let again = null;
  t.after(async () => { safari.quit(); await again?.stop(); });
  await until(() => bridge.held() === 1, "the page");
  await bridge.stop();
  safari.quit();
  safari.launch();
  await until(() => safari.kept.bell, "the page");
  await sleep(50);
  safari.unload();
  again = await startBridge({ token: bridge.token, port: Number(new URL(bridge.base).port) });
  await works(again);
});

test("while a command runs an event keeps the script loaded, and nothing after it", async (t) => {
  const lab = await startLab({ tune: { _HOLD_EVERY_MS: 40 } });
  t.after(() => lab.stop());
  const { bridge, safari } = lab;
  const beats = () => safari.seen.writes.filter((key) => key === "_heartbeat").length;
  const tab = await bridge.open("S", "https://site.example/");
  let ready;
  const busy = new Promise((resolve) => { ready = resolve; });
  for (const page of safari.pages.values()) if (page.url === "https://site.example/") page.busy = busy;
  const before = beats();
  const answer = tab.send("evaluate", { script: "1 + 1" });
  await until(() => beats() - before >= 4, "events while the page is busy");
  ready();
  assert.equal((await answer).error, null);
  assert.equal(lab.extension.hears("storageChanged").length, 1, "without a listener a write is no event");
  await sleep(100);
  const after = beats();
  await sleep(200);
  assert.equal(beats(), after);
});

test("the popup hears how it is now, not how it was when the script was unloaded", async (t) => {
  const lab = await startLab();
  t.after(() => lab.stop());
  await until(() => lab.bridge.held() === 1, "the page");
  lab.safari.unload();
  const { connected, enabled, role } = await lab.safari.deliver({ action: "getStatus" }, POPUP);
  assert.deepEqual({ connected, enabled, role }, { connected: true, enabled: true, role: "automation" });
});

test("switched off, it leaves nothing behind", async (t) => {
  const lab = await startLab({ bridge: { wake: "tab" } });
  t.after(() => lab.stop());
  await until(() => minutes(lab.safari) === 5, "the alarm");
  await lab.safari.deliver({ action: "setEnabled", enabled: false }, POPUP);
  lab.safari.kept.local.mcpEnabled = false; // the popup writes this
  await until(() => !lab.safari.kept.alarms.size && !lab.extension.timers(), "the end of all of it");
  lab.safari.kept.alarms.set("keepalive", { name: "keepalive", periodInMinutes: 1 });
  lab.safari.unload();
  await lab.safari.deliver({ action: "getStatus" }, POPUP);
  await until(() => !lab.safari.kept.alarms.size, "the end of an alarm from before");
  assert.equal(lab.extension.timers(), 0);
});

test("after an update it knows its role before any server has said it", async (t) => {
  const lab = await startLab({ stored: { mcpVerifiedProfile: "Home" }, bridge: { wake: null } });
  t.after(() => lab.stop());
  lab.safari.quit();
  await lab.bridge.stop();
  delete lab.safari.kept.local.mcpRole;
  delete lab.safari.kept.local.mcpWake;
  lab.safari.kept.alarms.set("reconnect", { name: "reconnect", delayInMinutes: 1 });
  lab.safari.launch();
  await until(() => lab.safari.kept.local.mcpRole, "the role");
  assert.equal(lab.safari.kept.local.mcpWake, "legacy");
  await until(() => minutes(lab.safari) === 1 && lab.safari.kept.alarms.size === 1, "today's alarm, and only that");
});

test("the person's pages load the script once more after its last command, and then no more", async (t) => {
  const lab = await startLab();
  t.after(() => lab.stop());
  const { safari, bridge } = lab;
  await until(() => bridge.held() === 1, "the page");
  safari.unload();
  await browse(safari);
  assert.equal(safari.background.running, null, "no command has run yet");
  await works(bridge);
  safari.unload();
  await browse(safari);
  if (safari.background.running) safari.unload();
  await browse(safari);
  assert.equal(safari.background.running, null);
});

test("what happened to the agent's tabs while the script was unloaded is known to the next command", async (t) => {
  const lab = await startLab();
  t.after(() => lab.stop());
  const { safari, bridge } = lab;
  await until(() => bridge.held() === 1, "the page");
  const [moved, closed] = [await bridge.open("S", "https://site.example/a"), await bridge.open("T", "https://site.example/b")];
  const idOf = (url) => [...safari.tabs.values()].find((tab) => tab.url === url).id;
  for (let n = 0; n < 2; n++) { // the first event still loads it
    safari.unload();
    await browse(safari);
  }
  if (safari.background.running) safari.unload();
  await safari.browser.tabs.update(idOf("https://site.example/a"), { url: "https://site.example/later" });
  await safari.browser.tabs.remove(idOf("https://site.example/b"));
  assert.equal(safari.background.running, null);
  const read = await moved.send("evaluate", { script: "location.href" });
  assert.equal(read.error, null);
  assert.match(JSON.stringify(read.result), /later/);
  assert.match((await closed.send("evaluate", { script: "1 + 1" })).error, /safari_new_tab/);
});
