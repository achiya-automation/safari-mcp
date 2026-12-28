#!/usr/bin/env node
/**
 * safari_set_cookie says what the browser took.
 *
 * A browser that refuses a cookie says nothing, and the tool said "Cookie set" all the same: for a secure one on http, for
 * the domain of another site, for a name like __Host-id without what such a name asks for. Its description promised the
 * path `/` where none was given, and the cookie got the folder of the page.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { pageLab } from "./page-lab.mjs";

/** A page whose cookies are kept as Safari keeps them: jsdom takes a secure cookie on http, and any name. */
function page(url, { asOneLine = false, own = "" } = {}) {
  const lab = pageLab("<!doctype html><body></body>", ["setCookie"], { url, asOneLine });
  const real = Object.getOwnPropertyDescriptor(lab.window.Document.prototype, "cookie");
  const https = url.startsWith("https:");
  Object.defineProperty(lab.document, "cookie", {
    get: () => real.get.call(lab.document),
    set(write) {
      const has = (attribute) => new RegExp(`; ${attribute}(;|$)`, "i").test(write);
      if ((has("secure") || /^__(Secure|Host)-/.test(write)) && !(https && has("secure"))) return;
      if (/^__Host-/.test(write) && (/; domain=/.test(write) || !has("path=/"))) return;
      real.set.call(lab.document, write);
    },
  });
  if (own) lab.document.cookie = own;
  return { set: (args) => lab.tools.setCookie({ name: "theme", value: "dark", ...args }), cookies: () => lab.document.cookie };
}
const HTTPS = "https://shop.example.com/account/orders", HTTP = "http://shop.example.com/account/orders";

for (const asOneLine of [false, true]) {
  test(`what the browser took is said with its path, and only that${asOneLine ? " (through AppleScript)" : ""}`, async () => {
    for (const [url, args, says, holds] of [
      [HTTPS, {}, "Cookie set: theme, for the path /account", "theme=dark"],
      [HTTPS, { path: "/", secure: true, domain: "example.com" }, "Cookie set: theme, for the path /", "theme=dark"],
      [HTTPS, { name: "__Host-id", path: "/", secure: true }, "Cookie set: __Host-id, for the path /", "__Host-id=dark"],
      [HTTPS, { value: "a; b" }, 'Cookie set: theme, but the browser holds it as "a"', "theme=a"],
      [HTTPS, { expires: "Thu, 01 Jan 1970 00:00:00 GMT" }, "Cookie ended: theme, as its date is past", ""],
      [HTTP, { secure: true }, "Nothing was set: the browser did not take the cookie theme, because a secure one is taken only on a page with https.", ""],
      [HTTP, { name: "__Secure-id" }, "Nothing was set: the browser did not take the cookie __Secure-id, because a secure one is taken only on a page with https.", ""],
      [HTTPS, { name: "__Secure-id" }, "Nothing was set: the browser did not take the cookie __Secure-id, because a name that begins with __Secure- asks for secure:true.", ""],
      [HTTPS, { name: "__Host-id", secure: true }, "Nothing was set: the browser did not take the cookie __Host-id, because a name that begins with __Host- asks for the path / and no domain.", ""],
      [HTTPS, { domain: "other.test" }, "Nothing was set: the browser did not take the cookie theme, because other.test is neither shop.example.com nor above it.", ""],
    ]) {
      const { set, cookies } = page(url, { asOneLine });
      assert.equal(await set(args), says);
      assert.equal(cookies(), holds);
    }
  });
}

test("what was there before is no sign that the cookie was taken, and its value is not told", async () => {
  const { set, cookies } = page(HTTP, { own: "theme=their-own; path=/account" });
  const said = await set({ secure: true });
  assert.match(said, /^Nothing was set: .* with https\. The one that the page had before is still there\.$/);
  assert.equal(cookies(), "theme=their-own");
  // The same words as before show nothing.
  const twice = page(HTTP, { own: "theme=dark; path=/account" });
  assert.match(await twice.set({ secure: true }), /^Nothing was set: .* with https\. The one that the page had before is still there\.$/);
  assert.equal(await twice.set({}), "Cookie set: theme, for the path /account. The page saw this value before as well");
  assert.match(await set({ path: "/" }), /^Cookie set: theme, for the path \/\. The page sees 2 cookies of this name: another path or domain has one too$/);
});

test("a cookie for another part of the site cannot be seen from here, and the reply says so", async () => {
  const { set } = page(HTTPS);
  for (const path of ["/admin", "/acc"]) {
    assert.equal(await set({ path }), `The browser was given the cookie theme for ${path}. A page sees only what is meant for its own address, and this one is ` +
      `/account/orders, so it is not certain that the cookie was taken: safari_get_cookies on a page under ${path} shows it.`);
  }
});
