#!/usr/bin/env node
/**
 * What an agent gets back for the script it sent, through a real MCP client.
 *
 * Of 163 scripts that failed in a week of real sessions, 25 came back marked as a success: a script that threw was the
 * text "Error: ..." and nothing else. A top-level `return` or `await`, the two most common slips, were syntax errors. On a
 * site that refuses scripts (github.com) every script failed, although the extension can run it beside the page.
 *
 * Run:  node --test test/evaluate-answers.test.mjs
 */
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { startSafari } from "./fake-extension.mjs";

const BESIDE = "This site refuses scripts, so the script ran beside the page: it sees the page's elements, cookies and storage, but not its variables.";
const SITES = {
  "https://plain.test/": { title: "Plain", text: "Hello from plain", vars: { app: { version: 7 } } },
  "https://other.test/": { title: "Other", text: "Hello from the other tab" },
  "https://inline.test/": { title: "Inline", text: "Only inline scripts", refuses: "eval", vars: { app: { version: 7 } } },
  "https://strict.test/": { title: "Strict", text: "No scripts here", refuses: "scripts", vars: { app: { version: 7 } } },
  "https://strict.test/two": { title: "Strict two", text: "The same site", refuses: "scripts" },
  "https://strict-too.test/": { title: "Strict too", text: "Another site", refuses: "scripts" },
  "https://stuck.test/": { title: "Stuck", stuck: true },
  "https://stuck-by-it.test/": { title: "Stuck by the script", stuck: "by the script" },
  "https://heard-late.test/": { title: "Heard late", stuck: "heard late" },
};

const open = async (s, url) => {
  const reply = await s.call("safari_new_tab", { url });
  assert.equal(reply.isError, false, reply.text);
  return JSON.parse(reply.text).receipt;
};

describe("with a profile and the extension", () => {
  let s;
  before(async () => { s = await startSafari({ profile: "Automation", sites: SITES, budgetMs: 900 }); });
  after(() => s?.close());
  const run = (receipt, script, more = {}) => s.call("safari_evaluate", { receipt, script, ...more });

  for (const [name, url] of [["a page that takes scripts", "https://plain.test/"], ["a page that takes inline scripts only", "https://inline.test/"]]) {
    test(`${name}: return and await work at the top level, and the script runs once`, async () => {
      const receipt = await open(s, url);
      s.safari.effects.length = 0;
      const returned = await run(receipt, "__post('one');\nconst v = app.version; // a comment\nreturn v + 1");
      assert.deepEqual([returned.isError, returned.texts], [false, ["8"]]);
      const awaited = await run(receipt, "__post('two')\nconst v = await Promise.resolve({ version: app.version })\nv");
      assert.deepEqual([awaited.isError, awaited.texts], [false, ['{"version":7}']]);
      assert.deepEqual(s.safari.effects, ["page:one", "page:two"]);
    });

    test(`${name}: a script that threw is an error that says what was thrown and that it ran up to there`, async () => {
      const receipt = await open(s, url);
      s.safari.effects.length = 0;
      const reply = await run(receipt, "__post('sent'); app.missing.name");
      assert.equal(reply.isError, true);
      assert.match(reply.text, /^The script threw: Cannot read properties of undefined \(reading 'name'\)\. It ran up to there\.$/);
      assert.deepEqual(s.safari.effects, ["page:sent"], "it was not run a second time");
    });

    test(`${name}: a page text that starts with "Error:" stays a value`, async () => {
      const receipt = await open(s, url);
      const reply = await run(receipt, "'Error: ' + 'card declined'");
      assert.deepEqual([reply.isError, reply.texts], [false, ["Error: card declined"]]);
    });
  }

  test("a script Safari cannot read says that nothing ran", async () => {
    const receipt = await open(s, "https://plain.test/");
    const reply = await run(receipt, "document.title )");
    assert.equal(reply.isError, true);
    assert.match(reply.text, /^Safari could not read the script, so nothing ran\. /);
  });

  test("a site that refuses scripts: the script runs beside the page, and the reply says so once per site", async () => {
    const receipt = await open(s, "https://strict.test/");
    s.safari.effects.length = 0;
    const first = await run(receipt, "__post('sent'); return document.title");
    assert.deepEqual([first.isError, first.texts], [false, ["Strict", BESIDE]], "the value comes first and alone");
    assert.deepEqual(s.safari.effects, ["beside:sent"]);
    assert.deepEqual((await run(receipt, "document.title")).texts, ["Strict"], "said once");
    const sameSite = await open(s, "https://strict.test/two");
    assert.deepEqual((await run(sameSite, "document.title")).texts, ["Strict two"], "the same site in another tab");
    const otherSite = await open(s, "https://strict-too.test/");
    assert.deepEqual((await run(otherSite, "document.title")).texts, ["Strict too", BESIDE]);
  });

  test("beside the page, a script that threw or gave nothing says again what it could not see", async () => {
    const receipt = await open(s, "https://strict.test/");
    await run(receipt, "1");
    const threw = await run(receipt, "app.version");
    assert.equal(threw.isError, true);
    assert.equal(threw.text, `The script threw ReferenceError: app is not defined. It ran up to there. ${BESIDE}`);
    assert.deepEqual((await run(receipt, "window.app && app.version")).texts, ["null", BESIDE]);
    const text = await run(receipt, "'Error: card declined'");
    assert.deepEqual([text.isError, text.texts], [false, ["Error: card declined"]]);
  });

  test("a script that needs longer than one run has says what to do instead", async () => {
    const receipt = await open(s, "https://plain.test/");
    s.safari.effects.length = 0;
    const reply = await run(receipt, "__post('started'); await new Promise(() => {})");
    assert.equal(reply.isError, true);
    assert.match(reply.text, /^The script gave no result in [\d.]+ s\. It may still be running in the page, but its result is lost, and it was not run again\. /);
    assert.match(reply.text, /start it and return at once.*wait with safari_run_script \{steps:\[\{do:"wait", js:"window\.done"\}\]\}\.$/);
    assert.deepEqual(s.safari.effects, ["page:started"]);
  });

  // It used to say "It may still be running in the page" of a script that a page with an endless loop never came to.
  test("a page that was stuck before the script came: nothing ran, and the script can be sent again", async () => {
    const receipt = await open(s, "https://stuck.test/");
    const reply = await run(receipt, "document.title");
    assert.equal(reply.isError, true);
    assert.match(reply.text, /^Nothing ran\. The page gave no answer for 0\.9 s: .+ The script will not run later either, so you can send it again\. If the page stays silent, close the tab with safari_close_tab/);
    assert.equal(s.safari.sent("evaluate").filter((sent) => sent.payload.receipt === receipt).length, 1, "it was sent once");
  });

  // A Mac at its limit may not let the extension read what the page answered before the time is over.
  for (const [when, url] of [["until the script came", "https://stuck-by-it.test/"], ["in time, and was heard a moment too late", "https://heard-late.test/"]]) {
    test(`a page that answered ${when}: the script may be what runs there`, async () => {
      const receipt = await open(s, url);
      assert.match((await run(receipt, "while (true) {}")).text, /^The script gave no result in 0\.9 s\. It may still be running in the page,/);
    });
  }

  test("safari_eval_file answers the same way, in the tab of its receipt", async () => {
    const receipt = await open(s, "https://plain.test/");
    await open(s, "https://other.test/"); // the session's current tab is another one now
    const path = join(s.root, "script.js");
    writeFileSync(path, "const title = document.title;\nreturn `${title} ${await Promise.resolve(5)}`;\n");
    const reply = await s.call("safari_eval_file", { path, receipt });
    assert.deepEqual([reply.isError, reply.texts], [false, ["Plain 5"]]);
    writeFileSync(path, "throw new Error('no such order')");
    const threw = await s.call("safari_eval_file", { path, receipt });
    assert.deepEqual([threw.isError, threw.text], [true, "The script threw: no such order. It ran up to there."]);
  });

  test("a step of safari_run_script answers the same way, and stops the steps after it when it threw", async () => {
    await open(s, "https://plain.test/");
    const steps = [
      { action: "evaluate", args: { script: "return await Promise.resolve(app.version)" } },
      { action: "evaluate", args: { script: "throw new Error('no such order')" } },
      { action: "evaluate", args: { script: "__post('late')" } },
    ];
    s.safari.effects.length = 0;
    const [first, second, ...rest] = JSON.parse((await s.call("safari_run_script", { steps })).text);
    assert.equal(first.result, 7);
    assert.match(second.error, /The script threw: no such order\. It ran up to there\./);
    assert.deepEqual(s.safari.effects, []);
    assert.deepEqual(rest, []);
  });
});

test("a frame that the extension cannot run a script in is out of AppleScript's reach too, and the reply says that nothing ran", async () => {
  const s = await startSafari({ sites: SITES });
  try {
    const receipt = await open(s, "https://plain.test/");
    s.safari.before = (type) => { if (type === "evaluate") throw new Error("evaluate did not start: the frame did not answer"); };
    const reply = await s.call("safari_evaluate", { receipt, script: "document.title", frame: 3 });
    assert.equal(reply.isError, true);
    assert.match(reply.text, /^safari_evaluate: nothing ran\. Only the Safari extension reaches a frame, and it is not connected/);
  } finally { await s.close(); }
});
