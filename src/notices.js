// notices.js — what is worth telling the person while they look elsewhere: an agent needs them, an agent cannot
// reach Safari, or a job they are waiting for is done.
//
// Safari gives an extension no notifications, so the Mac app shows these. Here it is only decided which there are at
// a moment, with an injected clock. Starting the app and answering it is in control.js.

import { shortId } from "./jobs.js";

export const NOTIFY = ["needs", "all", "off"]; // what the person wants to be told; the first is the default

const ASK_AFTER_MS = 3000; // a question answered at once needs no notice
const ASK_SEEN_AFTER_MS = 30_000; // and one about the page in front of the person can wait longer
const TROUBLE_AFTER_MS = 20_000;
const TROUBLE_EVERY_MS = 15 * 60_000;
const DONE_TOGETHER_MS = 10_000;
const DONE_STAYS_MS = 2 * 60_000;
const LONG_JOB_MS = 60_000;

/** @param {{ now?: () => number }} [deps] */
export function createNotices({ now = Date.now } = {}) {
  let finished = []; // the notices of finished jobs, oldest first
  let stuck = null; // the last notice that Safari could not be reached: { about, toldAt, notice }

  /**
   * The notices there are now, and `next`, the time at which that changes by itself.
   *
   * @param {object} state
   * @param {string} state.notify
   * @param {{ id: string, agent: string | null, what: string, host: string | null, since: number, seen?: boolean }[]} [state.asks]
   *   the open questions; `seen`: its page was in front of the person when it was asked
   * @param {{ since: number, waiting: { since: number, agent: string | null } | null } | null} [state.trouble]
   *   Safari cannot be reached since then; `waiting`: the call that has been waiting for it the longest, if one is
   */
  function look({ notify, asks = [], trouble = null }) {
    const t = now();
    const list = [];
    let next = Infinity;
    if (notify === "off") {
      finished = [];
      return { list, next };
    }
    for (const { id, agent, what, host, since, seen } of asks) {
      const at = since + (seen ? ASK_SEEN_AFTER_MS : ASK_AFTER_MS);
      if (at <= t) list.push({ id, kind: "ask", agent, what, host, since });
      else next = Math.min(next, at);
    }
    if (trouble?.waiting && trouble.since !== stuck?.about) {
      const at = Math.max(trouble.waiting.since + TROUBLE_AFTER_MS, stuck ? stuck.toldAt + TROUBLE_EVERY_MS : 0);
      if (at > t) next = Math.min(next, at);
      else stuck = {
        about: trouble.since, toldAt: t,
        notice: { id: shortId("t"), kind: "trouble", agent: trouble.waiting.agent, what: null, host: null, since: trouble.since },
      };
    }
    // Once told it stays until Safari is back, also while no call waits for it.
    if (trouble && trouble.since === stuck?.about) list.push({ ...stuck.notice });
    finished = finished.filter((notice) => t - notice.since < DONE_STAYS_MS);
    for (const notice of finished) {
      list.push({ ...notice });
      next = Math.min(next, notice.since + DONE_STAYS_MS);
    }
    return { list, next };
  }

  /**
   * An agent finished a job. The person hears of it when they answered a question in it, because then they wait for
   * the result, or when they want to hear of everything that took a while.
   */
  function ended({ agent, task, host, answered, tookMs }, notify) {
    if (!task || notify === "off" || !(answered || (notify === "all" && tookMs >= LONG_JOB_MS))) return;
    const last = finished.at(-1);
    if (last && now() - last.since < DONE_TOGETHER_MS) last.more = (last.more || 0) + 1;
    else finished.push({ id: shortId("d"), kind: "done", agent, what: task, host, since: now() });
  }

  return { look, ended };
}

// ---------- the app that shows them ----------

const APP_BACK_MS = 3000; // the app takes a moment between two requests
const APP_START_EVERY_MS = 5000;

/**
 * Starts the app when there is a notice it does not know. It is not running most of the time: it leaves once
 * everything it told has been answered. An app from before the notices does not react, so it is started once for a
 * notice and never again for the same one.
 *
 * @param {{ now?: () => number, start: () => void }} deps
 */
export function createNoticeApp({ now = Date.now, start }) {
  const keyOf = (notice) => `${notice.id} ${notice.since}`;
  let knows = new Set(); // the notices it was told, or was started for
  let watching = 0;
  let seenAt = -Infinity;
  let startedAt = -Infinity;

  return {
    /** It asked something, and this list was in the answer. */
    told(list) {
      seenAt = now();
      for (const notice of list) knows.add(keyOf(notice));
    },
    /** It waits for a change. Call what this returns when it stopped waiting. */
    watches() {
      watching += 1;
      let over = false;
      return () => {
        if (over) return;
        over = true;
        watching -= 1;
        seenAt = now();
      };
    },
    /** Starts it when that is due. Returns when to call again, or Infinity. */
    call(list) {
      const keys = list.map(keyOf);
      knows = new Set(keys.filter((key) => knows.has(key)));
      if (watching || keys.every((key) => knows.has(key))) return Infinity;
      const at = Math.max(seenAt + APP_BACK_MS, startedAt + APP_START_EVERY_MS);
      if (at > now()) return at;
      startedAt = now();
      for (const key of keys) knows.add(key);
      start();
      return Infinity;
    },
  };
}
