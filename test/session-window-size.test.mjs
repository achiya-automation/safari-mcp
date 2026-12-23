#!/usr/bin/env node
/**
 * safari_resize, safari_emulate and safari_reset_emulation change the window that holds the
 * session's tab, on a Mac where Safari does not let AppleScript run page scripts as well.
 *
 * They used to change the window in front, or the first one of a profile. That was the user's
 * window as often as not, and the emulated page then sat in another one with its old size. The size
 * the window had before was kept without saying whose it was.
 *
 * Run:  node --test --test-force-exit test/session-window-size.test.mjs
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { calls, mac, OURS, PAUSED, SHOP, tab } from "./fake-mac.mjs";

const BEFORE = [0, 25, 1200, 825]; // the window with the session's tab
const THEIRS = [300, 125, 1500, 925]; // the user's other one, in front
const PHONE = [0, 0, 402, 874 + 90]; // iPhone 18 Pro, and what Safari shows above the page
const sizes = (app) => app.windows.map((w) => w.bounds);
const userAgent = (app) => app.windows.flatMap((w) => w.tabs).find((t) => t.id === OURS).page.navigator.userAgent;
const refusal = async (promise) => {
  let said;
  try { said = await promise; } catch (err) { return err.message; }
  assert.fail(`it was not refused, and said: ${said}`);
};
const phone = (s) => s.emulate({ device: "iphone-18-pro" });
const reset = (s) => s.resetEmulation();

for (const profile of ["", "Work"]) {
  test(`${profile ? "in a profile" : "without a profile"}, only the window with the session's tab changes its size, and reset gives it back`, async () => {
    const app = mac({ front: 22, profile });
    const said = JSON.parse(await app.call(phone));
    assert.deepEqual(sizes(app), [PHONE, THEIRS]);
    assert.deepEqual(said.viewport, { requested: [402, 874], actual: [402, 874] });
    assert.match(userAgent(app), /iPhone/);
    assert.deepEqual(app.shows(), app.shownBefore, "the user's tab is on show again");

    assert.match(await app.call(reset), /window bounds \{0,25,1200,825\}, viewport 1200×710, navigator overrides removed$/);
    assert.deepEqual(sizes(app), [BEFORE, THEIRS]);
    assert.doesNotMatch(userAgent(app), /iPhone/);

    assert.equal(await app.call((s) => s.resizeWindow({ width: 900, height: 700 })), "Resized to 900x700");
    assert.deepEqual(sizes(app), [[0, 0, 900, 700], THEIRS]);
    assert.equal(app.front, 22, "the user's window stays in front");
  });
}

test("safari_resize says which window it changes, and where that window goes", async () => {
  const app = mac({ front: 22 });
  await app.call((s) => s.resizeWindow({ width: 900, height: 700 }));
  assert.deepEqual(sizes(app), [[0, 0, 900, 700], THEIRS]);
  const [, words] = readFileSync(new URL("../index.js", import.meta.url), "utf8").match(/"safari_resize",\n {2}"([^"\n]*)",/);
  assert.match(words, /the Safari window that holds this tab, and moves that window to the top left corner of the screen\./);
});

test("the size from before the first device comes back, to the window it belongs to", async () => {
  const app = mac();
  await app.call(phone);
  await app.call((s) => s.emulate({ width: 500, height: 600 }));
  app.window(22).tabs.push(...app.window(11).tabs.splice(1, 1)); // the user drags the tab to their other window
  await app.call((s) => s.emulate({ width: 640, height: 480 }));
  assert.deepEqual(sizes(app), [[0, 0, 500, 690], [0, 0, 640, 570]]);
  await app.call(reset);
  assert.deepEqual(sizes(app), [BEFORE, THEIRS]);

  app.window(22).bounds = [40, 60, 1000, 800]; // the user's own new size is the next one to come back
  await app.call(phone);
  await app.call(reset);
  assert.deepEqual(sizes(app), [BEFORE, [40, 60, 1000, 800]]);
});

test("a window that was closed meanwhile does not keep the others from their size", async () => {
  const app = mac();
  await app.call(phone);
  app.window(22).tabs.push(...app.window(11).tabs.splice(1, 1));
  app.windows.shift();
  await app.call(phone);
  await app.call(reset);
  assert.deepEqual(sizes(app), [THEIRS]);
});

test("a reset without an emulation before it gives the session's window a common size, not the one in front", async () => {
  const app = mac({ front: 22 });
  assert.match(await app.call(reset), /window bounds \{0,0,1440,900\}/);
  assert.deepEqual(sizes(app), [[0, 0, 1440, 900], THEIRS]);
});

test("a page that refuses the script refuses the device, before its window changes", async () => {
  const app = mac();
  app.refuses = true;
  assert.match(await refusal(app.call(phone)), /^The window was not resized: this page's Content-Security-Policy refuses/);
  assert.deepEqual(sizes(app), [BEFORE, THEIRS]);

  // A size alone needs no script of ours in the page, and the extension measures it there as well.
  const said = JSON.parse(await app.call((s) => s.emulate({ width: 500, height: 600 })));
  assert.deepEqual([said.viewport.actual, sizes(app)], [[500, 600], [[0, 0, 500, 690], THEIRS]]);
  assert.match(await app.call(reset), /window bounds \{0,25,1200,825\}.*the navigator overrides are still there, a reload clears them/);
  assert.deepEqual(sizes(app), [BEFORE, THEIRS]);
});

test("a tab that cannot be brought on show is no error once the window has its size", async () => {
  const app = mac();
  app.after(/^resize 11$/, () => { app.extension = new Error("extension is busy"); app.refuses = true; });
  const said = JSON.parse(await app.call((s) => s.emulate({ width: 500, height: 600 })));
  assert.equal(said.viewport.actual, null);
  assert.match(said.notes.join(" "), /could not be shown and measured/);
  assert.deepEqual(sizes(app), [[0, 0, 500, 690], THEIRS]);
});

test("without proof which window it is, none changes; the marker is a proof where AppleScript may read it", async () => {
  const each = { resize: (s) => s.resizeWindow({ width: 900, height: 700 }), emulate: phone, reset };
  const twin = (id, other, mine) => ({ id, current: 1, bounds: BEFORE, tabs: [tab(other, "https://mail.example/", "Mail"), tab(mine, SHOP, "Cart")] });
  for (const [name, call] of Object.entries(each)) {
    const twins = mac({ windows: [twin(11, 1, 5), twin(22, 2, OURS)] });
    assert.match(await refusal(twins.call(call)), /^The window (was not resized|did not get its size back): two Safari windows show this page/, name);
    assert.deepEqual(sizes(twins), [BEFORE, BEFORE], name);

    const old = mac({ extension: "old", front: 22 });
    assert.match(await refusal(old.call(call)), /too old to say where its tab is/, name);
    assert.ok(!old.log.includes("a page script from AppleScript"), name);
    assert.deepEqual(sizes(old), [BEFORE, THEIRS], name);

    const marked = mac({ extension: "old", setting: true });
    await marked.call(call);
    assert.notDeepEqual(marked.window(11).bounds, BEFORE, name);
    assert.deepEqual(marked.window(22).bounds, THEIRS, name);

    // Without a profile the marker is looked for in the front window only, and it is not there.
    const behind = mac({ extension: "old", setting: true, front: 22 });
    assert.match(await refusal(behind.call(call)), /too old to say where its tab is/, name);
    assert.deepEqual(sizes(behind), [BEFORE, THEIRS], name);
  }
});

test("a window keeps its size when the user pauses the agents while it is looked for", async () => {
  for (const call of [(s) => s.resizeWindow({ width: 900, height: 700 }), phone, reset]) {
    const app = mac().after(/^list/, (now) => { now.paused = true; });
    assert.equal(await refusal(app.call(call)), PAUSED);
    assert.deepEqual(sizes(app), [BEFORE, THEIRS]);
  }
});

test("a session that only AppleScript serves resizes the window it always did", async () => {
  const app = mac({ front: 22 });
  await app.safari.resizeWindow({ width: 900, height: 700 });
  assert.deepEqual(sizes(app), [BEFORE, [0, 0, 900, 700]]);
});

test("the three take a receipt, and a device is put on the page's own navigator or not at all", async () => {
  const REFUSED = "Error: CSP blocked all strategies - the script did not run. Falling back to AppleScript.";
  for (const [name, own] of [["safari_resize", false], ["safari_emulate", true], ["safari_reset_emulation", true]]) {
    const app = calls({ reply: REFUSED });
    const [, schema, handler] = app.asTool(name);
    assert.deepEqual(schema, { key: "a key", receipt: "receipt schema" }, name);
    await handler({ receipt: "R9" });
    await assert.rejects(app.route().run("navigator.userAgent", async () => "by AppleScript"), /Content-Security-Policy refuses every script/);
    // The extension's own world beside the page has a navigator too, and the page would never see it change.
    assert.deepEqual(app.sent.map((s) => [s.type, s.receipt, s.frame]), [["evaluate", "token of R9", undefined], ...(own ? [] : [["evaluate", "token of R9", 0]])], name);
  }
});
