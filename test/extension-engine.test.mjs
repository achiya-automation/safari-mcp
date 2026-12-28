// What the extension's other scripts get from the background: whether it is connected, the key it
// shares with the server, and the news for the toolbar button. native.js and face.js are played here.
import { test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { backgroundSource, startLab, until } from "./extension-lab.mjs";

const OLD_KEY = randomBytes(32).toString("hex");
const background = backgroundSource(["background.js"]);

/** The Mac app as native.js hands it over, answering `key`. */
const app = (key) => `globalThis.asked = 0; globalThis.Native = { bridgeToken: async () => { asked += 1; return ${JSON.stringify(key)}; } };\n`;
const button = "globalThis.news = []; globalThis.revisions = [];" +
  "globalThis.Face = { changed: (text) => { news.push(text); }, revision: (value) => { if (value) revisions.push(value); } };\n";

async function lab(t, options) {
  const made = await startLab(options);
  t.after(() => made.stop());
  return made;
}

test("without a key of its own the extension takes the one the Mac app reads, and writes it nowhere", async (t) => {
  const token = randomBytes(32).toString("hex");
  const { extension, safari, connected } = await lab(t, { bridge: { token }, token: "", source: app(token) + background });
  await connected();
  assert.equal(extension.peek("asked"), 1);
  assert.equal(extension.peek("_bridgeAuthProblem"), "");
  assert.ok(!JSON.stringify([safari.kept.local, safari.kept.session, [...safari.kept.page]]).includes(token), "the key was stored");
});

test("a key the server refuses gives way to the app's, and the old pairing goes", async (t) => {
  const token = randomBytes(32).toString("hex");
  const { extension, safari, connected } = await lab(t, { bridge: { token }, token: OLD_KEY, source: app(token) + background });
  await connected();
  assert.equal(extension.peek("asked"), 1);
  assert.equal(safari.kept.local.mcpPairedBridgeTokenV1, undefined);
  assert.equal(await extension.peek("Engine.bridgeKey()"), token);
});

test("a key that fits is used without starting the app", async (t) => {
  const { extension, connected } = await lab(t, { source: app(OLD_KEY) + background });
  await connected();
  assert.equal(extension.peek("asked"), 0);
});

test("an app that has no answer leaves today's question for a code", async (t) => {
  const { extension } = await lab(t, { token: "", source: app("") + background });
  await until(() => extension.peek("Engine.connection().problem") === "unpaired", "the question for a code");
  assert.equal(await extension.peek("Engine.bridgeKey()"), "");
});

test("an app whose key the server refuses too is asked once, and changes nothing", async (t) => {
  const other = randomBytes(32).toString("hex");
  const { extension, safari } = await lab(t, { token: OLD_KEY, bridge: {}, source: app(other) + background });
  await until(() => extension.peek("Engine.connection().problem") === "rejected", "the refusal");
  await extension.peek("connect({ fresh: true })");
  await until(() => extension.requests.filter((request) => request.path === "/challenge").length >= 2, "another try");
  assert.equal(extension.peek("asked"), 1);
  assert.equal(await extension.peek("Engine.bridgeKey()"), OLD_KEY);
  assert.equal(safari.kept.local.mcpPairedBridgeTokenV1, OLD_KEY);
});

test("the button hears every change and nothing else draws it", async (t) => {
  const { extension, safari, bridge, connected } = await lab(t, { source: button + background });
  await connected();
  assert.deepEqual([...extension.peek("news")], ["", "ON"]);
  bridge.state.replyHeaders["X-Safari-MCP-Control-Rev"] = "7";
  await until(() => extension.peek("revisions").length, "the number of the next reply");
  assert.equal(extension.peek("revisions[0]"), "7");
  await extension.message({ action: "setEnabled", enabled: false });
  assert.equal(extension.peek("news").at(-1), "OFF");
  assert.deepEqual(safari.seen.badges, []);
});

test("without the button's script a plain badge still says it", async (t) => {
  const { safari, connected } = await lab(t, { source: background });
  await connected();
  assert.equal(safari.seen.badges.at(-1), "ON");
});

test("a listener is told once for each change, until it stops listening", async (t) => {
  const { extension, connected } = await lab(t);
  extension.peek("globalThis.heard = []; globalThis.quiet = Engine.onChange((now) => heard.push(now)); Engine.onChange(() => { throw new Error('a broken listener'); })");
  await connected();
  assert.deepEqual({ ...extension.peek("heard.at(-1)") }, { connected: true, enabled: true, role: "automation", problem: "" });
  const before = extension.peek("heard.length");
  extension.peek("updateBadge('ON')");
  assert.equal(extension.peek("heard.length"), before, "the same news twice");
  extension.peek("quiet()");
  await extension.message({ action: "setEnabled", enabled: false });
  assert.equal(extension.peek("heard.length"), before);
});

test("a control request is signed with the control key, and the bridge's own key does not open those routes", async (t) => {
  const { extension, bridge, connected } = await lab(t);
  await connected();
  const ask = (key) => extension.peek(`Engine.signedFetch("GET", "/control/v1/status", ${JSON.stringify(key)})`);
  const reply = await ask(bridge.controlKey);
  assert.equal(reply.status, 200);
  assert.equal((await reply.json()).state, "resting");
  await assert.rejects(ask(bridge.token), (error) => error.code === "token-mismatch");
  assert.ok(extension.requests.every((request) => !JSON.stringify(request).includes(bridge.token)));
});
