#!/usr/bin/env node
/**
 * The toolbar button: its five shapes, and what makes it change. The whole background runs here, every script of the
 * manifest in its order, so this also proves that the names face.js takes from background.js are there.
 */
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { NOW } from "../scripts/preview-popup.mjs";
import { ICON_FOLDER, icons } from "../scripts/toolbar-icons.mjs";
import { backgroundPage, fakeBrowser, fakeServer, manifest, OTHER_TOKEN, run, runCode, sampleStatus, settle, TOKEN } from "./face-harness.mjs";

const LOCAL = { mcpPairedBridgeTokenV1: TOKEN };
const at = (name, changes = {}) => ({ ...sampleStatus(name), ...changes });
const linkedin = { state: "waiting", asks: [{ id: "a3", what: "Sign in to LinkedIn", host: "linkedin.com", since: NOW }] };
const bare = (text) => String(text ?? "").replace(/[\u2060\u2066-\u2069]/g, "");
/** What the button shows, as a person sees it. */
const shown = ({ button }) => [button.icon?.replace(/^.*\/(\w+)\.svg$/, "$1"), bare(button.title), button.badge];
/** A profile the server does not work through. */
const idle = (options = {}) => backgroundPage({ ...options, server: options.server || fakeServer({ ...options, connect: 403 }) });

// ---------- the shapes ----------

test("the toolbar pictures are the ones the script draws, and there are five", () => {
  assert.deepEqual(readdirSync(ICON_FOLDER).sort(), Object.keys(icons).map((state) => `${state}.svg`).sort());
  for (const [state, svg] of Object.entries(icons)) {
    assert.equal(readFileSync(`${ICON_FOLDER}${state}.svg`, "utf8"), svg, `${state}: run node scripts/toolbar-icons.mjs`);
  }
  assert.equal(new Set(Object.values(icons)).size, 5, "every state has a shape of its own");
  assert.equal(manifest.action.default_icon, "images/toolbar/resting.svg");
});

test("a state is a shape and never a color: Safari paints the picture itself", () => {
  for (const [state, svg] of Object.entries(icons)) {
    const colors = new Set([...svg.matchAll(/(?:fill|stroke)="([^"]+)"/g)].map(([, color]) => color));
    assert.deepEqual([...colors].filter((color) => color !== "none"), ["#000"], state);
    assert.doesNotMatch(svg, /opacity|gradient|style|<text|<image/i, `${state}: one solid color and transparency, or it is not repainted`);
    assert.match(svg, /viewBox="0 0 38 34"/, `${state}: the same size, or the button jumps`);
  }
});

// ---------- the states ----------

for (const [name, expected] of Object.entries({
  "resting, connected for the first time": ["resting", "Safari MCP", ""],
  "working in two pages": ["working", "Safari MCP: Claude is working in Safari", ""],
  "waiting for the person": ["needs", "Safari MCP: Claude needs you: Sign in to LinkedIn", "1"],
  "waiting with three things": ["needs", "Safari MCP: Claude needs you: Sign in to LinkedIn", "3"],
  "stopped by the person": ["paused", "Safari MCP: You stopped it. Safari is yours", ""],
  "cannot reach Safari": ["trouble", "Safari MCP: Claude can\u2019t reach Safari", ""],
  "many pages left behind": ["resting", "Safari MCP", ""],
})) {
  test(`${name}: the ${expected[0]} shape${expected[2] ? ` with a ${expected[2]}` : ""}`, async () => {
    assert.deepEqual(shown(await backgroundPage({ server: fakeServer({ status: sampleStatus(name) }) })), expected);
  });
}

test("Safari paints every badge red, so the button never shows one that is not about the person", async () => {
  const page = await backgroundPage({ server: fakeServer({ status: at("working in two pages") }) });
  const badges = new Set([page.button.badge]);
  for (const name of ["stopped by the person", "cannot reach Safari", "many pages left behind", "resting, connected for the first time"]) {
    page.server.change({ asks: [], jobs: [], ...sampleStatus(name), rev: undefined });
    await page.time.pass(6000);
    badges.add(page.button.badge);
  }
  assert.deepEqual([...badges], [""]);
  assert.ok(!page.button.calls.includes("color"), "nor sets a color that Safari ignores");
});

// ---------- when it asks ----------

test("a new revision on a bridge reply is one question, and the button follows", async () => {
  const page = await backgroundPage({ server: fakeServer({ status: at("resting, connected for the first time") }) });
  assert.deepEqual(page.server.control(), ["GET challenge", "GET status"]);
  page.server.change(linkedin);
  await page.time.pass(1000);
  assert.deepEqual(shown(page), ["needs", "Safari MCP: Claude needs you: Sign in to LinkedIn", "1"]);
  assert.deepEqual(page.server.control(), ["GET challenge", "GET status", "GET status"]);
});

test("nothing is asked while nothing changes", async () => {
  const page = await backgroundPage();
  const asked = page.server.control().length;
  await page.time.pass(30 * 60_000);
  assert.equal(page.server.control().length, asked, "half an hour of rest");
  assert.deepEqual(Object.keys(page.browser.set).filter((name) => name.startsWith("mcp-face")), [], "and no alarm that would wake it");
});

test("while an agent works every step is a change, and one question in five seconds is enough", async () => {
  const page = await backgroundPage({ server: fakeServer({ status: at("working in two pages") }) });
  const asked = page.server.control().length;
  for (let step = 0; step < 40; step += 1) {
    page.server.change({});
    await page.time.pass(500);
  }
  assert.ok(page.server.control().length - asked <= 5, `${page.server.control().length - asked} questions in 20 seconds`);
  assert.deepEqual([page.button.calls.filter((call) => call === "icon").length], [1], "the button is not painted again");
});

test("working ends by itself, a minute after the last action, even when the background slept", async () => {
  const page = await backgroundPage({ server: fakeServer({ status: at("working in one page") }) });
  const alarm = page.browser.set["mcp-face-later"];
  assert.ok(alarm.when > NOW + 55_000 && alarm.when < NOW + 62_000, "one alarm for that moment");
  page.server.status = { ...at("resting, connected for the first time"), rev: 9 };
  page.browser.ring("mcp-face-later");
  await settle();
  assert.equal(shown(page)[0], "resting");
  assert.equal(page.browser.set["mcp-face-later"], undefined, "and none after it");
});

test("a stop with an end sets one alarm for the end", async () => {
  const page = await backgroundPage({ server: fakeServer({ status: at("stopped for a while") }) });
  assert.equal(page.browser.set["mcp-face-later"].when, at("stopped for a while").paused.until + 1000);
});

test("a ring makes it look; the same message from a page does not", async () => {
  const page = await backgroundPage();
  page.server.status = { ...page.server.status, ...linkedin, rev: 5 };
  const asked = page.server.control().length;
  await page.message({ type: "mcpRing", n: 1 }, { tab: { id: 3 } });
  await page.time.pass(5000);
  assert.equal(page.server.control().length, asked);
  await page.message({ type: "mcpRing", n: 1 });
  await page.time.pass(1000);
  assert.equal(shown(page)[0], "needs");
});

test("many rings close together are one question", async () => {
  const page = await backgroundPage();
  await page.time.pass(5000);
  const asked = page.server.control().length;
  for (let ring = 0; ring < 30; ring += 1) await page.message({ type: "mcpRing", n: ring });
  await page.time.pass(900);
  assert.equal(page.server.control().length - asked, 1);
});

// ---------- another profile, an older server, none ----------

test("a profile no agent works in rests while they work elsewhere, and shows what a person should see anywhere", async () => {
  const page = await idle({ status: at("working in two pages") });
  assert.equal(shown(page)[0] ?? "resting", "resting");
  for (const [name, shape] of [["waiting for the person", "needs"], ["stopped by the person", "paused"], ["cannot reach Safari", "trouble"], ["many pages left behind", "resting"], ["working in two pages", "resting"]]) {
    page.server.status = { ...sampleStatus(name), rev: page.server.status.rev + 1 };
    await page.message({ type: "mcpRing", n: 1 });
    await page.time.pass(6000);
    assert.equal(shown(page)[0], shape, name);
  }
});

test("with a server from before the control routes the button says only what the background knows", async () => {
  const page = await backgroundPage({ server: fakeServer({ mode: "old", status: at("working in two pages") }) });
  assert.deepEqual(shown(page), ["resting", "Safari MCP", ""]);
  assert.deepEqual(page.browser.menu, [], "a menu whose items could not do anything is not shown");
  const asked = page.server.control().length;
  await page.time.pass(10 * 60_000);
  assert.equal(page.server.control().length, asked, "and it is not asked again and again");
  await page.message({ action: "setEnabled", enabled: false });
  assert.deepEqual(shown(page), ["paused", "Safari MCP: You stopped it. Safari is yours", ""]);
  await page.message({ action: "setEnabled", enabled: true });
  await page.time.pass(2000);
  assert.equal(shown(page)[0], "resting");
});

test("the code is asked for on the button only when somebody is there to give one", async () => {
  const nobody = await backgroundPage({ browser: fakeBrowser(), server: fakeServer({ mode: "off" }) });
  await nobody.time.pass(60_000);
  assert.equal(shown(nobody)[0] ?? "resting", "resting", "an extension that was just installed is not a fault");

  const waiting = await backgroundPage({ browser: fakeBrowser() });
  assert.deepEqual(shown(waiting), ["trouble", "Safari MCP: Claude is almost connected", ""]);
  const asked = waiting.server.control().length;
  await waiting.time.pass(30 * 60_000);
  assert.ok(waiting.server.control().length - asked <= 1, "it waits for the person and does not keep asking the server");

  const stale = await backgroundPage({ server: fakeServer({ token: OTHER_TOKEN }) });
  assert.equal(shown(stale)[1], "Safari MCP: Claude isn\u2019t connected any more");
});

test("a server that goes away for a moment changes nothing; one that stays away leaves a calm button", async () => {
  const page = await backgroundPage({ server: fakeServer({ status: at("working in one page") }) });
  page.server.mode = "off";
  page.server.release();
  await page.time.pass(2000);
  assert.equal(shown(page)[0], "working");
  await page.time.pass(10_000);
  assert.deepEqual(shown(page), ["resting", "Safari MCP", ""]);
});

test("a missing permission shows on the button only while it holds an agent up", async () => {
  const server = fakeServer({ status: at("resting, connected for the first time") });
  const browser = fakeBrowser({ local: { ...LOCAL }, sites: false });
  const page = await backgroundPage({ server, browser });
  assert.equal(shown(page)[0] ?? "resting", "resting", "some people allow sites one by one on purpose");
  server.change(at("working in one page", { rev: undefined }));
  await page.time.pass(1000);
  assert.deepEqual(shown(page).slice(0, 2), ["trouble", "Safari MCP: Safari asks on every site"]);
  browser.sites = true;
  browser.permissions.onAdded.fire({});
  await page.time.pass(6000);
  assert.equal(shown(page)[0], "working");
});

// ---------- asleep and awake ----------

test("waking up with nothing new paints nothing, and asks nothing where nobody works", async () => {
  const browser = fakeBrowser({ local: { ...LOCAL } });
  const server = fakeServer({ status: at("many pages left behind"), connect: 403 });
  await idle({ browser, server });
  await browser.runtime.onStartup.fire();
  const first = await idle({ browser, server });
  await first.time.pass(5000);
  await first.message({ type: "mcpRing", n: 1 });
  await first.time.pass(2000);
  browser.button.calls.length = 0;
  const asked = server.control().length;
  // The same Safari starts the background again: another worker, the same memory.
  const again = await idle({ browser, server });
  await again.time.pass(5000);
  assert.deepEqual(browser.button.calls, []);
  assert.equal(server.control().length, asked);
});

test("a new Safari has forgotten the button and the menu, so both are made again", async () => {
  const browser = fakeBrowser({ local: { ...LOCAL } });
  const server = fakeServer({ status: at("stopped by the person") });
  const page = await backgroundPage({ browser, server });
  assert.equal(shown(page)[0], "paused");
  browser.button.calls.length = browser.menu.length = 0;
  browser.runtime.onStartup.fire();
  await page.time.pass(2000);
  assert.deepEqual(browser.button.calls, ["icon", "title", "badge"]);
  assert.deepEqual(browser.menu.map((item) => item.id), ["resume", "show-agent-tabs", "close-idle-agent-tabs", "line", "pointer"]);
});

test("an answer that Safari loses is asked for again, and the button does not stay behind", async () => {
  const lose = (name, key) => {
    const browser = fakeBrowser({ local: { ...LOCAL, mcpFaceAgent: "Claude" }, session: { mcpFaceShown: { icon: "resting" } } });
    const [area, place] = name === "contains" ? [browser.permissions, "contains"] : [browser.storage[name], "get"];
    const real = area[place];
    let lost = 0;
    area[place] = (what) => (!lost && (!key || what === key) && ++lost ? new Promise(() => {}) : real.call(area, what));
    return { browser, lost: () => lost };
  };
  for (const [name, key] of [["session", "mcpFaceShown"], ["local", "mcpFaceAgent"], ["contains"], ["local", "mcpBridgeUrl"], ["local", "mcpPointer"]]) {
    const { browser, lost } = lose(name, key);
    const page = await backgroundPage({ browser, server: fakeServer({ status: at("resting, connected for the first time") }) });
    await page.time.pass(10_000);
    assert.equal(lost(), 1, `${key || name}: the test took no answer away`);
    page.server.change(linkedin);
    await page.time.pass(6000);
    assert.equal(shown(page)[0], "needs", `${key || name}: the button still shows what was true before`);
    assert.equal(browser.menu[0]?.id, "pause", `${key || name}: the menu is not filled`);
  }
});

test("without storage for the session it works the same", async () => {
  const page = await backgroundPage({ browser: fakeBrowser({ local: { ...LOCAL }, session: null }), server: fakeServer({ status: at("waiting for the person") }) });
  assert.equal(shown(page)[0], "needs");
});

test("questions and sites are not written to disk", async () => {
  const page = await backgroundPage({ server: fakeServer({ status: at("waiting for the person") }) });
  assert.doesNotMatch(JSON.stringify(page.browser.storage.local.kept), /linkedin/i);
});

test("a Safari that refuses a picture or a menu loses only that", async () => {
  const browser = fakeBrowser({ local: { ...LOCAL } });
  browser.action.setIcon = async () => { throw new Error("no such picture"); };
  browser.menus = undefined;
  const page = await backgroundPage({ browser, server: fakeServer({ status: at("waiting for the person") }) });
  assert.deepEqual(shown(page).slice(1), ["Safari MCP: Claude needs you: Sign in to LinkedIn", "1"]);
});

test("without face.js the background draws its old badge, and with it only one of the two draws", async () => {
  const old = await backgroundPage({ scripts: ["background.js"] });
  assert.deepEqual([old.button.badge, old.button.icon], ["ON", null]);
  const page = await backgroundPage();
  assert.ok(!["ON", "OFF", "PAIR"].includes(page.button.badge));
});

test("each script adds one name to the scope that all of them share", async () => {
  const { window } = await backgroundPage({ scripts: [] });
  for (const [path, name] of [["native.js", "Native"], ["popup/state.js", "FaceState"], ["popup/control.js", "FaceControl"], ["popup/render.js", "FaceRender"], ["face.js", "Face"]]) {
    const before = new Set(Object.getOwnPropertyNames(window));
    run(window, path);
    assert.deepEqual(Object.getOwnPropertyNames(window).filter((one) => !before.has(one)), [name], path);
  }
});

// ---------- the menu and the shortcuts ----------

test("the menu stops for an hour, starts again, shows the tabs and closes the unused ones", async () => {
  const server = fakeServer({ status: at("working in one page") });
  server.order = (path) => {
    if (path.startsWith("pause/")) server.change({ state: "paused", paused: { by: "user", until: NOW + 3_600_000, since: NOW }, jobs: [] });
    if (path === "resume") server.change({ state: "resting", paused: null });
  };
  const page = await backgroundPage({ server });
  const titles = () => page.browser.menu.map((item) => item.title).slice(0, 3);
  const choose = async (title) => {
    page.browser.menus.onClicked.fire({ menuItemId: page.browser.menu.find((item) => item.title === title).id });
    await settle();
  };
  assert.deepEqual(titles(), ["Pause Agents for 1 Hour", "Show Agent Tabs", "Close Unused Agent Tabs"]);
  assert.ok(page.browser.menu.every((item) => item.contexts.join() === "action"), "on the button only, not in every page's menu");
  await choose("Pause Agents for 1 Hour");
  assert.deepEqual([shown(page)[0], titles()[0]], ["paused", "Resume Agents"]);
  await choose("Resume Agents");
  assert.deepEqual([shown(page)[0], titles()[0]], ["resting", "Pause Agents for 1 Hour"]);
  await choose("Show Agent Tabs");
  await choose("Close Unused Agent Tabs");
  assert.deepEqual(server.control().filter((one) => one.startsWith("POST")), ["POST pause/60", "POST resume", "POST show-tabs", "POST close-tabs/idle"]);
});

test("the pointer on the page has a check mark in the menu, apart from the orders, and it stays as it was left", async () => {
  const browser = fakeBrowser({ local: { ...LOCAL } });
  const page = await backgroundPage({ browser });
  const item = () => browser.menu.at(-1);
  const asked = page.server.asked.length;
  const choose = async (checked) => { browser.menus.onClicked.fire({ menuItemId: "pointer", ...(checked !== undefined && { checked, wasChecked: !checked }) }); await settle(); };
  assert.deepEqual([item().type, item().title, item().checked, browser.menu.at(-2).type], ["checkbox", "Show the Agent\u2019s Pointer on Pages", true, "separator"]);

  await choose(false);
  assert.equal(browser.storage.local.kept.mcpPointer, false);
  await choose(true);
  assert.equal(browser.storage.local.kept.mcpPointer, true);
  await choose(); // a Safari that does not say which way it went
  assert.equal(browser.storage.local.kept.mcpPointer, false);
  assert.equal(page.server.asked.length, asked, "it is this profile's own matter, and the server is not asked");

  browser.runtime.onStartup.fire();
  await page.time.pass(2000);
  assert.equal(item().checked, false, "a new Safari draws the menu again, as the person left it");
});

test("the shortcut stops and starts by what is true now, not by what the button last showed", async () => {
  const server = fakeServer({ status: at("working in one page") });
  const page = await backgroundPage({ server });
  const press = async (name) => { page.browser.commands.onCommand.fire(name); await settle(); };
  await press("toggle-pause");
  assert.equal(server.control().at(-1), "POST pause/0", "until the same keys are pressed again, as the button stops them");
  server.status = { ...at("stopped by the person"), rev: 50 }; // stopped from the menu bar meanwhile
  await press("toggle-pause");
  assert.equal(server.control().at(-1), "POST resume");
  await press("show-agent-tabs");
  assert.equal(server.control().at(-1), "POST show-tabs");
  const asked = server.asked.length;
  await press("something-else");
  assert.equal(server.asked.length, asked);
});

test("every command of the manifest is one the background knows", async () => {
  const names = Object.keys(manifest.commands).filter((name) => name !== "_execute_action");
  assert.deepEqual(names.sort(), ["close-idle-agent-tabs", "show-agent-tabs", "toggle-pause"]);
  for (const name of names) {
    const page = await backgroundPage();
    page.browser.commands.onCommand.fire(name);
    await settle();
    assert.ok(page.server.control().some((one) => one.startsWith("POST")), name);
  }
});

test("a shortcut that could not do anything opens the popover, where the reason is", async () => {
  for (const [why, options] of [
    ["an older server", { server: fakeServer({ mode: "old" }) }],
    ["no server", { server: fakeServer({ mode: "off" }) }],
    ["the switch of an earlier version is off", { browser: fakeBrowser({ local: { ...LOCAL, mcpEnabled: false } }) }],
  ]) {
    const page = await backgroundPage(options);
    page.browser.commands.onCommand.fire("toggle-pause");
    await settle();
    assert.equal(page.button.opened, 1, why);
    assert.ok(!page.server.control().some((one) => one.startsWith("POST")), why);
  }
});

// ---------- "Let Claude go on", pressed on the page itself ----------

test("the word on the page says to the server that it is done, and the button follows at once", async () => {
  const server = fakeServer({ status: at("waiting for the person") });
  server.order = (path) => { if (path === "ask/a3/done") server.change({ state: "working", asks: [], jobs: at("working in one page").jobs }); };
  const page = await backgroundPage({ server });
  assert.equal(shown(page)[0], "needs");
  assert.equal(await page.window.Face.answered("a3"), true);
  assert.deepEqual([server.control().at(-1), ...shown(page).slice(0, 1), page.button.badge], ["POST ask/a3/done", "working", ""]);
});

test("the word on the page is true when everything was stopped meanwhile, too: the agent goes on", async () => {
  const server = fakeServer({ status: at("stopped, with a question open") });
  server.order = (path) => {
    if (path === "ask/a3/done") server.change({ asks: [] });
    if (path === "resume") server.change({ state: "working", paused: null, held: 0, jobs: at("working in one page").jobs });
  };
  const page = await backgroundPage({ server });
  assert.equal(shown(page)[0], "paused");
  assert.equal(await page.window.Face.answered("a3"), true);
  assert.deepEqual(server.control().filter((one) => one.startsWith("POST")), ["POST ask/a3/done", "POST resume"]);
  assert.equal(shown(page)[0], "working");
});

test("a question that nobody asks any more is over for the page as well, and lets nobody go on", async () => {
  const server = fakeServer({ status: at("stopped by the person") });
  server.order = () => false;
  const page = await backgroundPage({ server });
  assert.equal(await page.window.Face.answered("a3"), "over");
  assert.deepEqual([server.control().filter((one) => one.startsWith("POST")), shown(page)[0]], [["POST ask/a3/done"], "paused"]);
});

test("without a server that takes it, the page is told so and nothing changes", async () => {
  for (const mode of ["off", "old"]) {
    const server = fakeServer({ status: at("waiting for the person") });
    const page = await backgroundPage({ server });
    server.mode = mode;
    const before = shown(page);
    assert.equal(await page.window.Face.answered("a3"), false, mode);
    assert.deepEqual(shown(page), before, mode);
  }
});

/** Tab 7 has a question on its page. Returns what that page was told since the last time. */
async function asking(page, ask = "a3") {
  const told = [];
  page.browser.scripting.executeScript = async ({ target, args }) => { told.push([target.tabId, args[0].do]); return []; };
  await page.message({ type: "mcpFacePage", tabId: 7 }); // reads back what the background owned before it slept
  runCode(page.window, `_tokenByTabId.set(7, "receipt"); _noteAsk(7, "${ask}")`);
  await settle();
  return () => told.splice(0);
}

test("a question leaves its page once its server has gone, or has started again and knows nothing of it", async () => {
  const server = fakeServer({ status: at("waiting for the person") });
  const page = await backgroundPage({ server });
  const told = await asking(page);
  server.change({});
  await page.time.pass(1000);
  assert.deepEqual(told(), [], "it is still asked");
  server.mode = "off";
  server.release();
  await page.time.pass(2000);
  assert.deepEqual(told(), [], "perhaps only for a moment");
  await page.time.pass(60_000);
  assert.deepEqual(told(), [[7, "gone"]], "once");

  server.mode = "new";
  await page.time.pass(60_000);
  await asking(page).then((again) => { assert.deepEqual(again(), []); });
  const toldLater = await asking(page);
  server.restart();
  server.change({ ...at("resting, connected for the first time"), rev: undefined });
  await page.time.pass(1000);
  assert.deepEqual(toldLater(), [[7, "gone"]]);
});

test("another server knows nothing of it, and a server that is only slow still asks it", async () => {
  const other = fakeServer({ connect: 403, status: at("resting, connected for the first time") });
  const mine = fakeServer({ port: 9228, mode: "off", status: at("waiting for the person") });
  let slow = false;
  const fetch = (address, init) => {
    if (new URL(address).port !== "9228") return other.fetch(address, init);
    return slow ? Promise.reject(Object.assign(new Error("The operation timed out."), { name: "TimeoutError" })) : mine.fetch(address, init);
  };
  const page = await backgroundPage({ server: { fetch } });
  await page.message({ type: "mcpRing", n: 1 }); // the button asks the only server there is, and stays with it
  await page.time.pass(5000);
  mine.mode = "new";
  page.browser.runtime.onStartup.fire();
  await page.time.pass(5000);
  assert.equal(runCode(page.window, "isConnected && HTTP_URL"), "http://127.0.0.1:9228");
  const told = await asking(page);
  const answers = async () => {
    const before = other.control().length;
    await page.message({ type: "mcpRing", n: 2 });
    await page.time.pass(5000);
    assert.ok(other.control().length > before, "the test needs an answer of the other server");
    return told();
  };
  assert.deepEqual(await answers(), []);
  slow = true;
  assert.deepEqual(await answers(), []);
  slow = false;
  mine.mode = "off";
  assert.deepEqual(await answers(), [[7, "gone"]]);
});

// ---------- what the Mac app is told ----------

test("the app hears about the permission and about a stop when they change, and otherwise nothing", async () => {
  const told = [];
  const browser = fakeBrowser({ local: { ...LOCAL }, native: async (_app, note) => { told.push(structuredClone(note)); return { ok: true, app: "1", enabled: true }; } });
  const server = fakeServer({ status: at("working in one page") });
  const page = await backgroundPage({ browser, server });
  const about = () => told.splice(0).filter((note) => note.type === "status").map((note) => note.sites);
  assert.deepEqual(about(), [true]);
  for (let step = 0; step < 20; step += 1) { server.change({}); await page.time.pass(1000); }
  assert.deepEqual(about(), [], "work is not news");
  server.change({ state: "paused", paused: { by: "user", until: null, since: NOW } });
  await page.time.pass(6000);
  assert.deepEqual(about(), [true], "the switch in Control Center has to look again");
  browser.sites = false;
  browser.permissions.onRemoved.fire({});
  await page.time.pass(6000);
  assert.deepEqual(about(), [false]);
  // The same Safari wakes the background again.
  const again = await backgroundPage({ browser, server });
  await again.time.pass(6000);
  assert.deepEqual(about(), []);
});

test("a profile the agents do not use says nothing about the one they do", async () => {
  const told = [];
  const native = async (_app, note) => { told.push(note.type); return { ok: true }; };
  const page = await backgroundPage({ browser: fakeBrowser({ local: { ...LOCAL }, native, sites: false }), server: fakeServer({ connect: 403, status: at("stopped by the person") }) });
  await page.message({ type: "mcpRing", n: 1 });
  await page.time.pass(5000);
  assert.ok(page.server.control().includes("GET status"));
  assert.ok(!told.includes("status"));
});

test("before there is a server the app still learns that the first step is done", async () => {
  const told = [];
  const native = async (_app, note) => { told.push(structuredClone(note)); return note.type === "status" ? { ok: true } : { ok: false, why: "missing" }; };
  const browser = fakeBrowser({ native, sites: false });
  const page = await backgroundPage({ browser, server: fakeServer({ mode: "off" }) });
  browser.runtime.onInstalled.fire({ reason: "install" });
  await page.time.pass(9000);
  browser.sites = true;
  browser.permissions.onAdded.fire({});
  await page.time.pass(9000);
  const sites = told.filter((note) => note.type === "status").map((note) => note.sites);
  assert.deepEqual([sites[0], sites.at(-1), sites.length <= 3], [false, true, true], "once for the new extension, once for the change");
});

// ---------- what the popover asks ----------

test("the popover learns whether the page in front is one an agent holds, and nobody else does", async () => {
  const page = await backgroundPage();
  const ask = (tabId, sender) => page.message({ type: "mcpFacePage", tabId }, sender);
  await ask(7); // the first question reads back what the background owned before it slept
  runCode(page.window, "_tokenByTabId.set(7, 'receipt'); _sessionOwnedTabs.set('session', new Set([8]));");
  const plain = (answer) => JSON.parse(JSON.stringify(answer));
  assert.deepEqual(plain(await ask(7)), { owned: true, asks: {}, jobs: {} });
  assert.deepEqual(plain(await ask(8)), { owned: true, asks: {}, jobs: {} });
  assert.deepEqual(plain(await ask(9)), { owned: false, asks: {}, jobs: {} });
  assert.deepEqual(plain(await ask("7")), { owned: false, asks: {}, jobs: {} });
  // And of the questions that stand on a page, whether they stand on this one.
  await runCode(page.window, "_noteAsk(7, 'a1b2c3d4')");
  await runCode(page.window, "_noteAsk(8, 'a5e6f7a8')");
  assert.deepEqual(plain(await ask(7)), { owned: true, asks: { a1b2c3d4: true, a5e6f7a8: false }, jobs: {} });
  assert.equal(await ask(7, { tab: { id: 7 } }), undefined, "a page gets no answer");
});
