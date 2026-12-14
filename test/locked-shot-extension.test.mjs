#!/usr/bin/env node
/**
 * On a locked screen captureVisibleTab fails, the extension answers
 * __SCREENSHOT_PERMISSION_DENIED__, and a profile session refuses the AppleScript path that
 * would let the page draw itself, so safari_screenshot and safari_screenshot_element failed
 * there. The page now draws itself through the extension's evaluate, in the tab the capture
 * was sent to (same receipt and session).
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";

const INDEX = readFileSync(new URL("../index.js", import.meta.url), "utf8");
const SAFARI = readFileSync(new URL("../safari.js", import.meta.url), "utf8");

test("domScreenshot runs every step through the evaluator it is given", () => {
  const begin = SAFARI.indexOf("export async function domScreenshot(");
  const body = SAFARI.slice(begin, SAFARI.indexOf("\n}\n", begin));
  assert.match(body, /run = runJS, runLarge = runJSLarge/);
  assert.doesNotMatch(body, /\brunJS\(|\brunJSLarge\(/, "no step bypasses the evaluator");
  assert.match(body, /await runLarge\(domShotLoaderScript/);
});

test("a profile session draws the page through the extension instead of refusing", () => {
  const begin = INDEX.indexOf("async function extensionOrFallback(");
  const body = INDEX.slice(begin, INDEX.indexOf("\n}\n", begin));
  const draw = body.indexOf("result = await options.drawInPage(sentPayload);");
  const refuse = body.indexOf('throw new Error(`Safari profile extension unavailable for "${extensionType}"; refusing AppleScript fallback`)');
  assert.ok(draw > 0 && refuse > draw, "the drawing runs before the refusal");
  assert.match(body, /_preferAppleScript && permissionDenied && options\.drawInPage/);
  assert.match(body, /permissionDenied = isPermissionDenied;/);
  assert.match(body, /sentPayload = payload;/);
});

test("both screenshot tools pass the drawing, pinned to the capture's receipt and session", () => {
  assert.match(INDEX, /\{ drawInPage: _drawInPageViaExtension\(\{ fullPage \}\) \}/);
  assert.match(INDEX, /\{ drawInPage: _drawInPageViaExtension\(\{ selector \}\) \}/);
  const helper = INDEX.slice(INDEX.indexOf("function _drawInPageViaExtension("), INDEX.indexOf('"safari_screenshot",'));
  assert.match(helper, /sent\?\.receipt \? \{ receipt: sent\.receipt \}/);
  assert.match(helper, /sendToExtension\("evaluate", \{ \.\.\.pin, script \}/);
  assert.match(helper, /safari\.domScreenshot\(\{ fullPage, selector, run, runLarge: run \}\)/);
});
