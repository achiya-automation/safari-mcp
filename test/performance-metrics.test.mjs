#!/usr/bin/env node
/**
 * safari_performance_metrics reports what Safari measures, and says of nothing else that it was 0.
 *
 * It promised memory usage and layout shifts, and Safari measures neither: the memory was always null, and
 * the shifts were 0, which is the best value there is. The largest paint, which Safari does measure, was
 * always null, because it is not on the page's timeline: only an observer is given it.
 *
 * The page's script runs here as safari.js sends it, over a page that answers as WebKit does. These answers
 * were taken from WebKit itself, on macOS 27.3.
 *
 * Run:  node --test test/performance-metrics.test.mjs
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import vm from "node:vm";

const read = (name) => readFileSync(new URL(`../${name}`, import.meta.url), "utf8");
const [source] = read("safari.js").match(/async function getPerformanceMetrics\(\) \{[\s\S]*?\n\}\n/);

const WEBKIT = ["event", "first-input", "largest-contentful-paint", "mark", "measure", "navigation", "paint", "resource"];
const TIMELINE = {
  navigation: [{
    domainLookupStart: 1, domainLookupEnd: 4, connectStart: 4, connectEnd: 9, requestStart: 9, responseStart: 59, responseEnd: 71,
    domInteractive: 120, domComplete: 300, loadEventEnd: 310,
  }],
  paint: [{ name: "first-contentful-paint", startTime: 88.4 }],
  resource: [{ initiatorType: "img", transferSize: 4096 }, { initiatorType: "img", transferSize: 2048 }, { initiatorType: "script", transferSize: 1024 }],
};
const OBSERVED = {
  "largest-contentful-paint": [{ startTime: 88.4 }, { startTime: 141.6 }],
  "layout-shift": [{ value: 0.05 }, { value: 0.4, hadRecentInput: true }, { value: 0.0211 }],
};

/** The report of a page whose browser measures `types`. */
async function report(types) {
  class PerformanceObserver {
    static supportedEntryTypes = types;
    entries = [];
    observe({ type, buffered }) { if (buffered && types.includes(type)) this.entries = [...OBSERVED[type] || []]; }
    takeRecords() { return this.entries.splice(0); }
    disconnect() { this.entries = []; }
  }
  const page = vm.createContext({ performance: { getEntriesByType: (type) => TIMELINE[type] || [] }, ...(types && { PerformanceObserver }) });
  page.window = page;
  const run = Function("runJS", `${source}; return getPerformanceMetrics;`)((js) => vm.runInContext(js, page));
  return JSON.parse(await run());
}

test("Safari's largest paint is reported, and what Safari does not measure is not called 0", async () => {
  const { webVitals, navigation, resources, ...rest } = await report(WEBKIT);
  assert.deepEqual(webVitals, { fcp: 88, lcp: 142, cls: null });
  assert.deepEqual(navigation, { dns: 3, tcp: 5, ttfb: 50, download: 12, domInteractive: 120, domComplete: 300, loadEvent: 310 });
  assert.deepEqual(resources, { total: 3, totalTransferKB: 7, byType: { img: { count: 2, sizeKB: 6 }, script: { count: 1, sizeKB: 1 } } });
  assert.deepEqual(rest, {}, "the report holds something that Safari never fills in");
});

test("where layout shifts are measured, the ones that no input explains are added up", async () => {
  assert.equal((await report([...WEBKIT, "layout-shift"])).webVitals.cls, 0.071);
});

test("a page without an observer still gets its report", async () => {
  assert.deepEqual((await report(null)).webVitals, { fcp: 88, lcp: null, cls: null });
});

test("the tool's description promises nothing that Safari does not measure", () => {
  const [, words] = read("index.js").match(/"safari_performance_metrics",\n {2}"([^"\n]*)",/);
  assert.match(words, /Safari measures neither layout shifts \(CLS\) nor memory\./);
  assert.doesNotMatch(words.replace(/Safari measures neither.*/, ""), /CLS|memory/);
});
