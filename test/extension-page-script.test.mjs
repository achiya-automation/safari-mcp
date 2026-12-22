// content.js replaces functions of a page before the page's own scripts run. It belongs into the pages of a
// profile an agent works in, and into no page of a profile that only the person uses.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { sleep, startLab, until } from "./extension-lab.mjs";

const POPUP = { url: "safari-web-extension://0123ABCD-test/popup/popup.html" };

async function lab(t, options) {
  const made = await startLab(options);
  t.after(() => made.stop());
  const { safari } = made;
  made.placed = () => safari.kept.scripts.get("page");
  made.brought = () => safari.seen.injected.filter(({ files }) => files?.includes("content.js")).map(({ tab }) => tab);
  /** What command-content.js asks for every page that loads: is it one of an agent? */
  made.loads = async (id) => (await safari.deliver({ action: "mcpTabOwnedV1" }, { tab: { id, url: safari.tabs.get(id).url }, frameId: 0 })).owned;
  made.byUrl = (url) => [...safari.tabs.values()].find((tab) => tab.url === url).id;
  return made;
}

test("the manifest puts it into no page", () => {
  const manifest = JSON.parse(readFileSync(new URL("../extension/manifest.json", import.meta.url), "utf8"));
  assert.deepEqual(manifest.content_scripts.filter(({ js, world }) => js.includes("content.js") || world === "MAIN"), []);
});

test("Safari is told to add it once an agent works in the profile, before the page's own scripts", async (t) => {
  const { safari, connected, placed } = await lab(t);
  assert.equal(placed(), undefined);
  await connected();
  await until(placed, "the script");
  const { js, world, runAt, matches, excludeMatches, persistAcrossSessions } = placed();
  assert.deepEqual({ js, world, runAt, matches, persistAcrossSessions }, {
    js: ["content.js"], world: "MAIN", runAt: "document_start", matches: ["<all_urls>"], persistAcrossSessions: true,
  });
  for (const site of ["*://*.linkedin.com/*", "*://*.x.com/*", "*://mail.google.com/*", "*://meet.google.com/*"]) {
    assert.ok(excludeMatches.includes(site), `${site} does not work with it`);
  }
  assert.equal(safari.kept.scripts.size, 1);
});

test("it leaves when the profile comes to rest, and when the person switches the extension off", async (t) => {
  const resting = await lab(t, { bridge: { profile: "Work" }, stored: { mcpRole: "automation", mcpWake: "bell", mcpVerifiedProfile: "Home", mcpTurnedAwayV1: { times: 1, at: 0 } }, tune: { _RECONNECT_MAX: 50 } });
  await until(() => resting.safari.kept.local.mcpRole === "idle", "the rest");
  await until(() => !resting.placed(), "a profile without the script");

  const { safari, connected, placed } = await lab(t);
  await connected();
  await until(placed, "the script");
  await safari.deliver({ action: "setEnabled", enabled: false }, POPUP);
  await until(() => !placed(), "its end");
  await safari.deliver({ action: "setEnabled", enabled: true }, POPUP);
  await until(placed, "its return");
});

test("a page of an agent that was there first gets it afterwards, and a page of the person never does", async (t) => {
  const { bridge, safari, mine, connected, brought, loads, byUrl } = await lab(t);
  await connected();
  await bridge.open("A", "https://a.example/");
  await bridge.open("B", "https://www.linkedin.com/feed");
  await bridge.open("C", "https://notlinkedin.com/");
  assert.equal(await loads(byUrl("https://a.example/")), true);
  assert.deepEqual(brought(), [byUrl("https://a.example/")]);
  assert.equal(await loads(byUrl("https://www.linkedin.com/feed")), true);
  assert.equal(await loads(mine.id), false);
  assert.equal(brought().length, 1);
  await loads(byUrl("https://notlinkedin.com/"));
  assert.equal(brought().length, 2);
});

test("the extension's next start finds it, and leaves the pages to Safari", async (t) => {
  const { bridge, safari, connected, placed, brought, loads, byUrl } = await lab(t);
  await connected();
  await until(placed, "the script");
  await bridge.open("A", "https://a.example/");
  let told = 0;
  const register = safari.browser.scripting.registerContentScripts;
  safari.browser.scripting.registerContentScripts = (scripts) => { told += 1; return register(scripts); };
  safari.unload();
  assert.equal(await loads(byUrl("https://a.example/")), true);
  await sleep(50);
  assert.deepEqual([told, brought()], [0, []]);
});

test("in a Safari that takes no script at run time the agent's pages get it all the same", async (t) => {
  const { bridge, safari, connected, placed, brought, loads, byUrl } = await lab(t, { window: false });
  safari.browser.scripting.registerContentScripts = async () => { throw new Error("Invalid call to scripting.registerContentScripts()"); };
  await connected();
  const a = await bridge.open("A", "https://a.example/");
  assert.equal(await loads(byUrl("https://a.example/")), true);
  assert.deepEqual([placed(), brought()], [undefined, [byUrl("https://a.example/")]]);
  assert.equal((await a.send("read_page")).error, null);
});
