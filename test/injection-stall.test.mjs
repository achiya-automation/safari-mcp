// execInTab runs a function in the MAIN world and, when the page does not answer there, in the
// ISOLATED one. Some pages block MAIN for good, but a page whose main thread is busy only has
// the function waiting in line: sending it to ISOLATED as well pressed one key twice. And when
// the page answers neither, it is the page that hangs. The reply has to say so: "MAIN world
// injection stalled" read like a page that only blocks MAIN, and hid a web process stuck at
// full CPU (20.12.2026).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";

const BACKGROUND = readFileSync(new URL("../extension/background.js", import.meta.url), "utf8");
const DEADLINE_MS = 20; // stands in for the 3 s
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function fnSource(name) {
  const start = BACKGROUND.search(new RegExp(`^(?:async )?function ${name}\\(`, "m"));
  assert.ok(start >= 0, `${name} should exist`);
  return BACKGROUND.slice(start, BACKGROUND.indexOf("\n}\n", start) + 2);
}

function execInTab(answer) {
  const browser = {
    scripting: { executeScript: ({ world, func, args = [] }) => answer(world, func, args) ?? new Promise(() => {}) },
  };
  const deps = {
    browser,
    MAIN_WORLD_INJECT_MS: DEADLINE_MS,
    _helpersInjected: new Set([1]),
    _deepQueryScript() {},
    getActiveTab: async () => ({ id: 1 }),
    console: { warn() {}, error() {} },
    sleep: (ms) => sleep(ms / 25), // 250 ms becomes 10
  };
  const run = new Function(
    ...Object.keys(deps),
    `${["_scriptArgs", "_withInjectionDeadline", "execInTab"].map(fnSource).join("\n")}\nreturn execInTab;`
  )(...Object.values(deps));
  return (func, args = []) => run(func, args, 1);
}

/** What the extension sends to a busy page waits in one line and runs in order when it frees up. */
function busyPage() {
  const line = [];
  return {
    answer: (_world, func, args) => new Promise((resolve) => line.push(() => resolve([{ result: func(...args) }]))),
    async free() {
      for (const run of line.splice(0)) run();
      await sleep(DEADLINE_MS);
      for (const run of line.splice(0)) run(); // and whatever the answers led to
    },
  };
}

/** The page function safari_press_key sends, in a form that counts how often it is submitted. */
function formPage() {
  const { window } = new JSDOM('<form><input value="milk"><button>Add</button></form>', { runScripts: "outside-only" });
  let submissions = 0;
  window.document.querySelector("form").addEventListener("submit", (event) => { submissions++; event.preventDefault(); });
  window.document.querySelector("input").focus();
  const begin = BACKGROUND.indexOf("(key, modifiers) => {", BACKGROUND.indexOf('case "press_key": {'));
  const end = BACKGROUND.indexOf("}, [payload.key, payload.modifiers]", begin);
  assert.ok(begin > 0 && end > begin);
  return { pressKey: window.eval(`(${BACKGROUND.slice(begin, end + 1)})`), submissions: () => submissions };
}

test("one Enter on a busy page submits the form once", async () => {
  const page = busyPage();
  const form = formPage();
  const reply = execInTab(page.answer)(form.pressKey, ["Enter"]);
  await sleep(DEADLINE_MS * 1.5); // the wait for MAIN is over, the one after it is not
  await page.free();
  assert.match(await reply, /^Pressed: Enter/);
  assert.equal(form.submissions(), 1);
});

test("a page busy past both waits still runs the function once, and the reply says it may", async () => {
  const page = busyPage();
  const form = formPage();
  const failure = await execInTab(page.answer)(form.pressKey, ["Enter"]).then(() => null, (error) => error);
  await page.free();
  assert.equal(form.submissions(), 1);
  assert.match(failure.message, /injection stalled in both MAIN and ISOLATED worlds \(the page is not answering\).*may still run/);
});

test("an answer that comes a moment after the page is free still counts", async () => {
  let runs = 0;
  const run = execInTab(async (world, func) => {
    if (world === "MAIN") await sleep(DEADLINE_MS + 5);
    return [{ result: func() }];
  });
  assert.equal(await run(() => ++runs), 1);
  await sleep(DEADLINE_MS);
  assert.equal(runs, 1);
});

test("a page that only blocks MAIN runs the function in ISOLATED, once", async () => {
  const ran = [];
  const run = execInTab((world, func) => (world === "ISOLATED" ? Promise.resolve([{ result: func() }]) : null));
  assert.equal(await run(() => { ran.push("ran"); return "ok"; }), "ok");
  assert.deepEqual(ran, ["ran"]);
});
