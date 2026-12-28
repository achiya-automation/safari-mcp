// Which Safari window holds the tab the extension named, and showing that tab there, without
// running any page JavaScript from AppleScript.
//
// macOS hands real input to a WINDOW, and the window passes it to the tab that is selected in it.
// Safari's accessibility tree, too, holds only the selected tabs. So a native tool has to find the
// session's tab among Safari's windows and select it before it acts. It used to find the tab by a
// marker in the page, read with AppleScript's `do JavaScript`. Safari allows that only behind a
// switch in its hidden Developer settings, which is off on every new Mac, and there the native
// tools failed with "Tab tracking lost".
//
// The extension knows the tab by its id and says where it stands: its place in its window, how many
// tabs that window has, its address, and whether it is the selected one (get_tab_locus). AppleScript
// lists the same for each of its windows, and needs no switch for that. The two name a window by
// different ids, so the session's window is the one where everything agrees. When two windows agree,
// neither is taken: a guess would send a real click into a page of the user's. And after the tab was
// selected the extension is asked once more: only when it sees this very tab on show does anything
// go out.

import { randomUUID } from "node:crypto";
import { STARTER } from "./extension-only.js";
import { profileWindowTest } from "./injected-escape.js";

// Until the window is known nothing has changed on the screen, so the extension gets time to come
// back or to finish another call. Once the session's tab is on show in place of the user's, every
// second counts, and the wait is short.
const FIND_MS = 25000;
const CONFIRM_MS = 8000;
const CONFIRM_TRIES = 5;
const ROUNDS = 3;
const PAUSE_MS = 200;

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// An error for a tab this way could not prove. The caller may still have another proof (the marker,
// where AppleScript may run page scripts); without one it refuses with this text.
export function unproven(message) {
  return Object.assign(new Error(message), { unproven: true });
}

// An error for a tab that stayed where it is, because showing it would take away the tab the user
// looks at and the caller has another way (see show()).
export function behind() {
  return Object.assign(new Error("another tab is on show in this tab's window"), { behind: true });
}

const RETRY = "Call again: repeating is safe";
const DOCTOR = "safari_doctor says what is wrong if it stays this way";
const WHY = {
  moved: `no Safari window shows this session's tab where the extension sees it, as when tabs open, close or move at that moment. ${RETRY}, and ${DOCTOR}.`,
  twins: "two Safari windows show this page at the same place among their tabs, and nothing tells them apart, so a click or a key could reach the wrong one. Close or move one of them, or open the page in a new tab with safari_new_tab, and call again.",
  unread: `Safari did not say what one of its windows shows, and that could be the one with this session's tab. Close windows that show no page, such as Safari's Settings. ${RETRY}, and ${DOCTOR}.`,
  old: "the Safari extension on this Mac is too old to say where its tab is. Update the Safari MCP app (safari_doctor shows the versions) and call again.",
  hidden: `Safari was asked to show this session's tab, and the extension does not see it on show. The tab that was selected before is selected again. ${RETRY}.`,
  away: "the Safari extension is not connected, and only it can say where this session's tab is. safari_setup says the next step.",
  denied: `macOS does not let Safari MCP ask Safari about its windows. The person at the Mac can allow it in System Settings > Privacy & Security > Automation: Safari, under ${STARTER}, or under safari-helper if that is in the list.`,
};

// ---------- what AppleScript sees ----------

// One row for each window: its id, whether it is the profile's, how many tabs it has, which one is
// selected, its bounds, and address and title both of the tab at `index` and of the selected tab.
// `field` and `row` separate them. They are random for each question, because a page chooses its own
// title: with a fixed separator a title could have written a row, and so a window, of its own.
// A window that cannot be read (it closed meanwhile, or it is not a browser window) keeps its row,
// marked unread: left out, it could make another window look like the only one there is.
export function windowsScript({ index, profile = "", field, row }) {
  const at = Number(index);
  return `tell application "Safari"
  set mcpRows to ""
  set mcpIds to id of every window
  repeat with mcpId in mcpIds
    set mcpRow to ((contents of mcpId) as text) & "${field}unread"
    try
      set mcpWin to window id (contents of mcpId)
      set mcpCount to count of tabs of mcpWin
      set mcpNow to 0
      set mcpNowUrl to ""
      set mcpNowName to ""
      set mcpUrl to ""
      set mcpName to ""
      if mcpCount > 0 then
        set mcpNow to index of current tab of mcpWin
        set mcpNowUrl to (URL of current tab of mcpWin) as text
        set mcpNowName to (name of current tab of mcpWin) as text
      end if
      if mcpCount >= ${at} then
        set mcpUrl to (URL of tab ${at} of mcpWin) as text
        set mcpName to (name of tab ${at} of mcpWin) as text
      end if
      ${profile ? profileWindowTest(profile, "mcpWin", "mcpMine") : "set mcpMine to true"}
      set mcpBox to bounds of mcpWin
      set mcpRow to ((contents of mcpId) as text) & "${field}" & (mcpMine as text) & "${field}" & (mcpCount as text) & "${field}" & (mcpNow as text) & "${field}" & (item 1 of mcpBox as text) & "," & (item 2 of mcpBox as text) & "," & (item 3 of mcpBox as text) & "," & (item 4 of mcpBox as text) & "${field}" & mcpUrl & "${field}" & mcpName & "${field}" & mcpNowUrl & "${field}" & mcpNowName
    end try
    set mcpRows to mcpRows & mcpRow & "${row}"
  end repeat
  return mcpRows
end tell`;
}

export function parseWindows(raw, { field, row }) {
  return String(raw || "").split(row).filter(Boolean).map((line) => {
    const [id, mine, count, current, bounds, url, title, currentUrl, currentTitle] = line.split(field);
    if (currentTitle === undefined) return { id: Number(id), unread: true };
    return {
      id: Number(id), mine: mine === "true", count: Number(count), current: Number(current),
      bounds: bounds.split(",").map(Number), url, title, currentUrl, currentTitle,
    };
  });
}

// ---------- the match ----------

// AppleScript writes "missing value" for a tab without an address. The two wrote every address
// measured alike to the letter; reading both as addresses covers a difference in escaping.
function addressOf(value) {
  const text = String(value ?? "");
  if (!text || text === "missing value") return null;
  try { return new URL(text).href; } catch { return text; }
}
function sameAddress(a, b) {
  const [one, other] = [addressOf(a), addressOf(b)];
  return one !== null && one === other;
}

// A page reports its window's outer frame in the coordinates AppleScript uses for bounds.
function sameBox([left, top, right, bottom], geometry) {
  const near = (a, b) => Math.abs(Number(a) - Number(b)) <= 2;
  return Boolean(geometry) && near(left, geometry.sx) && near(top, geometry.sy) &&
    near(right - left, geometry.ow) && near(bottom - top, geometry.oh);
}

/**
 * The window of `windows` that holds the tab `at` (the extension's get_tab_locus): `{ window, by }`,
 * or `{ why }`: "moved" when no window agrees, "twins" when more than one does, "unread" when one
 * that could not be read may be it.
 *
 * A window agrees when it has as many tabs, has the tab's address at the tab's place, and has that
 * place selected exactly when the extension says so. `by` says what decided, for the check that
 * follows: "place" when no other window could have held the tab, "address", "box" or "titles".
 *
 * `anyCount` leaves the number of tabs out, for a Mac where the two count differently: then a tab on
 * show needs its window's frame to agree as well.
 */
export function matchWindow(at, windows, { anyCount = false } = {}) {
  const unread = windows.some((w) => w.unread);
  const fits = windows.filter((w) => !w.unread && w.mine && (anyCount || w.count === at.windowTabCount) &&
    at.index <= w.count && (w.current === at.index) === at.active);
  // With a single window open there is nowhere else the tab could be, whatever its address says.
  if (windows.length === 1 && fits.length === 1 && !anyCount) return { window: fits[0], by: "place" };
  const same = fits.filter((w) => sameAddress(w.url, at.url));
  if (!same.length) return { why: "moved" };
  // One window agrees. For a tab that is not on show yet the proof is still to come (see show()). For
  // one that is, this is the proof, so nothing may be left open.
  const open = unread || anyCount;
  if (same.length === 1 && !(open && at.active)) return { window: same[0], by: fits.length === 1 && !open ? "place" : "address" };
  // The frame of the window is known only to a page on show: one in a background tab still reports
  // the frame it had when it was last shown. For that one the titles decide, its own and that of the
  // tab in front of it. A title that changes at that moment names no window, or the wrong one, and
  // the check after the switch finds that out.
  const tell = at.active
    ? (w) => sameBox(w.bounds, at.screenGeom)
    : (w) => w.title === at.title && w.currentTitle === at.activeTabTitle;
  const left = same.filter(tell);
  if (left.length === 1) return { window: left[0], by: at.active ? "box" : "titles" };
  return { why: same.length > 1 ? "twins" : unread ? "unread" : "moved" };
}

// Whether the tab stood still between two answers of the extension. A tab that is already on show is
// proven by this: between the two, AppleScript listed exactly one window it fits.
function stoodStill(before, after, by) {
  const keys = ["tabId", "windowId", "index", "windowTabCount", "active", ...(by === "place" ? [] : ["url"])];
  if (!keys.every((key) => before[key] === after[key])) return false;
  if (by !== "box") return true;
  const [a, b] = [before.screenGeom, after.screenGeom];
  return Boolean(a && b) && ["sx", "sy", "ow", "oh"].every((key) => a[key] === b[key]);
}

// `promise`, but for at most `ms`: a command waiting in line for the extension is allowed to take
// minutes, and its late answer changes nothing.
export function within(promise, ms) {
  let timer;
  const late = new Promise((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error(`no answer within ${Math.max(1, Math.round(ms / 1000))} s`)), ms);
  });
  return Promise.race([promise, late]).finally(() => clearTimeout(timer));
}

/**
 * `apple(script, options)` runs AppleScript and gives its text (safari.js osascriptFast). `profile`
 * is the named Safari profile whose windows count, or empty for all. `ask(ms)`, given with each
 * call, asks the extension where the session's tab is: get_tab_locus, or null without an extension.
 */
export function safariWindows({ apple, profile = "", settleMs = 120, sleep = pause, now = Date.now }) {
  const read = (script) => apple(script, { noFocusGuard: true });
  const ref = (id) => `(first window whose id is ${Number(id)})`;

  async function list(index) {
    const marks = { field: `${randomUUID()}f`, row: `${randomUUID()}r` };
    try {
      return parseWindows(await read(windowsScript({ index, profile, ...marks })), marks);
    } catch (err) {
      const message = String(err?.message || err);
      if (/-1743\b/.test(message)) throw unproven(WHY.denied);
      throw unproven(`Safari did not list its windows (${message}). ${RETRY}.`);
    }
  }

  async function where(ask, ms) {
    const wait = Math.max(ms, 1000);
    let at;
    try {
      at = await within(Promise.resolve().then(() => ask(wait)), wait);
    } catch (err) {
      const message = String(err?.message || err);
      // Whose tab it is, whether the receipt still names it, and what the person closed (blocked-hosts.js) is not a
      // question of finding it.
      if (message.includes("Tab safety:") || err?.code === "BLOCKED") throw err;
      // An answer of the line (lane.js) says itself what is in the way and what to do next.
      if (err?.ran) throw Object.assign(err, { unproven: true });
      if (/Unknown command/.test(message)) throw unproven(WHY.old);
      throw unproven(`the Safari extension did not say where this session's tab is (${message}). ${RETRY}, and ${DOCTOR}.`);
    }
    if (!at) throw unproven(WHY.away);
    if (!(Number.isInteger(at.index) && at.index > 0) || typeof at.active !== "boolean") throw unproven(WHY.old);
    return at;
  }

  // The window that holds the session's tab: { at, window, by }. Changes nothing.
  async function find(ask, ms = FIND_MS) {
    const until = now() + ms;
    let why = "moved";
    for (let round = 0; round < ROUNDS && (!round || now() < until); round++) {
      if (round) await sleep(PAUSE_MS);
      const at = await where(ask, until - now());
      let windows = await list(at.index);
      if (windows.some((w) => w.unread)) windows = await list(at.index);
      let match = matchWindow(at, windows);
      if (match.why === "moved" && round === ROUNDS - 1) match = matchWindow(at, windows, { anyCount: true });
      if (match.window) return { at, ...match };
      why = match.why;
    }
    throw unproven(WHY[why]);
  }

  // Selects the tab at `index` in one script with the check that the window is still as it was
  // listed: a tab that opened or closed since would put one of the user's at that place.
  function select(window, index) {
    return apple(`tell application "Safari"
  set w to ${ref(window.id)}
  if (count of tabs of w) is not ${window.count} then return "changed"
  if (index of current tab of w) is not ${window.current} then return "changed"
  set current tab of w to tab ${index} of w
  return "shown"
end tell`).catch(() => "changed");
  }

  async function confirm(ask, at) {
    const until = now() + CONFIRM_MS;
    for (let tries = 1; ; tries++) {
      const seen = await where(ask, until - now());
      if (seen.tabId === at.tabId && seen.windowId === at.windowId && seen.active) return seen;
      if (tries >= CONFIRM_TRIES || now() + PAUSE_MS >= until) throw unproven(WHY.hidden);
      await sleep(PAUSE_MS);
    }
  }

  // Selects again the tab that was selected before ours. When the user picked another one meanwhile,
  // theirs stays. When tabs opened or closed (a click may open one, or close its own), the places
  // behind ours moved along, and the address says which place is the right one.
  async function giveBack(window, index) {
    const prev = window.current;
    const state = await apple(`tell application "Safari"
  set w to ${ref(window.id)}
  set n to count of tabs of w
  if n is not ${window.count} then return n as text
  if (index of current tab of w) is ${index} then set current tab of w to tab ${prev} of w
  return "done"
end tell`);
    const count = Number(state);
    if (!Number.isInteger(count)) return;
    const moved = prev > index ? prev + count - window.count : prev;
    const places = [...new Set([moved, prev])].filter((place) => place >= 1 && place <= count);
    let theirs = places[0];
    for (const place of places) {
      const url = await read(`tell application "Safari" to return (URL of tab ${place} of ${ref(window.id)}) as text`).catch(() => "");
      if (sameAddress(url, window.currentUrl)) { theirs = place; break; }
    }
    if (theirs) await apple(`tell application "Safari" to tell ${ref(window.id)} to set current tab to tab ${theirs}`);
  }

  /**
   * Shows the session's tab in its window and proves it. Gives the window's `id`, the tab's `place`
   * in it, the `count` of its tabs, `at` (the extension's last answer), whether the tab was brought
   * on show just now (`switched`), and `giveBack()`, which selects the user's tab again.
   *
   * `prepare` runs once, after the window was found and before anything changes on the screen, for
   * what a tool can do to a page in the background. What it throws is thrown, with the user's tab
   * still in place. Safari is never activated and no window is raised: see notOnShow().
   *
   * With `switches: false` a tab that is not on show stays behind, and the error says so (behind()).
   * The extension alone knows that, so Safari is not even asked about its windows.
   */
  async function show(ask, { prepare = async () => {}, switches = true } = {}) {
    const until = now() + FIND_MS;
    if (!switches && !(await where(ask, until - now())).active) throw behind();
    let prepared = false;
    for (let round = 1; ; round++) {
      const { at, window, by } = await find(ask, until - now());
      if (!at.active && !switches) throw behind();
      if (!prepared) { await prepare(); prepared = true; }
      const shown = { id: window.id, count: window.count };
      if (at.active) {
        const after = await where(ask, CONFIRM_MS);
        if (stoodStill(at, after, by)) return { ...shown, at: after, place: after.index, switched: false, giveBack: async () => {} };
      } else if (await select(window, at.index) === "shown") {
        const back = () => giveBack(window, at.index).catch(() => {});
        try {
          await sleep(settleMs);
          const seen = await confirm(ask, at);
          return { ...shown, at: seen, place: seen.index, switched: true, giveBack: back };
        } catch (err) {
          await back();
          throw err;
        }
      }
      if (round === ROUNDS || now() > until) throw unproven(WHY.moved);
      await sleep(PAUSE_MS);
    }
  }

  /**
   * Why an event sent now would not reach the tab `shown` (what show() gave), or "" when it would.
   * A key goes to the window in front, whatever window it names, so `front` asks for that one; an
   * event that names its window needs the tab only to be selected there. This is read right before
   * the event, in one script, because the user can bring another window forward or pick another tab
   * while a step runs. A tab that opened or closed beside ours only moved it along: the extension
   * says where it stands now, and the question is asked once more.
   */
  async function notOnShow(shown, ask, { front = true } = {}) {
    for (let round = 1; ; round++) {
      const raw = await read(`tell application "Safari"
  set w to ${front ? "front window" : ref(shown.id)}
  return ((id of w) as text) & ":" & ((index of current tab of w) as text) & ":" & ((count of tabs of w) as text)
end tell`).catch(() => "");
      const [id, current, count] = String(raw).split(":").map(Number);
      if (!id) return front ? "could not check which Safari window is in front" : "could not read which tab is selected in this session's window";
      if (id !== shown.id) return `another Safari window (id ${id}) is in front of this session's (id ${shown.id})`;
      if (current === shown.place && count === shown.count) return "";
      const seen = round === 1 && await where(ask, CONFIRM_MS / 2).catch(() => null);
      if (!seen || !seen.active || seen.tabId !== shown.at.tabId || seen.windowId !== shown.at.windowId) {
        return "another tab is selected in this session's window";
      }
      Object.assign(shown, { at: seen, place: seen.index, count });
    }
  }

  return { ref, find, show, notOnShow };
}

/**
 * One at a time: showing a tab, acting on it and giving the user's back is one thing, and two calls
 * doing it at once would put one's key into the other's tab. `await turn(ms)` waits for the calls
 * before this one and gives the function that ends the turn. A call that waited `ms` in vain gives
 * its place up, so the ones behind it wait only for the calls that really run.
 */
export function oneAtATime() {
  let last = Promise.resolve();
  return async function turn(ms) {
    const before = last;
    let done;
    const mine = new Promise((resolve) => { done = resolve; });
    last = before.then(() => mine);
    try {
      await within(before, ms);
    } catch {
      done();
      throw new Error(`another call has been using Safari's tabs for ${Math.round(ms / 1000)} s. Call again in a moment: repeating is safe.`);
    }
    return done;
  };
}

// ---------- what the tools say ----------

const HELPER = /^safari-helper not available/;
const MAY_HAVE_RUN = /^(ax-(press|value)-failed|accessibility input timeout|native (click|keyboard|hover|paste) timeout)/;

/**
 * The error of a native tool, saying whether anything happened. `nothing` is the tool's own words
 * for "it did not happen", such as "Nothing was clicked". The text of a refusal that speaks for
 * itself stays: SCREEN_LOCKED, EXTENSION_ONLY and CLIPBOARD_KEPT send the call to page events
 * (index.js), "Tab safety:" says whose tab it is, and an answer of the line (lane.js) that nothing ran.
 */
export function sayWhatHappened(nothing, err) {
  const message = String(err?.message || err);
  if (/^(SCREEN_LOCKED|EXTENSION_ONLY|CLIPBOARD_KEPT)|Tab safety:/.test(message) || err?.told || err?.ran === "no") return err;
  const tell = (text) => Object.assign(new Error(text, { cause: err }), { told: true });
  if (MAY_HAVE_RUN.test(message)) {
    return tell(`It is not certain whether this reached the page (${message}). Look at the page first, with safari_snapshot, and repeat only if nothing changed there.`);
  }
  let why = message;
  if (/^accessibility-not-granted/.test(message)) {
    why = `macOS does not allow real clicks and key presses yet. The person at the Mac can allow them in System Settings > Privacy & Security > Accessibility (macOS 27 calls that list Device Control and Data Access): turn on ${STARTER}, or add it with + if it is missing, and turn on safari-helper too if it is in the list. Until then safari_click, safari_fill and safari_press_key work through page events.`;
  } else if (/^ax-dom-not-found/.test(message)) {
    why = `Safari's accessibility tree does not hold this element (${message}). It may be covered, hidden from assistive technology, or inside another site's frame. Try safari_click, or take a fresh safari_snapshot and name another element.`;
  } else if (/^ax-no-windows/.test(message)) {
    why = `Safari shows no window to act in (${message}). ${RETRY} once a Safari window is open.`;
  } else if (HELPER.test(message)) {
    why = `the helper that sends real input did not start (${message}). ${RETRY}, and ${DOCTOR}.`;
  }
  return tell(`${nothing}: ${why}`);
}
