#!/usr/bin/env node
/**
 * A worker whose profile matches no running host rescanned every bridge port on each wake:
 * Safari restarts a parked worker every minute and each restart began the backoff at 3s
 * again, so every host saw three /connect attempts a minute from it, forever. The worker now
 * keeps a growing pause in storage after a third orphan scan in a row. Runs the extension's
 * own helpers against a fake storage.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";

const SOURCE = readFileSync(new URL("../extension/background.js", import.meta.url), "utf8");

function helpers() {
  const begin = SOURCE.indexOf("const _ORPHAN_UNTIL_KEY");
  const end = SOURCE.indexOf("async function connect(");
  assert.ok(begin > 0 && end > begin, "orphan helpers sit before connect()");
  const data = {};
  const browser = {
    storage: {
      local: {
        async get(key) { return { [key]: data[key] }; },
        async set(obj) { Object.assign(data, obj); },
        async remove(keys) { for (const k of [].concat(keys)) delete data[k]; },
      },
    },
  };
  const make = new Function("browser", `${SOURCE.slice(begin, end)}
    return { _orphanBackoffMs, _orphanPauseActive, _noteOrphanScan, _clearOrphanPause };`);
  return { ...make(browser), data };
}

test("the first two orphan scans keep the normal retry, so a daemon restart is not delayed", async () => {
  const h = helpers();
  const now = 1_000_000;
  assert.equal(await h._noteOrphanScan(now), 0);
  assert.equal(await h._orphanPauseActive(now + 1), false);
  assert.equal(await h._noteOrphanScan(now), 0);
  assert.equal(await h._orphanPauseActive(now + 1), false);
});

test("from the third orphan scan the pause grows 1, 2, 4 minutes and stops at 5", async () => {
  const h = helpers();
  const now = 1_000_000;
  await h._noteOrphanScan(now);
  await h._noteOrphanScan(now);
  const pauses = [];
  for (let i = 0; i < 5; i++) pauses.push(await h._noteOrphanScan(now));
  assert.deepEqual(pauses, [60000, 120000, 240000, 300000, 300000]);
  assert.equal(await h._orphanPauseActive(now + 299000), true);
  assert.equal(await h._orphanPauseActive(now + 300001), false);
});

test("the pause lives in storage, so a restarted worker keeps it, and a connection clears it", async () => {
  const h = helpers();
  const now = 1_000_000;
  for (let i = 0; i < 3; i++) await h._noteOrphanScan(now);
  assert.ok(Object.values(h.data).some((v) => v === now + 60000));
  await h._clearOrphanPause();
  assert.equal(await h._orphanPauseActive(now + 1), false);
  assert.equal(await h._noteOrphanScan(now), 0, "the streak starts over after a connection");
});

test("connect() honours the pause and only a profile refusal counts as an orphan scan", () => {
  const body = SOURCE.slice(SOURCE.indexOf("async function connect("), SOURCE.indexOf("function scheduleReconnect("));
  assert.match(body, /if \(fresh\) \{\s*await _clearOrphanPause\(\);\s*\} else if \(await _orphanPauseActive\(\)\)/);
  assert.equal((SOURCE.match(/connect\(\{ fresh: true \}\)/g) || []).length, 2, "pairing and _lookNow() look at once");
  assert.equal((SOURCE.match(/_lookNow\(\);/g) || []).length, 3, "switching on, new access to websites and the bell");
  assert.match(body, /identityRejected = true;/);
  assert.match(body, /identityRejected && !tokenRejected[\s\S]*_noteOrphanScan\(\)/);
  assert.match(body, /_clearOrphanPause\(\);/, "a successful connect clears the pause");
});
