// A site that the person keeps agents out of (~/.safari-mcp/blocked-hosts), shown inside a page of another site. The server
// goes by the address of the tab, so the extension has to hold this part: the whole background (extension-lab.mjs) with
// pages that hold others.
//
// Run:  node --test test/blocked-frames.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { startLab } from "./extension-lab.mjs";
import { withAnswer } from "../lane.js";

const holding = (address, ...inside) => `${address}?says=${encodeURIComponent(`This is ${new URL(address).host}.`)}` +
  inside.map((one) => `&holds=${encodeURIComponent(one)}`).join("");
const ADS = "https://ads.test/";
const BANK = holding("https://pay.bank.test/form", "about:blank", ADS);
const CHAT = holding("https://chat.test/");
// In the order Safari gives them numbers: the shop 0, the bank 1 with its two 2 and 3, a frame of the shop's own 4, the chat 5.
const SHOP = holding("https://shop.test/", BANK, "about:blank", CHAT);
const NOT_THERE = /^BLOCKED: nothing ran there\. The person at this Mac keeps agents out of bank\.test\. Do not look for another way in\./;

async function shop(t) {
  const lab = await startLab();
  t.after(() => lab.stop());
  await lab.connected();
  const tab = await lab.bridge.open("A", SHOP);
  const page = lab.safari.pages.get([...lab.safari.tabs.values()].find(({ url }) => url === SHOP).id);
  const ran = () => page.frames.map((one) => one.ran.splice(0));
  ran();
  return { ...lab, tab, ran, send: async (type, payload) => { const { result, error } = await tab.send(type, payload); return error || result; } };
}
const listed = (frames) => frames.map(({ url, error }) => (error ? "kept out" : new URL(url).host || url));

test("a listed site is not entered inside another page, nor is what it shows inside itself", async (t) => {
  const { send, ran } = await shop(t);
  const keptOut = ["other.test", "bank.test"];
  const frames = await send("list_frames", { keptOut });
  assert.deepEqual(listed(frames), ["shop.test", "kept out", "kept out", "kept out", "about:blank", "chat.test"]);
  for (const { frameId, error, ...rest } of frames.slice(1, 4)) {
    assert.match(error, NOT_THERE);
    assert.deepEqual(Object.keys(rest), ["index"], `frame ${frameId} tells something of the page`);
  }
  for (const frame of [1, 2, 3]) assert.match(await send("evaluate", { keptOut, frame, script: "document.body.innerText" }), NOT_THERE);
  assert.match(await send("evaluate", { keptOut, frame: "//pay.bank.test/", script: "document.body.innerText" }), /^No frame matched .* keeps agents out of bank\.test/);
  assert.match(await send("evaluate", { keptOut, frame: 1, world: "isolated", script: "document.body.innerText" }), NOT_THERE);
  // It was asked whose it is, beside the page, and nothing else ran in it.
  for (const calls of ran().slice(0, 3)) assert.deepEqual([...new Set(calls)], ["_whoseFrame in ISOLATED"]);

  assert.equal(await send("evaluate", { keptOut, frame: 5, script: "document.body.innerText" }), "This is chat.test.");
  assert.equal(await send("evaluate", { keptOut, frame: "//chat.test/", script: "document.body.innerText" }), "This is chat.test.");
  assert.equal(await send("evaluate", { keptOut, frame: 0, script: "document.body.innerText" }), "This is shop.test.");
});

test("without a listed site in the page everything is as it was, and no frame is asked anything", async (t) => {
  const { send, ran } = await shop(t);
  const all = ["shop.test", "pay.bank.test", "about:blank", "ads.test", "about:blank", "chat.test"];
  assert.deepEqual(listed(await send("list_frames")), all);
  assert.ok(!ran().flat().some((call) => call.startsWith("_whoseFrame")));
  assert.equal(await send("evaluate", { frame: 1, script: "document.body.innerText" }), "This is pay.bank.test.");
  // Names that only look alike, and a site under this one.
  assert.deepEqual(listed(await send("list_frames", { keptOut: ["ank.test", "www.pay.bank.test", "bank.test.evil"] })), all);
  // The list goes by the newest command: a line taken out counts at once, and so does a new one.
  assert.deepEqual(listed(await send("list_frames", { keptOut: ["ads.test"] })), all.with(3, "kept out"));
  assert.deepEqual(listed(await send("list_frames")), all);
});

test("the refusal keeps its code on the way to whoever asked", () => {
  const { code, ran } = withAnswer(new Error("BLOCKED: nothing ran there. The person at this Mac keeps agents out of bank.test."), { type: "evaluate" });
  assert.deepEqual([code, ran], ["BLOCKED", "no"]);
  assert.equal(withAnswer(new Error("The page says BLOCKED: nothing ran there"), { type: "evaluate" }).code, undefined);
});
