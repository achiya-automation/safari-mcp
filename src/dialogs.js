// The answer that safari_handle_dialog leaves in a page for its next dialog (alert, confirm or prompt).
//
// A dialog that opens stops its page until the person answers it, and in a tab behind others nobody sees it. So the answer
// has to be there first. It is good for one dialog: what was meant for the notice after "Save" must not say yes to "Delete
// everything?" a minute later. Only plain notices that follow within seconds are closed as well: a page often says
// "Deleted" right after its question, and a notice asks nothing. After that, and after two minutes in any case, the page
// has its own dialogs back.
//
// What came is told with the reply of the call that met it. The page keeps it until then, and hands it on to the next page
// of its site, because a "yes" often sends the tab there.

const HOLDS_MS = 120_000;
const NOTICES_MS = 5_000;
// The page answers in milliseconds. One that does not has perhaps opened a dialog of its own, and the caller has its reply.
const LOOK_MS = 3_000;

/**
 * Runs in the page, as one line, so it has no comment that ends with its line. Without `answer` it only tells what came
 * since it was last asked.
 */
/* global window -- the page's own. */
export function dialogsInPage(answer) {
  const kinds = ["alert", "confirm", "prompt"];
  const name = "__mcpDialog";
  let kept = null;
  try {
    kept = sessionStorage.getItem(name);
    sessionStorage.removeItem(name);
  } catch { /* a page without storage */ }
  const last = window[name];
  const news = last ? last.met.slice(last.told) : JSON.parse(kept || "[]");
  const found = { here: Boolean(last), used: Boolean(last ? last.met.length : news.length), news };
  if (last) last.told = last.met.length;
  if (!answer) return JSON.stringify(found);

  if (last) last.end();
  const { yes, text, holdsMs, noticesMs } = answer;
  const covered = [];
  const met = [];
  let until = performance.now() + holdsMs;
  const giveBack = (some) => {
    for (const { view, kind, own, ours } of covered) {
      /* The page may have put another in its place, and a frame may be gone or show another site by now. */
      try { if (some.includes(kind) && view[kind] === ours) view[kind] = own; } catch { continue; }
    }
  };
  const mine = { met, told: 0, end() { until = 0; giveBack(kinds); } };
  const cover = (view) => {
    for (const kind of kinds) {
      const own = view[kind];
      const ours = function (said, preset) {
        if (performance.now() > until || (met.length && kind !== "alert")) {
          mine.end();
          return own.apply(view, arguments);
        }
        const gets = kind === "alert" ? undefined : kind === "confirm" ? yes : !yes ? null : text === null ? String(preset ?? "") : text;
        met.push({ kind, said: arguments.length ? String(said) : "", gets: kind === "alert" ? true : gets });
        try { sessionStorage.setItem(name, JSON.stringify(met.slice(mine.told))); } catch { /* a page without storage */ }
        if (met.length === 1) {
          until = performance.now() + noticesMs;
          giveBack(["confirm", "prompt"]);
          setTimeout(mine.end, noticesMs);
        }
        return gets;
      };
      try { view[kind] = ours; } catch { continue; }
      if (view[kind] === ours) covered.push({ view, kind, own, ours });
    }
    for (const frame of view.document.querySelectorAll("iframe, frame")) {
      try { cover(frame.contentWindow); } catch { /* a frame of another site has dialogs of its own */ }
    }
  };
  cover(window);
  setTimeout(mine.end, holdsMs);
  Object.defineProperty(window, name, { value: mine, configurable: true });
  return JSON.stringify({ ...found, set: covered.length });
}

const WHAT_CAME_JS = `(${dialogsInPage})(null)`;
export const leaveAnswerJS = ({ action, text }) => `(${dialogsInPage})(${JSON.stringify({
  yes: action !== "dismiss", text: text === undefined ? null : String(text), holdsMs: HOLDS_MS, noticesMs: NOTICES_MS,
})})`;

// ---------- in words ----------

const quoted = (text) => JSON.stringify(text.length > 200 ? `${text.slice(0, 200)}\u2026` : text);
const told = (met) => met.map(({ kind, said, gets }) => {
  if (kind === "alert") return `The page showed ${quoted(said)} (alert), which was closed.`;
  return `The page asked ${quoted(said)} (${kind}) and got ${gets === true ? "OK" : gets ? quoted(gets) : gets === "" ? "OK with no text" : "Cancel"}.`;
}).join(" ");

/** What safari_handle_dialog says to what the page gave back. */
export function answerLeft({ action, text }, { set, here, used, news = [] }) {
  if (!set) {
    throw new Error("safari_handle_dialog: nothing was set. This page does not let its dialogs be answered in advance: one that opens waits for the person at the Mac.");
  }
  const gets = action === "dismiss" ? "Cancel" : `OK${text === undefined ? "" : `, and ${quoted(String(text))} if it asks for a text`}`;
  return [
    told(news) || (here && !used && "The answer you gave before was not used, and this one takes its place."),
    `The next dialog of this page gets ${gets}. This holds for one dialog, for two minutes, and only while this page is open.`,
    "The reply of the call that meets the dialog says what the page asked.",
  ].filter(Boolean).join(" ");
}

// ---------- the tabs where an answer waits ----------

/**
 * `tabOf` gives the name of the tab that a call is for, `fresh` the name a tab has now (receipts are renewed), and
 * `look(tab, script)` runs the script in it.
 */
export function createDialogs({ tabOf, fresh, look, now = Date.now, pause = (ms) => new Promise((done) => { setTimeout(done, ms).unref(); }) }) {
  const waiting = new Set();
  const inTab = (tab) => [...waiting].find((one) => fresh(one.tab) === fresh(tab));
  const heard = (one, { here, news = [] }) => {
    if (news.length && !one.used) one.until = Math.min(one.until, now() + NOTICES_MS);
    if (news.length) one.news.push(told(news), one.used ? "" : "Its answer is used up: call safari_handle_dialog again before the next one.");
    else if (!here && !one.used) one.news.push("The page has changed, and the answer for its next dialog is gone with it. Whether a dialog came there before is not known.");
    one.used ||= news.length > 0;
    if (!here) waiting.delete(one);
  };

  return {
    /** An answer waits in this tab now. */
    set(receipt) {
      const tab = tabOf(receipt);
      waiting.delete(inTab(tab));
      waiting.add({ tab, until: now() + HOLDS_MS, used: false, news: [] });
    },
    /** One call of a tool, and what its page asked meanwhile when an answer was waiting there. */
    async around(name, args, run) {
      for (const one of waiting) if (one.until < now()) waiting.delete(one);
      const one = waiting.size && !/^safari_(handle_dialog|close_tab)$/.test(name) ? inTab(tabOf(args?.receipt)) : null;
      const reply = await run();
      if (!one || !waiting.has(one) || !Array.isArray(reply?.content)) return reply;
      // A tab that went to another site refuses the look, and so does a page that lets no script in: neither is the page of the answer.
      const asked = look(fresh(one.tab), WHAT_CAME_JS).then((answer) => {
        let page = {};
        try { page = JSON.parse(answer) || {}; } catch { /* a page that lets no script in */ }
        heard(one, page);
      }, (error) => { if (/Tab safety/.test(error?.message)) heard(one, {}); });
      await Promise.race([asked, pause(LOOK_MS)]);
      const news = one.news.splice(0).filter(Boolean).join(" ");
      return news ? { ...reply, content: [...reply.content, { type: "text", text: news }] } : reply;
    },
  };
}
