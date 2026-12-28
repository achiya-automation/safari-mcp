#!/usr/bin/env node
// Writes one page that shows the popover in every state: Hebrew and English, light and dark, side by side.
//
//   node scripts/preview-popup.mjs [file.html]
//   qlmanage -p file.html          looks at it without opening a browser
//
// It uses the popover's own files (state.js, render.js, popup.css, _locales), so what it shows is what ships. The same
// list of states is walked by test/face-state.test.mjs. A developer tool: not in the npm package.
import { readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { JSDOM } from "jsdom";

const read = (path) => readFileSync(new URL(`../extension/${path}`, import.meta.url), "utf8");

// Wednesday, 14 January 2026, 14:20 where this runs.
export const NOW = new Date(2026, 0, 14, 14, 20).getTime();
const MINUTE = 60 * 1000;

export const LANGUAGES = ["en", "he"];

/** Looks a text up the way browser.i18n.getMessage does, "" for a missing one included. */
export function messages(lang) {
  const catalogue = JSON.parse(read(`_locales/${lang}/messages.json`));
  return (key, values = []) =>
    (catalogue[key]?.message ?? "").replace(/\$(\d)/g, (_, index) => values[index - 1] ?? "");
}

let jobs = 0;
const job = (host, doing, task = null, extra = {}) =>
  ({ id: `j${++jobs}`, agent: "Claude", host, task, doing, since: NOW - 3 * MINUTE, at: NOW - 4000, ...extra });
const ask = (id, what, host) => ({ id, what, host, since: NOW - MINUTE });

const calm = {
  v: 1, rev: 1, state: "resting", agent: "Claude", paused: null, trouble: null, asks: [], jobs: [],
  left: { tabs: 0, hosts: [] }, held: 0, done: [], tabs: { open: 0, idle: 0 }, sessions: 1,
};
const live = (changes) => ({ ...calm, ...changes });
const working = (list, changes = {}) => live({ state: "working", jobs: list, tabs: { open: list.length, idle: 0 }, ...changes });
const wrong = (code) => live({ state: "trouble", trouble: { code, since: NOW - MINUTE } });
const paused = (changes) => live({ state: "paused", paused: { by: "user", until: null, since: NOW - 5 * MINUTE }, tabs: { open: 7, idle: 7 }, ...changes });

const seven = [
  job("facebook.com", "filling"), job("mail.google.com", "reading"), job("shop.example.com", "looking", "Comparing prices"),
  job("github.com", "reading"), job("example.com", "waiting"), job("example.org", "clicking"), job("example.net", "running"),
];
const linkedin = ask("a3", "Sign in to LinkedIn", "linkedin.com");
const LONG_HOST = "a-very-long-department-name.customers.example-company.co.uk";

/** Every state a person can meet: { name, status, connection, page }. */
export const SAMPLES = [
  { name: "resting, connected for the first time", status: live({}) },
  { name: "resting, with the last thing done", status: live({ sessions: 0, done: [{ task: "Ordered a keyboard", host: "shop.example.com", at: NOW - 20 * MINUTE }] }) },
  { name: "resting between two steps", status: live({ tabs: { open: 1, idle: 0 }, done: [{ task: "Ordered a keyboard", host: "shop.example.com", at: NOW - 20 * MINUTE }] }) },
  { name: "resting, on a page an agent still holds", status: live({ tabs: { open: 1, idle: 1 } }), page: { host: "example.com", owned: true } },
  { name: "working in one page", status: working([job("facebook.com", "filling")]) },
  { name: "working in one page, with a task", status: working([job("github.com", "reading", "Checking open pull requests")]) },
  { name: "working in the page in front", status: working([job("facebook.com", "filling")]), page: { host: "www.facebook.com", owned: true } },
  { name: "working in two pages", status: working(seven.slice(0, 2)) },
  { name: "working in many pages, one of them in front", status: working(seven), page: { host: "github.com", owned: true } },
  { name: "working, with agents of different names", status: working([job("github.com", "reading"), job("example.com", "clicking", null, { agent: "Cursor" })], { agent: null }) },
  { name: "working, with pages left behind", status: working(seven.slice(0, 1), { left: { tabs: 3, hosts: ["example.com"] } }) },
  { name: "waiting for the person", status: live({ state: "waiting", asks: [linkedin], jobs: [job("linkedin.com", "waiting")] }) },
  { name: "waiting, on the page itself", status: live({ state: "waiting", asks: [linkedin], jobs: [job("linkedin.com", "waiting")] }), page: { host: "www.linkedin.com", owned: true } },
  { name: "waiting, after the page was shown", status: live({ state: "waiting", asks: [linkedin], jobs: [job("linkedin.com", "waiting"), job("github.com", "reading")] }), connection: { shown: ["a3"] } },
  { name: "waiting with three things", status: live({ state: "waiting", asks: [linkedin, ask("a4", "Enter the code from the text message", "example.com"), ask("a5", "Choose a seat", "example.org")] }) },
  { name: "stopped by the person", status: paused({ held: 3 }) },
  { name: "stopped, with nothing waiting", status: paused({}) },
  { name: "stopped for a while", status: paused({ held: 1, paused: { by: "user", until: NOW + 55 * MINUTE, since: NOW } }) },
  { name: "stopped, with agents of different names", status: paused({ agent: null, held: 1 }) },
  { name: "stopped, with a question open", status: paused({ held: 1, asks: [linkedin] }), page: { host: "www.linkedin.com", owned: true } },
  { name: "stopped, and Safari cannot be reached", status: paused({ trouble: { code: "no_extension", since: NOW - MINUTE } }) },
  { name: "stopped, where Safari asks on every site", status: paused({}), connection: { here: true, sites: false } },
  { name: "stopped by Focus", status: paused({ held: 2, paused: { by: "focus", until: null, since: NOW } }) },
  { name: "cannot reach Safari", status: wrong("no_extension") },
  { name: "cannot reach Safari: asleep", status: wrong("asleep") },
  { name: "cannot reach Safari: not connected", status: wrong("not_paired") },
  { name: "cannot reach Safari: closed", status: wrong("safari_closed") },
  { name: "cannot reach Safari: trying", status: wrong("no_extension"), connection: { repair: "trying" } },
  { name: "cannot reach Safari: tried", status: wrong("no_extension"), connection: { repair: "failed" } },
  { name: "one page left behind", status: live({ sessions: 0, state: "left", left: { tabs: 1, hosts: ["example.com"] }, tabs: { open: 1, idle: 1 } }) },
  { name: "many pages left behind", status: live({ state: "left", left: { tabs: 14, hosts: ["example.com"] }, tabs: { open: 14, idle: 14 }, done: [{ task: null, host: "github.com", at: NOW - 26 * 60 * MINUTE }] }) },
  { name: "a button did not work", status: working(seven.slice(0, 1)), connection: { failed: true } },
  { name: "Safari asks on every site", status: live({}), connection: { here: true, sites: false } },
  { name: "Safari asks on every site, while an agent works", status: working([job("github.com", "reading")]), connection: { here: true, sites: false } },
  { name: "Safari asks on every site: refused", status: live({}), connection: { here: true, sites: false, refused: true } },
  { name: "opened a moment ago", status: null, connection: { link: "moment" } },
  { name: "still connecting", status: null, connection: { link: "connecting" } },
  { name: "no agent is open", status: null, connection: { link: "none", agent: "Claude" } },
  { name: "no agent has ever connected", status: null, connection: { link: "none" } },
  { name: "waiting for the code", status: null, connection: { link: "code", auth: "unpaired" } },
  { name: "waiting for the code again", status: null, connection: { link: "code", auth: "rejected" } },
  { name: "an older version, working here", status: null, connection: { link: "old", here: true } },
  { name: "an older version, working elsewhere", status: null, connection: { link: "old" } },
  { name: "an older version, switched off", status: null, connection: { link: "old", enabled: false } },
  { name: "long names", status: working([
    job(LONG_HOST, "filling"),
    job(LONG_HOST, "reading", "Comparing the delivery times of eleven shops that sell the same mechanical key"),
    job("example.com", "reading", "\u05d1\u05d3\u05d9\u05e7\u05ea \u05de\u05d7\u05d9\u05e8\u05d9\u05dd \u05d1\u05d7\u05e0\u05d5\u05d9\u05d5\u05ea"),
  ], { agent: "A Rather Long Agent Name" }) },
  { name: "a long question", status: live({ state: "waiting", agent: "A Rather Long Agent Name", asks: [ask("a3", "Sign in to the customer portal of the insurance company, open the messages and approve the new policy document before noon", LONG_HOST)] }) },
];

/** Loads the popover's plain scripts into a window, in the order popup.html does. */
export function load(window, scripts = ["popup/state.js", "popup/render.js"]) {
  for (const path of scripts) window.eval(read(path));
  return window;
}

/** The view of one sample in one language. */
export function view(window, sample, lang, message = messages(lang)) {
  return window.FaceState.describe(sample.status, {
    lang, locale: lang === "he" ? "he-IL" : "en-US", now: NOW, page: sample.page || null,
    connection: { link: sample.status ? "live" : "moment", ...sample.connection }, message,
  });
}

// Side by side, a look is a class on the box around the popover and not a setting of this Mac.
const themed = (css) => css
  .replaceAll("@media (prefers-contrast: more) and (prefers-color-scheme: light)", ".more.light")
  .replaceAll("@media (prefers-contrast: more)", ".more")
  .replaceAll("@media (prefers-color-scheme: dark)", ".dark");

/** One page with a row for every sample and a column for every language and look: "light", "dark", "more light", "more dark". */
export function sheet({ samples = SAMPLES, languages = LANGUAGES, looks = ["light", "dark"] } = {}) {
  const { window } = load(new JSDOM("<!doctype html><title></title>", { runScripts: "outside-only" }).window);
  const { document } = window;
  const rows = samples.map((sample) => {
    const cells = languages.flatMap((lang) => looks.map((look) => {
      const box = document.createElement("div");
      box.className = `box ${look}`;
      const at = window.FaceRender.render(view(window, sample, lang), box);
      if (view(window, sample, lang).code && look.endsWith("dark")) window.FaceRender.typing(at, true); // shows the open form once
      return `<td>${box.outerHTML}</td>`;
    }));
    return `<tr><th>${sample.name}</th>${cells.join("")}</tr>`;
  });
  return `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<title>Safari MCP popover, every state</title>
<style>
${themed(read("popup/popup.css"))}
body { padding: 20px; background: #7d889b; font: 12px -apple-system, system-ui; }
table { border-spacing: 10px; }
th { max-inline-size: 110px; font-weight: 500; text-align: start; vertical-align: top; padding-block-start: 14px; color: #fff; }
td { padding: 0; vertical-align: top; }
.box { inline-size: 340px; border-radius: 12px; }
.light { color-scheme: light; background: #f4f4f4; }
.dark { color-scheme: dark; background: #1e1e1e; }
</style>
<table>
${rows.join("\n")}
</table>
</html>
`;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const file = resolve(process.argv[2] || join(tmpdir(), "safari-mcp-popover.html"));
  writeFileSync(file, sheet());
  console.log(`${SAMPLES.length} states written to ${file}`);
}
