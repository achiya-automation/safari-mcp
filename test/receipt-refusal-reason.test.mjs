#!/usr/bin/env node
/**
 * A refused receipt has to say which check refused it.
 *
 * `_resolveReceiptTab` has five separate ways to refuse: the extension holds no record of
 * the token, the record is from an earlier browser session, its tab is closed, the tab
 * shows a different page that nobody owns, or the tab has left the receipt's origin. All
 * five came back as one sentence — "receipt is forged, stale, ambiguous, or not valid for
 * this origin". The server matched "not valid for this origin" and answered every one of them as
 * a tab that had moved. It renews the receipt on that refusal now (_followTab), so the four others
 * must still reach the caller as they are.
 *
 * Observed 15.9.26: a receipt minted at 09:34:38 was refused after a daemon restart at
 * 09:35:27. The tab was still open on the same page, so the advice pointed the wrong way,
 * and getReceipt was refused with the same sentence. "ambiguous" sent the investigation
 * to a second tab open at the same URL, but that cannot make a receipt ambiguous: since
 * 62644b9 a receipt resolves by its tab id and no URL is compared across tabs.
 * Two identical-URL tabs are resolved below to show it.
 *
 * Run:  node --test test/receipt-refusal-reason.test.mjs
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import "./ask-once.mjs";
import { RECEIPT_STATE } from "./receipt-state.mjs";

const background = readFileSync(new URL("../extension/background.js", import.meta.url), "utf8");
const index = readFileSync(new URL("../index.js", import.meta.url), "utf8");

const EPOCH = "e".repeat(36);
const TOKEN = "Receipt_ABCDEF1234567890abcdef";
const OTHER_TOKEN = "Receipt_ZYXWVU0987654321fedcba";
const URL_A = "https://example.com/?receipt-restart=1";
const digest = (url) => createHash("sha256").update(url).digest("hex");

function between(source, start, end) {
  const from = source.indexOf(start);
  const to = source.indexOf(end, from + start.length);
  assert.ok(from >= 0 && to > from, `could not extract ${start}`);
  return source.slice(from, to);
}

const resolveSource = between(background, "async function _resolveReceiptTab(", "\nfunction _addOwnedTab(");
const validSource = between(background, "function _isValidReceiptRecord(", "\n// Rebuild the per-session window map");
const originSource = between(background, "function _receiptOrigin(", "\nfunction _receiptTokenFromPayload(");

function record(overrides = {}) {
  return {
    token: TOKEN,
    tabId: 42,
    windowId: 7,
    browserEpoch: EPOCH,
    receiptOrigin: "https://example.com",
    identityDigest: digest(URL_A),
    issuedAt: Date.now(),
    ...overrides,
  };
}

/** The real resolver and record validator over fake tabs. */
function resolver({ records = [record()], tabs = [], owned = [] } = {}) {
  const receiptByToken = new Map(records.map((r) => [r.token, r]));
  const tokenByTabId = new Map(records.map((r) => [r.tabId, r.token]));
  const ownedIds = new Set(owned);
  return Function(
    "_receiptByToken", "_tokenByTabId", "browser", "_digestTabUrl", "_isTabOwnedByAnySession",
    "_persistOwnedTabs", "_withReceiptMutationLock", "_ensureBrowserSessionEpoch",
    `${RECEIPT_STATE}\n${validSource}\n${originSource}\n${resolveSource}\nreturn _resolveReceiptTab;`
  )(
    receiptByToken,
    tokenByTabId,
    { tabs: { query: async () => tabs } },
    async (url) => digest(url),
    (tabId) => ownedIds.has(tabId),
    async () => {},
    (operation) => operation(),
    async () => EPOCH
  );
}

/** What the server does with a refusal: the real code, over a bridge that renews every receipt it is asked to. */
function follower() {
  const asked = [];
  const aliases = new Map();
  const followTab = Function(
    "sessionCtx", "sendToExtension", "_receiptToken", "_aliasReceipt", "_receiptOrigins", "_sanitizeTabResult",
    "_getActiveReceipt", "_noOwnershipCheck", "_closedTabs", "SESSION_ID", "currentSessionId",
    `${between(index, "// ========== A TAB THAT MOVED ON", "\n// Try the profile-verified extension first.")}\nreturn _followTab;`
  )(
    { getStore: () => undefined },
    async (type) => { asked.push(type); return { receipt: OTHER_TOKEN, safeUrl: "https://other.example/" }; },
    (receipt) => aliases.get(receipt) || receipt, (from, to) => { aliases.set(from, to); }, new Map(), (value) => value,
    () => "", new Set(["read_page"]), new Map(), "S", () => "c"
  );
  return { followTab, asked };
}

async function refusal(promise) {
  try {
    await promise;
  } catch (error) {
    return error.message;
  }
  assert.fail("the receipt was expected to be refused");
}

const liveTab = { id: 42, windowId: 7, url: URL_A };

const cases = {
  unknown: () => resolver({ records: [], tabs: [liveTab] })(TOKEN),
  earlierSession: () => resolver({ records: [record({ browserEpoch: "f".repeat(36) })], tabs: [liveTab] })(TOKEN),
  tabClosed: () => resolver({ tabs: [{ ...liveTab, id: 43 }] })(TOKEN),
  differentPage: () => resolver({ tabs: [{ ...liveTab, url: "https://example.com/elsewhere" }] })(TOKEN),
  otherOrigin: () => resolver({ tabs: [{ ...liveTab, url: "https://other.example/" }], owned: [42] })(TOKEN),
};

test("each refusal names the check that failed", async () => {
  assert.match(await refusal(cases.unknown()), /no record of that receipt/);
  assert.match(await refusal(cases.earlierSession()), /earlier browser session/);
  assert.match(await refusal(cases.tabClosed()), /tab is closed/);
  assert.match(await refusal(cases.differentPage()), /different page/);
  assert.match(await refusal(cases.otherOrigin()), /not valid for this origin/);
});

test("the server renews a receipt only when its tab left the receipt's site, and passes every other refusal on", async () => {
  for (const [name, run] of Object.entries(cases)) {
    const message = await refusal(run());
    assert.match(message, /^Tab safety: /, `${name}: the server must keep treating it as a safety refusal`);
    assert.doesNotMatch(message, /ambiguous/, `${name}: no refusal path compares URLs, so none is ambiguous`);
    assert.ok(!message.includes(TOKEN), `${name}: a refusal must not echo the bearer receipt`);

    const { followTab, asked } = follower();
    const said = await followTab("read_page", TOKEN, new Error(message)).catch((error) => error.message);
    if (name === "otherOrigin") {
      assert.deepEqual([said, asked], [OTHER_TOKEN, ["get_tab_receipt"]], "a read goes on with the renewed receipt");
    } else {
      assert.deepEqual([said, asked], [message, []], `${name}: refused as it is, and nothing is renewed`);
    }
  }
});

test("two tabs at the same URL each resolve to their own receipt", async () => {
  const twin = { id: 43, windowId: 7, url: URL_A };
  const resolve = resolver({
    records: [record(), record({ token: OTHER_TOKEN, tabId: 43 })],
    tabs: [liveTab, twin],
  });
  assert.equal((await resolve(TOKEN)).id, 42);
  assert.equal((await resolve(OTHER_TOKEN)).id, 43);
});

test("getReceipt may still follow its tab across an origin change", async () => {
  const resolve = resolver({ tabs: [{ ...liveTab, url: "https://other.example/" }], owned: [42] });
  assert.equal((await resolve(TOKEN, { allowOriginChange: true })).id, 42);
});

test("the command path no longer replaces the named refusal with one combined sentence", () => {
  assert.ok(!background.includes("forged, stale, ambiguous"), "the combined refusal sentence is gone");
  const preflight = between(background, "async function handleCommand(", "// ========== TAB OWNERSHIP GUARD");
  assert.ok(
    preflight.indexOf("await _resolveReceiptTab(suppliedReceipt") < preflight.indexOf("receiptResolved = true"),
    "a receipt is trusted only after the resolver returned its tab"
  );
});
