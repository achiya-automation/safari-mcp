#!/usr/bin/env node
/**
 * safari_extract_links ran only through AppleScript: it took no receipt (so it read whatever
 * tab the session had current) and depended on Apple Events. It now goes through the
 * extension first, pinned to the receipt's tab, with the same reply shape.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";
import { startSafari } from "./fake-extension.mjs";

const SOURCE = readFileSync(new URL("../extension/background.js", import.meta.url), "utf8");
const index = readFileSync(new URL("../index.js", import.meta.url), "utf8");

function linksFunction() {
  const at = SOURCE.indexOf('case "extract_links": {');
  const begin = SOURCE.indexOf("(limit, filter) => {", at);
  const end = SOURCE.indexOf("}, [payload.limit, payload.filter]", begin);
  assert.ok(at > 0 && begin > at && end > begin, "the extension handles extract_links");
  return SOURCE.slice(begin, end + 1);
}

test("the extension lists links with the AppleScript path's fields, filter and limit", () => {
  const dom = new JSDOM(`<body><a href="/a">Alpha</a><a href="https://other.example/b" rel="nofollow" target="_blank">Beta</a><a>no href</a><a href="/c">Gamma</a></body>`,
    { url: "https://example.com/page", runScripts: "outside-only" });
  const run = (limit, filter) => JSON.parse(dom.window.eval(`(${linksFunction()})(${JSON.stringify(limit)}, ${JSON.stringify(filter)})`));
  const all = run(undefined, undefined);
  assert.equal(all.length, 3);
  assert.deepEqual(all[1], { href: "https://other.example/b", text: "Beta", rel: "nofollow", target: "_blank", isExternal: true, isNofollow: true });
  assert.equal(all[0].isExternal, false);
  assert.deepEqual(run(1).map((l) => l.text), ["Alpha"]);
  assert.deepEqual(run(100, "Gam").map((l) => l.text), ["Gamma"]);
});

test("the tool takes a receipt and asks the extension before AppleScript", () => {
  const tool = index.slice(index.indexOf('"safari_extract_links",'), index.indexOf("// ========== GEOLOCATION OVERRIDE"));
  assert.match(tool, /receipt: _RECEIPT_PARAM/);
  assert.match(tool, /extensionOrFallback\(\s*"extract_links", \{ limit: args\.limit, filter: args\.filter, \.\.\._explicitReceipt\(args\) \}/);
});

// The server is renewed by itself (npx) and the app by hand: an extension from before 2.11 has no extract_links.
for (const profile of ["", "Agents"]) {
  test(`an extension that does not know the command still gives the links, ${profile ? "in a named profile" : "without a profile"}`, async (t) => {
    const whole = await startSafari({ http: true, profile });
    t.after(() => whole.close());
    whole.safari._extract_links = undefined;
    const client = await whole.client();
    const call = async (name, args) => (await client.callTool({ name, arguments: args })).content[0].text;
    const { receipt } = JSON.parse(await call("safari_new_tab", { url: "https://shop.test/" }));
    const reply = await call("safari_extract_links", { receipt });
    assert.deepEqual(whole.safari.sent("extract_links").length, 1, "it was asked first");
    assert.doesNotMatch(reply, /Unknown command|AppleScript/);
    assert.ok(Array.isArray(JSON.parse(reply)), reply);
  });
}
