// jobs.js — what the agents are doing in Safari right now, in words a person can read.
//
// A small record in memory: one entry per session and one per page a session holds. The wrapper around
// every tool feeds it (control.js), and the toolbar popup, the app and the command line read it as one
// status object.
//
// The status leaves this process and ends up on a screen, so it carries host names only: never an
// address, a page title, a receipt, a session id, a profile name or a token. The words an agent writes
// about its work pass plainWords() first, for the same reason.
//
// Bookkeeping only, with an injected clock: every rule here is tested without Safari.

import { AsyncLocalStorage } from "node:async_hooks";
import { randomBytes } from "node:crypto";

export const WORKING_MS = 60 * 1000; // a call this recent means the agent is working
export const QUIET_MS = 10 * 60 * 1000; // a page nobody touched for this long is left behind
export const FORGET_MS = 24 * 60 * 60 * 1000; // a session silent for this long is forgotten
export const ASK_MS = 30 * 60 * 1000; // a question stays open this long after its last call
const LIST_MAX = 20;

// The tool call being run, for whatever it starts further down. Also tells a tool that another tool
// called (a step of safari_run_script) from one the agent called.
export const currentCall = new AsyncLocalStorage();

// What the current session says it is doing. Any tool with a `task` parameter may call it; outside a
// tool call it does nothing.
export function noteTask(text) {
  currentCall.getStore()?.noteTask?.(text);
}

// ---------- words ----------

// The host a person would name: no "www.", no port, http(s) only, else null. An address without a scheme
// is read the way safari_new_tab reads it, as https.
export function hostOf(value) {
  const text = String(value ?? "").trim();
  const url = /^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text
    : /^[\p{L}\p{N}.-]+(?::\d+)?(?:[/?#]|$)/u.test(text) ? `https://${text}` : "";
  try {
    const { protocol, hostname } = new URL(url);
    return protocol === "https:" || protocol === "http:" ? hostname.replace(/^www\./, "") || null : null;
  } catch {
    return null;
  }
}

// A key or an id, not a word: a long part that mixes letters and digits, or several mixed parts together.
// "release-2026-notes" and "docs.example2.com" are words by this rule; a receipt, a UUID and an API key are not.
function looksLikeKey(token) {
  const mixed = (part) => /\d/.test(part) && /[a-z]/i.test(part);
  const parts = token.split(/[^A-Za-z0-9]+/);
  return parts.some((part) => part.length >= 32 || (part.length >= 12 && mixed(part)) ||
      (part.length >= 20 && (part.match(/[a-z][A-Z]/g) || []).length >= 3)) ||
    (token.length >= 20 && parts.filter(mixed).length >= 2);
}

// Seven digits and more in a row are a phone, a card or an account. A date with its time and a sum of money are as
// long, and they are what a person has to read before they answer.
const LONG_NUMBER = /\+?\d(?:[\s()./-]?\d){6,}/g;

// Days, hours and years alone ("Dec 24 2026 19:30", "24.12 10.00-12.00", "2026-2027") are none of those: such a row has
// no group of three digits and more that is no year, and no three pairs with one sign between them, as some phones have.
const NO_HOURS = /(?<!\d)(?!(?:19|20)\d\d(?!\d))\d{3}|(?<!\d)\d\d([\s./-])\d\d\1\d\d(?!\d)/;

// A date: the day and the month in either order, or the year first, with one sign between them. In a longer row of
// the same sign it is none ("02.12.34.56.78" is a phone).
const DAY = "(?:0?[1-9]|[12]\\d|3[01])"; // or a month
const YEAR = "(?:19|20)\\d\\d";
const DATES = ["/", "\\.", "-", " "].map((sign) => new RegExp(
  `(?<!\\d|\\d${sign})(?:${DAY}${sign}${DAY}${sign}(?:${YEAR}|\\d\\d)|${YEAR}${sign}${DAY}${sign}${DAY})(?!\\d|${sign}\\d)`, "g"));

// A sum: a number with a currency beside it, as a sign, as a code, or as Hebrew shortens the shekel. Eight digits
// without a sign between them are an account, whatever stands beside them.
const CURRENCY = `(?:\\p{Sc}|(?<!\\p{L})(?:NIS|${Intl.supportedValuesOf("currency").join("|")})(?!\\p{L})|\\u05e9["\\u05f4]\\u05d7)`;
const AMOUNT = "(?:\\d{1,3}(?:[\\s.]\\d{3})+|\\d{1,7})(?:[.,]\\d{1,2})?";
const SUM = new RegExp(`${CURRENCY}\\s?${AMOUNT}(?![\\s()./-]?\\d)|(?<!\\d[\\s()./-]?)${AMOUNT}\\s?${CURRENCY}`, "gu");

function withoutLongNumbers(text) {
  // An unseen mark behind each of its digits keeps a number out of the rule. The agent's own marks are gone by then.
  const kept = [...DATES, SUM].reduce((rest, rule) => rest.replace(rule, (found) => found.replace(/\d/g, "$&\u2060")), text);
  return kept.replace(LONG_NUMBER, (row) => (NO_HOURS.test(row) ? "…" : row)).replace(/\u2060/g, "");
}

// One line, without the marks that nobody sees and that can turn a sentence around.
export const oneLine = (value) => String(value ?? "")
  .replace(/[\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g, "")
  .replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, " ") // eslint-disable-line no-control-regex
  .replace(/\s+/g, " ").trim();

// The beginning of a text that is too long. It ends with a whole word, unless there is none near its end (one long
// word, or a language that writes without spaces).
function beginning(text, max) {
  const letters = [...text];
  if (letters.length <= max) return text;
  const start = letters.slice(0, max - 1).join("");
  const whole = /^\p{P}*(?:\s|$)/u.test(letters.slice(max - 1).join(""));
  const words = whole ? start : start.slice(0, Math.max(0, start.lastIndexOf(" ")));
  return `${(words.length > start.length / 2 ? words : start).replace(/[\s,;:(–—-]+$/, "")}…`;
}

// Text an agent wrote, made fit to show: one line, addresses cut to their host, and anything that looks
// like a key, a password in a query, an e-mail address, a phone or card number, or a file path left out.
// What ends the sentence behind an address stays ("Sign in to example.com?").
export function plainWords(value, max = 80) {
  const text = withoutLongNumbers(oneLine(value)
    .replace(/\b[a-z][a-z0-9+.-]*:\/\/[^\s"'<>]*[^\s"'<>?!.,;:)\]]/gi, (url) => hostOf(url) || "…")
    .replace(/\b((?:[a-z0-9-]+\.)+[a-z]{2,})(?::\d+)?(?:[/?#][^\s"'<>]*[^\s"'<>?!.,;:)\]]|\/)/gi, "$1") // the same without a scheme
    .replace(/[^\s@,;:<>()"']+@[^\s@,;:<>()"']*[^\s@,;:<>()"'?!.]/g, "…")
    .replace(/(^|[\s("'])(?:~|\.{1,2})?\/[^\s"']*[^\s"'?!.,;:)]/g, "$1…")
    .replace(/[^\s=]+=[^\s]+/g, "…"))
    .replace(/[A-Za-z0-9_+/.=~-]+/g, (token) => (looksLikeKey(token) ? "…" : token))
    .replace(/(?:…[\s,;:]*){2,}/g, "… ").replace(/…\.(?!\S)/g, "…")
    .replace(/\s+/g, " ").trim();
  return beginning(text, max);
}

// What an agent asks of the person. The panel shows all of it, the page its beginning.
export const askWords = (what) => plainWords(what, 160);
export const pageWords = (what) => plainWords(what, 80);

// The name to show for a client: "Claude" for every one of Anthropic's, else its own name, cleaned.
export function agentName(clientName) {
  const name = plainWords(clientName, 24);
  return /^claude/i.test(name) ? "Claude" : name || null;
}

const DOING = new Map(Object.entries({
  opening: "new_tab navigate navigate_and_read go_back go_forward reload switch_tab",
  reading: `read_page read_file get_source get_url get_title get_element query_all get_computed_style extract_links extract_tables
    extract_images extract_meta list_tabs list_frames get_console console_filter network network_details get_cookies
    local_storage session_storage export_storage list_indexed_dbs get_indexed_db clipboard_read performance_metrics
    css_coverage webkit_compat check_pwa detect_forms analyze_page verify_state react_select_list_options`,
  looking: `snapshot accessibility_snapshot screenshot screenshot_element save_pdf inspect_viewport safe_area_insets
    scroll scroll_to scroll_to_element`,
  clicking: `click click_open_popup click_and_open_popup double_click right_click native_click click_and_wait
    click_and_read hover native_hover drag handle_dialog`,
  filling: `fill fill_form fill_and_submit clear_field type_text native_type native_keyboard press_key select_option
    react_select_set replace_editor upload_file paste_image`,
  waiting: "wait wait_for wait_for_new_tab ask_person",
}).flatMap(([doing, names]) => names.trim().split(/\s+/).map((name) => [name, doing])));

// The word for a tool ("safari_click") or for a command of the extension ("click"): what they share a
// name for is the same work.
export function doingOf(name) {
  return DOING.get(String(name).replace(/^safari_/, "")) || "running";
}

// These name no page of their own, so they say nothing about the page the session is on. A script with an address
// works in a page that it opens for itself.
const NO_PAGE = new Set("new_tab list_tabs doctor setup reload_extension clipboard_read clipboard_write ask_person".split(" "));
const usesNoPage = (op, url) => NO_PAGE.has(op) || (op === "run_script" && Boolean(url));

// What the server asks a page around a tool's own command. Seen for the sessions of other processes, whose
// commands arrive one by one, and not what their agent is doing.
const AROUND = new Set(["mark_tab", "get_url", "get_title"]);

// What an agent does to a page, and not only with its eyes.
const ACTS = new Set(["opening", "clicking", "filling"]);

// A page that disappears during one of these was closed by its agent.
const CLOSES = new Set(["close_tab", "run_script"]);

// These replies may name another tab than the one the call was made on.
const OPENS_ANOTHER = new Set(["new_tab", "click_open_popup", "click_and_open_popup", "wait_for_new_tab", "switch_tab"]);

// The extension's words for a receipt whose tab no longer exists or is no longer an agent's.
const TAB_IS_GONE = /Tab safety:.*(?:tab is closed|no record of that receipt|earlier browser session|to a live tab|no MCP session owns it)/s;

// ---------- the record ----------

export const shortId = (letter) => letter + randomBytes(4).toString("hex");

/**
 * @param {object} [deps]
 * @param {() => number} [deps.now]
 * @param {() => Iterable<[unknown, {url?: string, openedAt: number, sessionId?: string, receipt?: string, marker?: string}]>} [deps.openedTabs]
 *   the tabs this process opened and still tracks (_openedTabs in ownership-state.js)
 * @param {(receipt: string) => string} [deps.newest] a receipt's current name, after the renewals it went through
 * @param {(receipt: string) => string | null} [deps.addressOf] the origin a receipt is valid on
 * @param {() => string | null} [deps.browser] names the running Safari; "" while it is closed, null when unknown
 * @param {(job: { agent: string | null, task: string | null, host: string | null, answered: boolean, tookMs: number }) => void} [deps.ended]
 *   told of every page its agent was done with
 * @param {(ask: { receipt: string, sessionId: string, agent?: string | null }) => void} [deps.askOver]
 *   told of a question that nobody answered and nobody waits for any more
 */
export function createJobs({
  now = Date.now,
  openedTabs = () => [],
  newest = (receipt) => String(receipt || ""),
  addressOf = () => null,
  browser = () => null,
  ended = () => {},
  askOver = () => {},
} = {}) {
  const sessions = new Map(); // session key → { agent, at, workedAt, running, closing, ended, left, idleMs }
  const pages = new Map(); // id → { id, session, receipt, marker, opened, host, task, doing, since, at, seen, running, browser, answered }
  const gone = new Set(); // tabs the server still tracks although their page is closed
  const asks = new Map(); // id → { id, session, agent, receipt, what, ref, host, since, at, waiting, answer, seen, heard }
  let done = [];

  function sessionOf(key) {
    let session = sessions.get(key);
    if (!session) sessions.set(key, session = { agent: null, at: 0, workedAt: 0, running: 0, closing: 0, ended: false, left: false, idleMs: undefined });
    return session;
  }

  function addPage(fields) {
    const page = {
      id: shortId("j"), session: "", receipt: "", marker: "", opened: undefined, host: null, task: null, doing: "opening",
      since: now(), at: now(), seen: 0, running: 0, browser: "", answered: false, ...fields,
    };
    pages.set(page.id, page);
    return page;
  }

  function pageByReceipt(receipt) {
    const token = newest(receipt);
    if (!token) return null;
    for (const page of pages.values()) if (page.receipt && newest(page.receipt) === token) return page;
    return null;
  }

  // The page a call works on: the one its receipt names, else the last one its session opened.
  function pageFor(key, receipt) {
    if (receipt) return pageByReceipt(receipt);
    const mine = [...pages.values()].filter((page) => page.session === key);
    return mine.length ? mine.reduce((last, page) => (page.since >= last.since ? page : last)) : null;
  }

  // The server may track the tab of a page for longer than the page exists, and must not bring it back.
  function drop(page) {
    if (page.opened !== undefined) gone.add(page.opened);
    return pages.delete(page.id);
  }

  // A page that is done with: closed by its agent, by its session's end, by the tab limit or by the person. Only
  // the first two mean that the agent is done with what it did there.
  function finish(page, byAgent = isDone(page.session)) {
    if (!drop(page)) return;
    for (const ask of asks.values()) if (sameTarget(ask, page)) settle(ask, "closed");
    done = [{ task: page.task, host: page.host, at: now() }, ...done].slice(0, LIST_MAX);
    if (byAgent) ended({ agent: agentOf(page.session), task: page.task, host: page.host, answered: page.answered, tookMs: now() - page.since });
  }

  function isDone(key) {
    const session = sessions.get(key);
    return Boolean(session && (session.closing > 0 || (session.ended && !session.left)));
  }

  // Follows the tabs the server tracks. The server is told of every opening and closing in one place
  // already, so this looks there instead of asking each of those callers to report twice.
  function sync() {
    const opened = new Map(openedTabs());
    for (const key of gone) if (!opened.has(key)) gone.delete(key);
    for (const [key, info] of opened) {
      if (gone.has(key)) continue;
      const known = [...pages.values()].find((page) => page.opened === key) || pageByReceipt(info.receipt);
      if (known) { known.opened = key; continue; }
      addPage({
        opened: key, session: info.sessionId || "", receipt: info.receipt || "", marker: info.marker || "",
        host: hostOf(addressOf(info.receipt) || info.url), since: info.openedAt, at: info.openedAt,
      });
    }
    for (const page of [...pages.values()]) {
      if (page.opened === undefined || opened.has(page.opened)) continue;
      page.opened = undefined;
      finish(page);
    }
  }

  function prune() {
    const t = now();
    const here = browser();
    for (const page of [...pages.values()]) {
      // Safari was restarted: its pages went with it, and nobody finished them.
      if (here && page.browser && page.browser !== here) drop(page);
      else if (here && !page.browser) page.browser = here;
    }
    for (const [key, session] of sessions) {
      if (session.running) continue;
      const silent = t - session.at > FORGET_MS;
      if (silent) for (const page of [...pages.values()]) if (page.session === key) drop(page);
      if (silent || (session.ended && ![...pages.values()].some((page) => page.session === key))) sessions.delete(key);
    }
    for (const ask of [...asks.values()]) if (!ask.waiting && t - ask.at >= ASK_MS) dropAsk(ask);
  }

  // ---------- calls ----------

  /**
   * A call begins. `counts` is false for a call that does no work in Safari: one the pause refused, or a
   * tool such as safari_doctor. It still shows that its session is alive.
   */
  function begin({ session: key, agent, name, receipt = "", url, task, idleMs = undefined, counts = true }) {
    const session = sessionOf(key);
    const t = now();
    const op = String(name).replace(/^safari_/, "");
    session.at = t;
    session.ended = false;
    if (agent) session.agent = agent;
    if (idleMs !== undefined) session.idleMs = idleMs;
    sync();
    const call = { session: key, agent: session.agent, op, receipt, counts, task: null, page: counts && !usesNoPage(op, url) ? pageFor(key, receipt) : null, over: false };
    if (counts) { session.running++; session.workedAt = t; }
    if (CLOSES.has(op)) session.closing++;
    if (call.page) {
      const page = call.page;
      // A receipt is a capability: whoever uses it now holds the page, also after a reconnect gave the
      // same agent a new session.
      page.session = key;
      page.running++;
      page.at = t;
      if (!AROUND.has(op)) page.doing = doingOf(op);
      if (url && doingOf(op) === "opening") {
        call.from = page.host;
        page.host = hostOf(url) || page.host;
      }
      // The agent acts in the page again, so it no longer waits for the person there. It may have seen for itself
      // that the thing is done, and nobody pressed the button.
      if (ACTS.has(page.doing)) for (const ask of [...asks.values()]) if (!ask.waiting && sameTarget(ask, page)) dropAsk(ask);
    }
    if (task) noteCallTask(call, task);
    return call;
  }

  function noteCallTask(call, text) {
    call.task = plainWords(text) || null;
    if (call.page && call.task) call.page.task = call.task;
  }

  /**
   * The call ended. `receipt` is the one its reply carries (a tab it opened, or a renewed receipt),
   * `url` the page it reports, and `error` why it failed.
   */
  function end(call, facts = {}) {
    if (call.over) return;
    call.over = true;
    const session = sessionOf(call.session);
    noteEnd(call, session, facts);
    if (CLOSES.has(call.op)) session.closing = Math.max(0, session.closing - 1);
  }

  function noteEnd(call, session, { receipt = "", url = "", error = "" }) {
    const t = now();
    session.at = t;
    if (call.counts) { session.running = Math.max(0, session.running - 1); session.workedAt = t; }
    const before = new Set(pages.keys());
    sync();
    const target = call.page && pages.get(call.page.id);
    if (target) { target.running = Math.max(0, target.running - 1); target.at = t; }
    if (error) {
      // It did not arrive, or was not let in: the page is where its receipt says, else where it was.
      if (target && call.from !== undefined) target.host = hostOf(addressOf(target.receipt)) || call.from;
      // The extension forgets a receipt when its tab closes, whoever closed it.
      const closed = TAB_IS_GONE.test(error) && pageByReceipt(call.receipt);
      if (closed) finish(closed);
      return;
    }
    const named = receipt || call.receipt;
    if (call.op === "close_tab") {
      const closed = pageFor(call.session, named);
      if (closed && closed.opened === undefined) finish(closed);
      return;
    }
    let page = pageByReceipt(named);
    // Another process renews the receipts of its own tabs, and only its replies tell what the new one is.
    if (!page && receipt && !OPENS_ANOTHER.has(call.op)) {
      page = pageByReceipt(call.receipt);
      if (page) page.receipt = receipt;
    }
    // The server lost its list in a restart and the agent did not: a receipt that just worked names a page
    // this session holds.
    if (!page && call.counts && newest(named) && call.op !== "list_tabs") {
      page = addPage({ session: call.session, receipt: named, doing: doingOf(call.op) });
    }
    if (page) page.host = hostOf(addressOf(page.receipt)) || hostOf(url) || page.host;
    if (!call.task) return;
    if (page && (call.op === "new_tab" || page === target)) page.task = call.task;
    // Pages a script opened along the way belong to what the script said it does.
    for (const opened of pages.values()) {
      if (!before.has(opened.id) && opened.session === call.session && !opened.task) opened.task = call.task;
    }
  }

  function sessionEnded(key) {
    const session = sessions.get(key);
    if (session) {
      // After a long silence its pages were left behind, and nothing in them is finished by this.
      if (!session.ended) session.left = now() - session.at >= QUIET_MS;
      session.ended = true;
      session.running = session.closing = 0;
    }
    for (const ask of [...asks.values()]) {
      if (ask.session !== key) continue;
      settle(ask, "closed");
      if (!ask.elsewhere) askOver({ receipt: ask.receipt, sessionId: key, agent: ask.agent }); // its page may stay open
    }
    sync();
    prune();
  }

  // ---------- questions for the person ----------

  const sameTarget = (ask, page) => (ask.receipt ? newest(ask.receipt) === newest(page.receipt) : false);

  // One question per page (per session for a call without a receipt). Asked again, it is the same question.
  // `elsewhere`: another process shows it and hears the answer, so this one only knows that it is open.
  function ask({ session, receipt = "", what, ref = "", agent = agentOf(session), elsewhere = false }) {
    prune();
    const token = newest(receipt);
    let entry = [...asks.values()].find((one) => (token ? newest(one.receipt) === token : !one.receipt && one.session === session));
    const page = token ? pageByReceipt(token) : null;
    if (!entry) {
      entry = {
        id: shortId("a"), session, agent, receipt: token, what: "", ref: "", host: null, since: now(), at: now(), waiting: 0,
        answer: "", seen: false, heard: new Set(),
      };
      asks.set(entry.id, entry);
    }
    entry.at = now();
    // Whoever asked last waits for it: after a reconnect the same agent has a new session, and the old one ends later.
    entry.session = session;
    entry.agent = agent;
    entry.elsewhere = elsewhere;
    entry.what = askWords(what) || entry.what || "Something only you can do";
    entry.ref = ref || entry.ref;
    entry.host = page?.host || hostOf(addressOf(token)) || entry.host;
    return entry;
  }

  const openAsk = (session, receipt = "") => {
    const token = newest(receipt);
    return [...asks.values()].find((one) => (token ? newest(one.receipt) === token : !one.receipt && one.session === session)) || null;
  };

  // Ends a question. Whoever waits for it hears at once; an answer that nobody waited for is kept until the
  // agent asks again.
  function settle(entry, answer) {
    if (entry.answer) return;
    entry.answer = answer;
    if (answer === "closed") asks.delete(entry.id);
    for (const hear of [...entry.heard]) hear(answer);
  }

  function dropAsk(entry) {
    asks.delete(entry.id);
    if (!entry.answer && !entry.elsewhere) askOver({ receipt: entry.receipt, sessionId: entry.session });
  }

  function answer(id) {
    const entry = asks.get(id);
    if (!entry || entry.answer) return false;
    entry.at = now();
    // They wait for what comes of it now, so they are told when the agent is done there (notices.js).
    const page = pageFor(entry.session, entry.receipt);
    if (page) page.answered = true;
    settle(entry, "done");
    return true;
  }

  function collect(entry) {
    asks.delete(entry.id);
  }

  // ---------- what a person sees ----------

  const lastCall = (page) => Math.max(page.at, sessions.get(page.session)?.at || 0);
  const busy = (page) => page.running > 0;
  const inUse = (page) => busy(page) || (now() - page.at < WORKING_MS && !sessions.get(page.session)?.ended);
  // Left behind: the session that held it has ended or fell silent. A page its agent merely has not touched
  // is idle, not left: the agent may come back to it in the next call.
  const isLeft = (page, t) => {
    const session = sessions.get(page.session);
    if (busy(page) || session?.running) return false;
    return !session || session.ended || t - lastCall(page) >= QUIET_MS;
  };

  function visiblePages() {
    prune();
    if (browser() === "") return []; // Safari is closed
    return [...pages.values()].sort((a, b) => (busy(b) ? 1 : 0) - (busy(a) ? 1 : 0) || b.at - a.at);
  }

  function agentOf(session) {
    return sessions.get(session)?.agent ?? null;
  }

  // The questions of this process that nobody answered yet, oldest first.
  const openAsks = () => [...asks.values()].filter((entry) => !entry.answer && !entry.elsewhere).sort((a, b) => a.since - b.since);

  // When the first question runs out that no call waits for right now, or Infinity.
  const asksEndAt = () => Math.min(Infinity, ...[...asks.values()].filter((entry) => !entry.waiting).map((entry) => entry.at + ASK_MS));

  function status({ rev = 0, paused = null, trouble = null, held = 0 } = {}) {
    const t = now();
    sync();
    const shown = visiblePages();
    const left = shown.filter((page) => isLeft(page, t));
    const open = openAsks();
    const working = [...sessions.values()].some((session) => session.running > 0 || (!session.ended && session.workedAt && t - session.workedAt < WORKING_MS));
    const names = new Set([...sessions.values()].map((session) => session.agent));
    return {
      v: 1,
      rev,
      // Stopped comes first: whoever pressed Stop looks for exactly that, and nothing of the rest needs them until they
      // let the agents go on.
      state: paused ? "paused" : open.length ? "waiting" : trouble ? "trouble" : working ? "working" : left.length ? "left" : "resting",
      agent: names.size === 1 ? [...names][0] : null,
      paused,
      trouble,
      asks: open.slice(0, LIST_MAX).map(({ id, what, host, since }) => ({ id, what, host, since })),
      // The page that was opened last comes first. By the last call it would be another one every moment while several
      // agents work, and whoever reads the list presses a row that has gone elsewhere meanwhile.
      jobs: shown.slice(0, LIST_MAX).sort((a, b) => b.since - a.since).map((page) => ({
        id: page.id, agent: agentOf(page.session), host: page.host, task: page.task,
        doing: open.some((entry) => sameTarget(entry, page)) ? "waiting" : page.doing,
        since: page.since, at: busy(page) ? t : page.at,
      })),
      left: { tabs: left.length, hosts: [...new Set(left.map((page) => page.host).filter(Boolean))].slice(0, LIST_MAX) },
      held,
      done: done.map((entry) => ({ ...entry })),
      tabs: { open: shown.length, idle: shown.filter((page) => !busy(page) && (isLeft(page, t) || t - page.at >= QUIET_MS)).length },
      sessions: sessions.size,
    };
  }

  // When the status changes by itself, with no call: a minute after the last call, ten minutes after a page
  // was last used, half an hour after a question. Infinity when nothing is due.
  function nextChangeAt() {
    const t = now();
    const times = [];
    for (const session of sessions.values()) if (session.workedAt) times.push(session.workedAt + WORKING_MS);
    for (const page of pages.values()) times.push(page.at + QUIET_MS, lastCall(page) + QUIET_MS);
    times.push(asksEndAt());
    return Math.min(Infinity, ...times.filter((time) => time > t));
  }

  // ---------- pages to close ----------

  const asked = (page) => [...asks.values()].some((entry) => sameTarget(entry, page));
  const describe = (page) => ({ id: page.id, receipt: newest(page.receipt), marker: page.marker, sessionId: page.session, opened: page.opened });

  // The pages nobody uses: held by a receipt, silent for as long as their own server allows, and with no
  // question open about them. `floor` is the end of the last pause: nobody could use a page during it.
  function unused({ idleMs, floor = 0 }) {
    const t = now();
    sync();
    prune();
    const due = [];
    let next = Infinity;
    for (const page of pages.values()) {
      const allowed = sessions.get(page.session)?.idleMs ?? idleMs;
      if (!page.receipt || !(allowed > 0) || busy(page) || sessions.get(page.session)?.running) continue;
      const at = Math.max(lastCall(page), page.seen, floor) + allowed;
      if (at <= t && !asked(page)) due.push(describe(page));
      else next = Math.min(next, at > t ? at : t + 60_000); // one with an open question is looked at again in a minute
    }
    return { due, next };
  }

  return {
    begin, end, noteTask: noteCallTask, sessionEnded, status, nextChangeAt, asksEndAt, unused, agentOf,
    ask, openAsk, openAsks, answer, collect,
    // Whether a session has a question that is open, or answered while no call waited for it.
    hasAsk: (key) => [...asks.values()].some((entry) => entry.session === key),
    // What the status calls the page that a call works on.
    jobOf: (session, receipt) => pageFor(session, receipt)?.id,
    // The question nobody answered yet about one page, or null.
    askAbout: (receipt) => openAsks().find((entry) => sameTarget(entry, { receipt })) || null,
    // Whether a question is open about a tab the server tracks, by its key in openedTabs(), wherever it is shown. One
    // that was asked without a receipt is about the page its session opened last.
    asking(key) {
      sync();
      prune();
      return [...asks.values()].some((entry) => !entry.answer && pageFor(entry.session, entry.receipt)?.opened === key);
    },
    // The session that works in a page now, which need not be the one that opened it. "" once that session has ended.
    holder(receipt) {
      sync();
      const page = pageByReceipt(receipt);
      const session = page && sessions.get(page.session);
      return session && !session.ended ? page.session : "";
    },
    // Whether an agent works in that page: a call runs there, or one did in the last minute.
    inUse(receipt) {
      const page = pageByReceipt(receipt);
      return Boolean(page && inUse(page));
    },
    // The pages an agent works in, and those with a question open.
    recent() {
      const open = openAsks();
      return visiblePages().filter((page) => page.receipt && (inUse(page) || open.some((entry) => sameTarget(entry, page)))).map(describe);
    },
    // Everything open, or only what was left behind.
    pages: (which) => visiblePages().filter((page) => which === "all" || isLeft(page, now())).map(describe),
    find: (id) => {
      const page = pages.get(id);
      if (page) return describe(page);
      const entry = asks.get(id);
      return entry ? { id, receipt: newest(entry.receipt), marker: "", sessionId: entry.session, opened: undefined } : null;
    },
    // The person had the page in front of them just now, so it is not unused: its time begins anew.
    seen: (id) => { const page = pages.get(id); if (page) page.seen = now(); },
    // Closed for the person or by the server, and not because its agent was done.
    finished: (id) => { const page = pages.get(id); if (page) finish(page, false); },
    lost: (id) => { const page = pages.get(id); if (page) drop(page); },
    receiptOf: (key) => pageFor(key, "")?.receipt || "",
  };
}
