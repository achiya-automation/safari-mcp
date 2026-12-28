import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import vm from "node:vm";

const index = readFileSync(new URL("../index.js", import.meta.url), "utf8");
const code = index.slice(index.indexOf("function _chipTemp()"), index.indexOf("function sendToExtension("));
const dir = mkdtempSync(join(tmpdir(), "thermal-gate-"));

function gate(file, { max = 80, waitMs = 1500, paused = () => {} } = {}) {
  const ctx = {
    readFileSync, Date, setTimeout, console: { error() {} }, _endIfPaused: paused,
    _THERMAL_FILE: file, _THERMAL_MAX: max, _THERMAL_WAIT_MS: waitMs, _THERMAL_FREE: new Set(["close_tab", "list_tabs"]),
  };
  vm.createContext(ctx);
  vm.runInContext(`${code}\nthis.gate = _thermalGate;`, ctx);
  return ctx.gate;
}

function reading(name, temp, ageSeconds = 0) {
  const file = join(dir, name);
  writeFileSync(file, JSON.stringify({ _t: temp, _ts: Date.now() / 1000 - ageSeconds }));
  return file;
}

async function elapsed(fn) {
  const t0 = Date.now();
  await fn();
  return Date.now() - t0;
}

test("a hot chip holds page work up to the wait budget", async () => {
  assert.ok(await elapsed(() => gate(reading("hot", 90))("evaluate")) >= 1400);
});

test("the time a call is held counts as time it waited, and a pause of the agents ends it", async () => {
  const call = { waited: 3000 };
  await gate(reading("hot3", 90), { waitMs: 200 })("evaluate", call);
  assert.ok(call.waited >= 3200, `the call has waited ${call.waited} ms`);
  const paused = () => { throw new Error("PAUSED_BY_USER"); };
  await assert.rejects(gate(reading("hot4", 90), { waitMs: 60000, paused })("evaluate"), /PAUSED_BY_USER/);
});

test("closing or listing tabs never waits, even on a hot chip", async () => {
  const hot = gate(reading("hot2", 95));
  assert.ok(await elapsed(() => hot("close_tab")) < 200);
  assert.ok(await elapsed(() => hot("list_tabs")) < 200);
});

test("a cool, stale or missing reading holds nothing", async () => {
  assert.ok(await elapsed(() => gate(reading("cool", 70))("navigate")) < 200);
  assert.ok(await elapsed(() => gate(reading("stale", 95, 60))("navigate")) < 200);
  assert.ok(await elapsed(() => gate(join(dir, "missing"))("navigate")) < 200);
  assert.ok(await elapsed(() => gate("")("navigate")) < 200);
});

test("every extension command passes the gate unless it is exempt", () => {
  const send = index.slice(index.indexOf("function sendToExtension("), index.indexOf("function _sendToExtension("));
  assert.match(send, /const send = type === "wait_for" \? _sendWait : _sendToExtension;/);
  assert.match(send, /_thermalGate\(type, call\)\.then\(\(\) => send\(type, payload, timeoutMs, call\)\)/);
});
