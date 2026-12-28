// A site that the person keeps agents out of (~/.safari-mcp/blocked-hosts), shown inside a page of another site. The server
// goes by the address of the tab, so the extension has to hold this part: the whole background (extension-lab.mjs) with
// pages that hold others.
//
// Run:  node --test test/blocked-frames.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { startLab } from "./extension-lab.mjs";
import { withAnswer } from "../src/lane.js";

const holding = (address, ...inside) => `${address}?says=${encodeURIComponent(`This is ${new URL(address).host}.`)}` +
  inside.map((one) => `&holds=${encodeURIComponent(one)}`).join("");
const ADS = "https://ads.test/";
const BANK = holding("https://pay.bank.test/form", "about:blank", ADS);
const CHAT = holding("https://chat.test/");
const HIDDEN = "https://sync.hidden.test/?hidden";
const DENIED = "https://www.vault.test/?denied";
const SEALED = holding("https://mail.test/") + "&sealed";
// In the order Safari gives them numbers: the shop 0, the bank 1 with its two 2 and 3, a frame of the shop's own 4, the chat 5,
// one that takes no room 6, one of a site that Safari keeps the extension out of 7, and a sealed one 8. Safari lets no script
// into 2, 4 and 7, and into 8 only beside its page.
const SHOP = holding("https://shop.test/", BANK, "about:blank", CHAT, HIDDEN, DENIED, SEALED);
const NOT_THERE = /^BLOCKED: nothing ran there\. The person at this Mac keeps agents out of bank\.test\. Do not look for another way in\./;

async function shop(t) {
  const lab = await startLab();
  t.after(() => lab.stop());
  await lab.connected();
  const tab = await lab.bridge.open("A", SHOP);
  const page = lab.safari.pages.get([...lab.safari.tabs.values()].find(({ url }) => url === SHOP).id);
  const ran = () => page.frames.map((one) => one.ran.splice(0));
  ran();
  return { ...lab, tab, page, ran, send: async (type, payload) => { const { result, error } = await tab.send(type, payload); return error || result; } };
}
const listed = (frames) => frames.map(({ url, error = "" }) => (error.startsWith("BLOCKED") ? "kept out" : error ? "shut" : new URL(url).host));

test("a listed site is not entered inside another page, nor is what it shows inside itself", async (t) => {
  const { send, ran } = await shop(t);
  const keptOut = ["other.test", "bank.test"];
  const frames = await send("list_frames", { keptOut });
  assert.deepEqual(listed(frames), ["shop.test", "kept out", "shut", "kept out", "shut", "chat.test", "sync.hidden.test", "shut", "mail.test"]);
  for (const { frameId, error, ...rest } of [frames[1], frames[3]]) {
    assert.match(error, NOT_THERE);
    assert.deepEqual(Object.keys(rest), ["index"], `frame ${frameId} tells something of the page`);
  }
  for (const frame of [1, 3]) assert.match(await send("evaluate", { keptOut, frame, script: "document.body.innerText" }), NOT_THERE);
  assert.match(await send("evaluate", { keptOut, frame: "//pay.bank.test/", script: "document.body.innerText" }), /^No frame matched .* keeps agents out of bank\.test/);
  assert.match(await send("evaluate", { keptOut, frame: 1, world: "isolated", script: "document.body.innerText" }), NOT_THERE);
  // It was asked whose it is, beside the page, and nothing else ran in it.
  assert.deepEqual(ran().slice(0, 3).map((calls) => [...new Set(calls)]), [["_whoseFrame in ISOLATED"], [], ["_whoseFrame in ISOLATED"]]);

  assert.equal(await send("evaluate", { keptOut, frame: 5, script: "document.body.innerText" }), "This is chat.test.");
  assert.equal(await send("evaluate", { keptOut, frame: "//chat.test/", script: "document.body.innerText" }), "This is chat.test.");
  assert.equal(await send("evaluate", { keptOut, frame: 0, script: "document.body.innerText" }), "This is shop.test.");
  assert.equal(await send("evaluate", { keptOut, frame: 8, script: "document.body.innerText" }), "This is mail.test.");
  assert.match(await send("evaluate", { keptOut: ["mail.test"], frame: 8, script: "document.body.innerText" }), /keeps agents out of mail\.test/);
  // What Safari says of one frame is told of that frame, and not of the page.
  assert.match(await send("evaluate", { frame: 7, script: "1" }), /^Failed to execute script\. Extension does not have access to this frame\.$/);
});

test("the place of a tab says that its page shows a listed site, for a picture and for real input", async (t) => {
  const { send, ran, page } = await shop(t);
  const inside = async (keptOut) => (await send("get_tab_locus", { keptOut })).inside;
  assert.equal(await inside(["other.test", "bank.test"]), "bank.test");
  assert.equal(await inside(["ads.test"]), "ads.test", "what a frame shows inside itself counts as well");
  assert.equal(await inside(["vault.test"]), "vault.test", "a frame that lets nobody ask is known by the address that its page gave it");
  for (const nothing of [["other.test"], ["hidden.test"], ["sync.hidden.test"]]) assert.equal(await inside(nothing), undefined, nothing[0]);
  ran();
  assert.equal(await inside(), undefined);
  assert.ok(!ran().flat().some((call) => call.startsWith("_whoseFrame")), "without a list no frame is asked");

  // Safari does not let the page be asked at all: that is not the same as nothing to be seen there.
  page.busy = new Promise(() => {});
  assert.equal(await inside(["bank.test"]), null);
  assert.equal(await inside(), undefined);
});

test("without a listed site in the page everything is as it was, and no frame is asked anything", async (t) => {
  const { send, ran } = await shop(t);
  // The page first and its frames as they were made, in whatever order Safari hands the answers over.
  const all = ["shop.test", "pay.bank.test", "shut", "ads.test", "shut", "chat.test", "sync.hidden.test", "shut", "mail.test"];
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
