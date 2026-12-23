/**
 * The two halves of waking the extension together: the real server (wake-lab.mjs) and the real scripts of the
 * extension (extension-lab.mjs), in a Safari that unloads them. test/wake-bridge.test.mjs has the server with an
 * extension that a test plays, test/extension-bell.test.mjs the extension with such a server.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { fakeSafari, sleep, startExtension, until } from "./extension-lab.mjs";
import { makeMac, startServer } from "./wake-lab.mjs";

/** The extension of `server` in a Safari in which the person reads a page. */
function installed(t, server) {
  const safari = fakeSafari();
  t.after(() => safari.quit());
  safari.openTab({ url: "https://person.example/", active: true, windowId: safari.openWindow({ focused: true }) });
  startExtension({ safari, bridges: [{ base: `http://127.0.0.1:${server.port}`, token: server.mac.secret(".safari-mcp-bridge-token") }] });
  return safari;
}

const answers = async (server) => {
  const reply = await server.send("list_tabs");
  assert.ok(Array.isArray(reply.result), `${JSON.stringify(reply)}\n${server.log()}`);
};

test("a command wakes the unloaded extension through its own page, as often as Safari unloads it", { timeout: 90_000 }, async (t) => {
  const server = await startServer(t);
  const safari = installed(t, server);
  const agent = await server.agent();
  await until(async () => /wake: bell, held/.test((await agent("safari_doctor")).text), "the page to be held");
  for (let i = 0; i < 3; i++) {
    safari.unload();
    await server.skip(40);
    assert.equal(safari.background.running, null);
    await answers(server);
    await sleep(60);
  }
  assert.deepEqual(server.mac.done(), [], "no page was opened in Safari for it");
  assert.equal(safari.seen.bells, 1);
});

test("with a server that does not ring there is no such page, and a local one wakes the extension", { timeout: 90_000 }, async (t) => {
  const server = await startServer(t, { env: { SAFARI_MCP_WAKE: "tab" } });
  const safari = installed(t, server);
  await answers(server);
  assert.equal(safari.kept.bell, null);
  safari.unload();
  await server.skip(40);
  const answered = answers(server);
  await until(() => server.mac.done().length, "the local page");
  const page = safari.openTab({ url: `http://127.0.0.1:${server.port}/wake` });
  safari.events.onUpdated.emit(page.id, { status: "complete", url: page.url }, { ...page }); // its load is the event
  await answered;
  await until(() => server.mac.done().includes("page closed"), "the end of the page");
});

test("a server that starts again rings once, and the extension is there before the first command", { timeout: 90_000 }, async (t) => {
  const mac = makeMac(t);
  const first = await startServer(t, { mac });
  const safari = installed(t, first);
  await until(() => safari.kept.bell, "the page");
  await answers(first);
  safari.unload();
  await first.stop();
  await sleep(300);
  const second = await startServer(t, { mac, port: first.port });
  await until(() => safari.background.running, "the extension");
  await until(() => /Extension connected|verified/i.test(second.log()), "its connection");
  await answers(second);
});
