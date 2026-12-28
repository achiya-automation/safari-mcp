// POST /cli: the way in for the command line (client.js). It sits beside /proxy-command on the bridge's port, behind the same
// private token, so it is there whether agents reach this server over stdio or over HTTP.
//
// A command is one call of the steps that safari_run_script runs (batch.js): the same tools under the same rules. Only what
// comes back differs. An agent gets a reply in words. A shell gets facts, because it prints one line about the tab, keeps a
// short name for it, and ends with a number.
import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { runSteps } from "./batch.js";

const MINUTE = 60_000;
// A caller is a shell, a script or an agent, and nobody says when it is gone. The tabs of one that has been silent this long
// close. When they cannot (the extension is asleep, the person paused the agents), it is tried again after a while.
const SILENT_MS = 30 * MINUTE;
const AGAIN_MS = 5 * MINUTE;

const CALL = z.object({
  v: z.literal(1),
  caller: z.string().regex(/^[0-9a-f]{16}$/),
  agent: z.string().max(80).optional(),
  known: z.array(z.string()).max(500).default([]), // the receipts the caller holds
  url: z.string().optional(),
  receipt: z.string().optional(),
  steps: z.array(z.object({ do: z.string().optional() }).passthrough()).default([]),
  keepOpen: z.boolean().optional(),
  return: z.enum(["reads", "all", "bare"]).optional(),
  timeout: z.coerce.number().optional(),
  task: z.string().optional(),
  page: z.boolean().optional(), // it shows the address and the title of the tab
}).strict();

// ---------- what stopped a command ----------

const CODES = new Set([
  "USAGE", "BUSY", "ASLEEP", "TAB", "MISS", "TIMEOUT", "THREW", "SYNTAX", "CSP", "MAYBE_RAN", "SCRIPT_RUNNING", "PAUSED_BY_USER", "BLOCKED",
  "SITE_ACCESS", "PAGE_NOT_OPENED", "NO_ANSWER_YET", "NO_PAGE",
]);
// Where an error has none of these, its words say which it is. FAILED is everything else.
const BY_ITS_WORDS = [
  [/^(?:Tab safety: )?PAUSED_BY_USER\b.*\balready started\b/m, "PAUSED_BY_USER", "maybe"],
  [/^(?:Tab safety: )?PAUSED_BY_USER\b/m, "PAUSED_BY_USER", "no"],
  [/\bExtension (?:timeout|disconnected)\b/, "MAYBE_RAN", "maybe"],
  [/\bextension (?:is )?not connected\b/i, "ASLEEP", "no"],
  [/\brefused every JavaScript injection strategy\b/, "CSP", "no"],
  [/\bTab safety:/, "TAB", "no"],
];

function reasonOf({ code, ran, why, error }) {
  if (CODES.has(code)) return { code, ran: ran || "maybe" };
  if (error?.dispatched === false) return { code: "ASLEEP", ran: "no" };
  const [, known = "FAILED", did = "maybe"] = BY_ITS_WORDS.find(([words]) => words.test(why)) || [];
  return { code: known, ran: did };
}

const TAB_IS_GONE = /the receipt's tab is closed|no record of that receipt/;

// The server's messages name the tools of an agent. These are the commands that do the same. Where the person has to add a tool
// to a setting, it keeps its name.
const COMMANDS = {
  safari_doctor: "doctor", safari_new_tab: "open", safari_close_tab: "close", safari_read_page: "read", safari_snapshot: "see",
  safari_wait_for: "wait", safari_list_tabs: "tabs", safari_screenshot: "shot", safari_navigate: "go", safari_evaluate: "run",
  safari_setup: "setup",
};
const inShell = (text) => text
  .replace(/^(?:⚠️ )?Tab safety: (\w)/, (_, first) => first.toUpperCase())
  .replace(/\bsafari_snapshot find\b/g, "safari-mcp see --find")
  .replace(/\bsafari_\w+\b(?!, which the person at this Mac did not give)/g, (tool) => (COMMANDS[tool] ? `safari-mcp ${COMMANDS[tool]}` : tool))
  .replaceAll('{do:"help"}', "safari-mcp tools")
  .replace("`timeout` gives a call", "--timeout gives a command")
  .replace("Your receipt works again; repeat the call", "Its name still works; repeat the command")
  .replace("Your receipt works again; look at the page before you repeat the call", "Its name still works; look at the page before you repeat the command")
  .replace("its receipt still works", "its name still works");

// ---------- what a command was given ----------

// These answer with a page: { title, url, text, part }. A shell wants its text, and has the rest in the line about the tab.
const READS_A_PAGE = new Set(["safari_read_page", "safari_navigate_and_read", "safari_click_and_read"]);
const partNote = (part) => part.replace(/safari_read_page offset=(\d+)/, "--offset $1");

function pageText(text) {
  let page;
  try { page = JSON.parse(text); } catch { page = null; }
  if (typeof page?.text === "string") return { text: page.text, part: page.part };
  const [whole, part] = text.match(/\n\[(characters \d+-\d+ of .*)\]$/) || []; // one element's text is not JSON
  return whole ? { text: text.slice(0, -whole.length), part } : { text };
}

/** What the steps were asked for, as texts and pictures in their order, and what there is to say about it. */
function answerOf(said) {
  const answer = [];
  const notes = [];
  for (const { block, from, aside } of said) {
    if (block.type === "image") answer.push({ picture: block.data });
    else if (aside) notes.push(block.text);
    else if (READS_A_PAGE.has(from)) {
      const { text, part } = pageText(block.text);
      answer.push({ text });
      if (part) notes.push(`These are ${partNote(part)}.`);
    } else if (from === "safari_doctor") {
      answer.push({ text: inShell(block.text) }); // the server's own words, not a page's
    } else answer.push({ text: from === "safari_help" ? block.text.replaceAll('{do:"help"}', "safari-mcp tools") : block.text });
  }
  return { answer, notes };
}

// ---------- the door ----------

const bodyOf = (req, most) => new Promise((resolve, reject) => {
  let body = "";
  req.setEncoding("utf8");
  req.on("data", (chunk) => { if (body.length <= most) body += chunk; });
  req.on("end", () => (body.length > most ? reject(new Error("too large")) : resolve(body)));
  req.on("error", reject);
});

/**
 * What the server lends to the command line:
 *   authorized   whether a request carries the private token
 *   maxBody      the longest request, in characters
 *   context      the AsyncLocalStorage that says which session a call belongs to; the agent's name and what the command is for
 *                go along in it, because each of its steps is a call of its own
 *   wall         what keeps a call out of the sites that the person has listed; it goes along in that context, too
 *   hostFor      the server's side of the steps (host.js), for a call that can be taken back by a signal
 *   tabsOf       the open tabs of a session, oldest first: [key, { receipt, url }]
 *   asks         whether a session has asked the person something that is not over yet
 *   forget       drops a tab from that list which the person has closed
 *   fresh        the newest name of a receipt
 *   howItClosed  how a tab that this server closed came to be closed, or ""
 *   safeUrl      an address without what may be a secret in it
 *   endSession   closes a session's tabs, for a reason, and says whether they are all closed
 */
export function createCommandLine({ authorized, maxBody, context, wall, hostFor, tabsOf, asks, forget, fresh, howItClosed, safeUrl, endSession }) {
  const callers = new Map(); // session → { running, due, ending }
  let sweep = null;

  const tabsNow = (session) => tabsOf(session).map(([key, { receipt, url }]) => ({
    id: createHash("sha256").update(String(key)).digest("hex").slice(0, 12), // the same for as long as the tab is open
    receipt: fresh(receipt),
    url: safeUrl(url),
  }));

  function end(session, caller) {
    caller.ending = endSession(session, "the command line that opened it had been silent for half an hour")
      .then((closed) => {
        if (closed && !caller.running) callers.delete(session);
        else caller.due = Date.now() + AGAIN_MS;
      })
      .finally(() => { caller.ending = null; });
    return caller.ending;
  }

  function sweepSilent() {
    for (const [session, caller] of callers) {
      if (!caller.running && !caller.ending && Date.now() >= caller.due) void end(session, caller);
    }
    if (callers.size) return;
    clearInterval(sweep);
    sweep = null;
  }

  /** Runs `work` in the session of a caller, which counts as silent from its end. */
  async function asCaller(session, { agent, task, signal }, work) {
    const caller = callers.get(session) || { running: 0, due: 0, ending: null };
    callers.set(session, caller);
    caller.running++;
    if (!sweep) {
      sweep = setInterval(sweepSilent, MINUTE);
      sweep.unref();
    }
    try {
      await caller.ending;
      return await context.run({ sessionId: session, agent, task, wall, signal }, work);
    } finally {
      caller.running--;
      caller.due = Date.now() + SILENT_MS;
      if (!caller.running && !tabsOf(session).length && !asks(session)) await end(session, caller); // nothing is left to keep for it
    }
  }

  async function run({ caller, agent, known, v: _v, ...call }, signal) {
    const session = `cli:${caller}`;
    const lost = []; // tabs that turned out to be closed
    const reply = await asCaller(session, { agent, task: call.task, signal }, async () => {
      if (!call.url && !call.steps.length) return { ok: true, answer: [], notes: [] }; // it only brings its names in step
      let outcome;
      try {
        outcome = await runSteps(call, hostFor(signal));
      } catch (error) { // nothing could begin
        return { ok: false, answer: [], notes: [], done: 0, ...reasonOf({ code: error.code, ran: error.ran, why: error.message, error }), message: inShell(error.message) };
      }
      const { failure, said, notes, done, tab, page, opened } = outcome;
      if (failure && (failure.error?.closed || TAB_IS_GONE.test(failure.why))) {
        const step = call.steps[done] || {};
        lost.push(fresh(step.receipt || step.args?.receipt || tab));
        forget(lost[0]);
      }
      const { answer, notes: asides } = answerOf(said);
      const open = tabsNow(session);
      // A tab that AppleScript opened has no receipt. It is the session's current one: the one opened just now, or the only one.
      // Where the address was to be opened and was not, the reply is about no tab, also when there is one from before.
      const at = open.find(({ receipt }) => receipt && receipt === tab) || (!tab && (opened ? opened.stays : !call.url && open.length === 1) && open.at(-1));
      const why = failure && inShell(failure.why);
      return {
        ok: !failure, answer, done,
        // That a tab had to close for the new one is told by its name (`held` below).
        notes: [...asides, ...notes.filter((note) => !note.startsWith("Tab cap ")), opened && !opened.stays && !opened.closed && "The tab could not be closed yet. It closes with the next look."].filter(Boolean).map(inShell),
        ...(page ? { page: { url: page.address, title: page.title } } : {}),
        ...(at ? { tab: at.id } : {}),
        ...(failure ? { ...reasonOf(failure), message: call.steps.length < 2 ? why : `${failure.at}${why} ${failure.rest}`.trim() } : {}),
      };
    });
    return {
      ...reply,
      tabs: tabsNow(session),
      held: known.map((was) => ({ was, now: fresh(was), closed: lost.includes(fresh(was)) ? "already" : inShell(howItClosed(fresh(was))) })),
    };
  }

  async function serve(req, res) {
    const reply = (status, body) => {
      if (res.headersSent || res.destroyed) return;
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(JSON.stringify(body));
    };
    if (!authorized(req)) return reply(403, { error: "Forbidden: invalid local token" });
    const hungUp = new AbortController(); // Ctrl-C in the shell: no further step runs
    res.on("close", () => hungUp.abort());
    let given;
    try {
      given = JSON.parse(await bodyOf(req, maxBody));
    } catch (error) {
      return /too large/.test(error.message) ? reply(413, { error: "Payload too large" }) : reply(400, { error: "Not a command" });
    }
    const checked = CALL.safeParse(given);
    if (!checked.success) {
      const [{ path, message }] = checked.error.issues;
      if (["v", "caller"].includes(String(path[0]))) return reply(400, { error: "Not a command of this version" });
      return reply(200, { ok: false, answer: [], notes: [], done: 0, code: "USAGE", ran: "no", message: `Nothing ran. ${path.length ? `"${path.join(".")}": ` : ""}${message}.` });
    }
    try {
      return reply(200, await run(checked.data, hungUp.signal));
    } catch (error) {
      return reply(200, { ok: false, answer: [], notes: [], done: 0, code: "FAILED", ran: "maybe", message: String(error?.message || error) });
    }
  }

  return {
    /** Answers a request that is for the command line, and says whether it was. */
    routes(req, res) {
      if (req.method !== "POST" || req.url !== "/cli") return false;
      void serve(req, res);
      return true;
    },
  };
}

/** Says in a small file which server holds a bridge port, so that a command can find the one that drives a Safari profile. */
export function announce(dir, { port, profile, version }) {
  try {
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, `host-${port}.json`), JSON.stringify({ port, profile, version, pid: process.pid }), { mode: 0o600 });
  } catch { /* A command then finds this server by its port. */ }
}
