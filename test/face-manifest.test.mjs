#!/usr/bin/env node
/** The manifest: every file and text it names is there, and it asks for no more than is used. */
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { messages } from "../scripts/preview-popup.mjs";
import { manifest, read } from "./face-harness.mjs";

const file = (path) => fileURLToPath(new URL(`../extension/${path}`, import.meta.url));

test("every file and every text the manifest names is there", () => {
  const files = [
    ...manifest.background.scripts, manifest.action.default_popup, manifest.action.default_icon, ...Object.values(manifest.icons),
    ...manifest.content_scripts.flatMap((one) => one.js), `_locales/${manifest.default_locale}/messages.json`, "_locales/he/messages.json",
  ];
  for (const path of files) assert.ok(existsSync(file(path)), path);
  const names = [...JSON.stringify(manifest).matchAll(/__MSG_(\w+)__/g)].map(([, name]) => name);
  assert.ok(names.length >= 6);
  for (const lang of ["en", "he"]) {
    for (const name of names) assert.ok(messages(lang)(name), `${lang}: ${name}`);
    assert.equal(messages(lang)("app_name"), "Safari MCP", "the product has one name everywhere");
    assert.ok(messages(lang)("app_description").length <= 112, "Safari cuts a longer description");
  }
});

test("the background's scripts come in the order they need, and it still sleeps", () => {
  assert.deepEqual(manifest.background, { scripts: ["native.js", "popup/state.js", "popup/control.js", "face.js", "hand.js", "background.js"], persistent: false });
});

test("the shortcuts are few, different from each other, and written the way Safari reads them", () => {
  const keys = Object.values(manifest.commands).map((command) => command.suggested_key?.mac).filter(Boolean);
  assert.ok(keys.length <= 4, "Safari takes four suggestions from an extension");
  assert.equal(new Set(keys).size, keys.length);
  for (const key of keys) assert.match(key, /^Command\+MacCtrl\+[A-Z]$/);
  assert.equal(manifest.commands["close-idle-agent-tabs"].suggested_key, undefined, "nothing that closes pages has a key by default");
});

test("the permissions are the ones that are used", () => {
  assert.deepEqual([...manifest.permissions].sort(), ["activeTab", "alarms", "menus", "nativeMessaging", "offscreen", "scripting", "storage", "tabs"]);
});

test("the ports the client tries are the ones the extension may reach", () => {
  const [, list] = /const PORTS = \[([\d, ]+)\]/.exec(read("popup/control.js"));
  const allowed = [...manifest.content_security_policy.extension_pages.matchAll(/http:\/\/127\.0\.0\.1:(\d+)/g)].map(([, port]) => port);
  assert.deepEqual(list.split(", "), allowed);
});
