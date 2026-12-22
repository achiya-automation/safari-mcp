// execInTab runs a function in the MAIN world and, when that stalls, once more in the
// ISOLATED one. Both wait for the page's main thread, so when neither answers it is the page
// that hangs. The reply has to say so: "MAIN world injection stalled" read like a page that
// only blocks MAIN, and hid a web process stuck at full CPU (20.12.2026).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const BACKGROUND = readFileSync(new URL("../extension/background.js", import.meta.url), "utf8");

function fnSource(name) {
  const start = BACKGROUND.search(new RegExp(`^(?:async )?function ${name}\\(`, "m"));
  assert.ok(start >= 0, `${name} should exist`);
  return BACKGROUND.slice(start, BACKGROUND.indexOf("\n}\n", start) + 2);
}

function execInTab(answer) {
  const worlds = [];
  const browser = {
    scripting: {
      executeScript: ({ world }) => {
        worlds.push(world);
        return answer(world) ?? new Promise(() => {});
      },
    },
  };
  const deps = {
    browser,
    MAIN_WORLD_INJECT_MS: 20,
    _helpersInjected: new Set([1]),
    _deepQueryScript() {},
    getActiveTab: async () => ({ id: 1 }),
    console: { warn() {}, error() {} },
  };
  const run = new Function(
    ...Object.keys(deps),
    `${["_scriptArgs", "_withInjectionDeadline", "execInTab"].map(fnSource).join("\n")}\nreturn execInTab;`
  )(...Object.values(deps));
  return { worlds, run: () => run(() => "ok", [], 1) };
}

test("a page that answers neither world is named as the page that hangs", async () => {
  const { worlds, run } = execInTab(() => null);
  await assert.rejects(run(), /injection stalled in both MAIN and ISOLATED worlds \(the page is not answering\)/);
  assert.deepEqual(worlds, ["MAIN", "ISOLATED"]);
});

test("a page that only blocks MAIN still answers from ISOLATED", async () => {
  const { worlds, run } = execInTab((world) => (world === "ISOLATED" ? Promise.resolve([{ result: "ok" }]) : null));
  assert.equal(await run(), "ok");
  assert.deepEqual(worlds, ["MAIN", "ISOLATED"]);
});
