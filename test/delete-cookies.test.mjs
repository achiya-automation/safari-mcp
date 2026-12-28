#!/usr/bin/env node
/**
 * safari_delete_cookies deletes the cookies it says it deletes.
 *
 * A cookie is ended by a write that names its own domain and path. The tool wrote `path=/` and no domain, so a cookie set
 * for the site's domain, for a part of the site, with a __Secure- or __Host- name, or partitioned, stayed where it was,
 * and the reply said "Deleted": of seven cookies on the page below one was gone and seven were reported.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { pageLab } from "./page-lab.mjs";

const url = "https://shop.app.example.co.uk/account/orders/7?x=1";
const COOKIES = [
  "plain=1; path=/", "wide=1; path=/; domain=example.co.uk", "deep=1; path=/account", "both=1; path=/account/; domain=app.example.co.uk",
  "own=1", "exact=1; path=/account/orders/7", "__Secure-token=1; path=/; secure", "__Host-id=1; path=/; secure",
];
const names = (document) => document.cookie.split("; ").filter(Boolean).map((c) => c.split("=")[0]).sort();

function page(cookies = COOKIES, options = {}) {
  const lab = pageLab("<!doctype html><body></body>", ["deleteCookies"], { url, ...options });
  for (const cookie of cookies) lab.document.cookie = cookie;
  assert.equal(names(lab.document).length, cookies.length, "the page took its cookies");
  return lab;
}

for (const asOneLine of [false, true]) {
  test(`all: every cookie the page sees is gone, whatever domain, path or name it has${asOneLine ? ", through AppleScript too" : ""}`, async () => {
    const { document, tools } = page(COOKIES, { asOneLine });
    const said = await tools.deleteCookies({ all: true });
    assert.equal(document.cookie, "");
    assert.match(said, /^Deleted 8 cookies: /);
    for (const cookie of COOKIES) assert.ok(said.includes(cookie.split("=")[0]), `${cookie} is not named`);
  });
}

test("name: that cookie is gone and every other one stays", async () => {
  for (const cookie of COOKIES) {
    const { document, tools } = page();
    const name = cookie.split("=")[0];
    assert.equal(await tools.deleteCookies({ name }), `Deleted cookie: ${name}`);
    assert.deepEqual(names(document), COOKIES.map((c) => c.split("=")[0]).filter((n) => n !== name).sort());
  }
});

test("one name for two cookies: both are gone", async () => {
  const { document, tools } = page(["twice=site; path=/; domain=example.co.uk", "twice=page; path=/account"]);
  assert.equal(document.cookie.match(/twice=/g).length, 2);
  assert.equal(await tools.deleteCookies({ name: "twice" }), "Deleted cookie: twice");
  assert.equal(document.cookie, "");
});

// A document.cookie of the test's own. `reaches(write)` says whether a write that ends the cookie "kept" ends it.
function keeps(document, reaches) {
  let kept = "kept=1";
  Object.defineProperty(document, "cookie", {
    get: () => ["other=2", kept].filter(Boolean).join("; "),
    set: (write) => { if (write.startsWith("kept=;") && /expires=Thu, 01 Jan 1970/.test(write) && reaches(write)) kept = ""; },
  });
}

test("a partitioned cookie is ended by a partitioned write, which is the only one Safari takes for it", async () => {
  const { document, tools } = page([]);
  keeps(document, (write) => /; path=\/; secure; partitioned$/.test(write));
  assert.equal(await tools.deleteCookies({ name: "kept" }), "Deleted cookie: kept");
  assert.equal(document.cookie, "other=2");
});

test("a cookie that is still there is not reported as deleted", async () => {
  const { document, tools } = page([]);
  keeps(document, () => false);
  assert.equal(await tools.deleteCookies({ name: "kept" }), "Nothing was deleted. Still there: kept. HttpOnly cookies are hidden from scripts, and stay.");

  const two = page(["gone=1; path=/account"]);
  const real = Object.getOwnPropertyDescriptor(two.window.Document.prototype, "cookie");
  Object.defineProperty(two.document, "cookie", { get: () => ["kept=1", real.get.call(two.document)].filter(Boolean).join("; "), set: (write) => { real.set.call(two.document, write); } });
  assert.equal(await two.tools.deleteCookies({ all: true }), "Deleted 1 of 2 cookies: gone. Still there: kept. HttpOnly cookies are hidden from scripts, and stay.");
});

test("a cookie that the page does not show is not reported as deleted", async () => {
  const { document, tools } = page();
  assert.equal(await tools.deleteCookies({ name: "session" }), "Nothing was deleted: the page's scripts see no cookie named session. HttpOnly cookies are hidden from scripts, and stay.");
  assert.equal(names(document).length, COOKIES.length);
  assert.equal(await page([]).tools.deleteCookies({ all: true }), "Nothing was deleted: the page's scripts see no cookie. HttpOnly cookies are hidden from scripts, and stay.");
});
