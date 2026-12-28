/**
 * A server whose Mac starts no program goes on.
 *
 * In a sandbox every start of a program fails at once: Node throws "spawn EPERM" where the program is started, and calls
 * nobody back. The server starts the Mac app from a timer, when a call has waited for Safari for 20 s. Nobody caught that
 * error there, so it ended the server, and every agent lost its connection in the middle of its work.
 *
 * Run:  node --test test/start-program.test.mjs
 */
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { startServer } from "./line-lab.mjs";

// What Node does with the two kinds of failure. The second one has no pipes: child.stdin and child.stdout stay undefined.
const FAILURES = {
  "is refused at once, as in a sandbox": 'throw Object.assign(new Error("spawn EPERM"), { code: "EPERM", errno: -1, syscall: "spawn" });',
  "fails a moment later, as when too many files are open":
    'process.nextTick(() => this.emit("error", Object.assign(new Error("spawn EMFILE"), { code: "EMFILE", errno: -24, syscall: "spawn" }))); return -24;',
};
const preload = (body) => `--import=data:text/javascript,${encodeURIComponent(
  `import { ChildProcess } from "node:child_process"; ChildProcess.prototype.spawn = function () { ${body} };`)}`;

describe("on a Mac where every start of a program", { concurrency: true }, () => {
  for (const [what, body] of Object.entries(FAILURES)) {
    test(`${what}, the server and its agents go on`, async (t) => {
      const server = await startServer(t, { env: { NODE_OPTIONS: preload(body), SAFARI_MCP_OPEN_WINDOW_CMD: "/usr/bin/true" } });
      const agent = await server.agent();
      const opening = await agent("safari_new_tab", { url: "https://example.com/" });
      assert.match(opening.text, /^Nothing ran\. /);
      await server.secs(300); // every timer of the server has had its turn
      const { text } = await agent("safari_doctor");
      assert.match(text, /^Safari MCP doctor/);
      assert.doesNotMatch(server.log(), /^Uncaught:/m);
      assert.doesNotMatch(server.log(), /Unhandled rejection/);
    });
  }
});
