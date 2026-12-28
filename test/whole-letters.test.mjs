/**
 * A long text keeps every letter.
 *
 * What travels between the extension, two servers and safari-helper arrives in chunks of bytes, and each chunk was
 * turned into text by itself. In a text above some 64 KB a letter of more than one byte fell on such a border now and
 * then, and came out as two or three "\ufffd". That is any long page in Hebrew, Arabic, Greek or Chinese, and what an
 * agent wrote into one.
 *
 * Run:  node --test test/whole-letters.test.mjs
 */
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { test } from "node:test";
import { setImmediate as aMoment } from "node:timers/promises";
import { startServer } from "./line-lab.mjs";

const TEXT = "n\u00e9 \u20ac5 \u{1f600} ".repeat(60_000); // letters of two, three and four bytes
/** Not assert.equal: that would print both texts. */
const same = (text, what) => assert.ok(text === TEXT, `${what}: ${text?.length} characters of ${TEXT.length}, ${text?.split("\ufffd").length - 1} broken`);

test("through the bridge, and through a second server on its way there", async (t) => {
  const first = await startServer(t);
  const second = await startServer(t, { mac: first.mac, port: first.port });
  const worker = first.worker();
  await worker.connect();
  const agent = await second.agent();
  const opening = agent("safari_new_tab", { url: "https://example.com/" });
  await worker.answer(await worker.take(), { tabIndex: 1, url: "https://example.com/", receipt: `r_${"1".padStart(32, "0")}` });
  await opening;

  const filling = agent("safari_fill", { ref: "1_1", value: TEXT });
  const fill = await worker.take();
  same(fill.payload.value, "what the page is given");
  await worker.answer(fill, "Filled");
  await filling;

  const reading = agent("safari_evaluate", { script: "document.body.innerText" });
  await worker.answer(await worker.take(), TEXT);
  same((await reading).text, "what the agent reads");
});

test("from safari-helper", async () => {
  const source = readFileSync(new URL("../safari.js", import.meta.url), "utf8");
  const start = source.indexOf("\nfunction startHelper() {");
  assert.ok(start > 0, "safari.js has a startHelper()");
  const stdout = new PassThrough();
  const lines = [];
  const world = {
    EXTENSION_ONLY: false, join, __dirname: "/", spawn: () => Object.assign(new EventEmitter(), { stdout, stdin: new PassThrough(), kill() {} }),
    _helperQueue: [], _helperPending: new Map([["r1", (line) => lines.push(line)]]),
    _forgetHelperCb() {}, _drainHelperQueue() {}, _scheduleRestart() {},
  };
  new Function(...Object.keys(world),
    `let _helperProc = null, _helperSupportsIds = false;${source.slice(start, source.indexOf("\n}\n", start) + 3)}startHelper();`)(...Object.values(world));
  for (const byte of Buffer.from('{"id":"r1","result":"n\u00e9 \u20ac5"}\n')) stdout.write(Buffer.of(byte));
  await aMoment();
  assert.deepEqual(lines, ['{"id":"r1","result":"n\u00e9 \u20ac5"}']);
});
