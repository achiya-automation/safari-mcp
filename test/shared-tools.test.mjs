// All agents of a shared server (SAFARI_MCP_HTTP=1) work with one set of the tools. A set for each of them took 700 KB, and most
// clients only hang up, so the server kept it for as long as it ran. An agent must not notice that it shares them.
import assert from "node:assert/strict";
import { test } from "node:test";
import { freePort, startServer } from "./line-lab.mjs";
import * as alone from "./server-lab.mjs";

test("an agent of a shared server is greeted as one that has a server to itself, and gets the same tools", async (t) => {
  const shared = await (await startServer(t, { profile: "" })).agent();
  const own = await alone.startServer(t, alone.fakeMac(t), { port: await freePort() });
  const greeting = async (client) => ({
    is: client.getServerVersion(), can: client.getServerCapabilities(), says: client.getInstructions(), tools: (await client.listTools()).tools,
  });
  const expected = await greeting(own.client);
  assert.ok(expected.tools.length >= 80 && expected.says, "a server of one's own says something");
  assert.deepEqual(await greeting(shared.client), expected);
});

test("each agent is known by its own name, also when several call at once", async (t) => {
  const server = await startServer(t, { env: { SAFARI_MCP_POINTER: "on" } });
  const worker = server.worker({ can: "lanes,pointer" });
  assert.equal((await worker.connect()).code, 200);
  const names = ["one", "two", "three"];
  const agents = await Promise.all(names.map((name) => server.agent(name)));
  const calls = agents.map((agent, i) => agent("safari_new_tab", { url: `https://${names[i]}.example/` }));
  for (const n of [1, 2, 3]) {
    const command = await worker.take();
    assert.equal(command.payload.url, `https://${command.agent}.example/`);
    await worker.answer(command, { tabIndex: n, url: command.payload.url, receipt: `r_${String(n).padStart(32, "0")}` });
  }
  for (const reply of await Promise.all(calls)) assert.equal(reply.isError, false, reply.text);
});

test("an agent whose client only hangs up leaves hardly anything behind", async (t) => {
  const says = `
    import { setFlagsFromString } from "node:v8";
    import { runInNewContext } from "node:vm";
    setFlagsFromString("--expose_gc");
    const gc = runInNewContext("gc");
    setInterval(() => { gc(); gc(); console.error("[held] " + process.memoryUsage().heapUsed); }, 300).unref();`;
  const server = await startServer(t, { env: { NODE_OPTIONS: `--import=data:text/javascript,${encodeURIComponent(says)}` } });
  const lines = () => server.log().match(/(?<=\[held\] )\d+$/gm) ?? [];
  const held = async () => {
    const seen = lines().length;
    await server.until("what the server holds", () => lines().length > seen + 1);
    return Number(lines().at(-1));
  };
  const come = async (count) => {
    for (let i = 0; i < count; i++) {
      const { client } = await server.agent(`agent ${i}`);
      await client.listTools();
      await client.close();
    }
  };
  await come(3); // what the first ones bring is the server's own
  const before = await held();
  await come(30);
  const each = (await held() - before) / 30 / 1024;
  assert.ok(each < 100, `each agent left ${each.toFixed(0)} KB`);
});
