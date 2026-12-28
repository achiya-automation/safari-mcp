// The server's side of safari_run_script (batch.js): a tab of its own for a look, and short glances at a page that a step
// waits for.
import { promiseOf, runnableScript } from "./script-repair.js";

const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

/** What `work` gives, or false when it takes longer than `ms`. */
async function within(ms, work) {
  let timer;
  const over = new Promise((resolve) => { timer = setTimeout(resolve, ms, false); });
  try { return await Promise.race([work, over]); } finally { clearTimeout(timer); }
}

// ---------- looks ----------

// A look works as a session of its own, so its tab is not counted among the caller's and never becomes the caller's current
// one. Three names are used in turn, because the extension keeps what it knows of every session it has served.
const LOOKS = 3;
// How long a reply waits for its tab to close. Together with the 45 s a call has by default, this stays under the minute
// after which many clients give up.
const CLOSING_MS = 5000;

function lookSessions({ context, endSession }) {
  const free = Array.from({ length: LOOKS }, (_, at) => `batch:${at + 1}`);
  const line = [];
  const give = (id) => { if (line.length) line.shift()(id); else free.push(id); };
  const take = (over) => {
    if (over.aborted) return null;
    if (free.length) return free.shift();
    return new Promise((resolve) => {
      const turn = (id) => { over.removeEventListener("abort", leave); resolve(id); };
      const leave = () => { line.splice(line.indexOf(turn), 1); resolve(null); };
      line.push(turn);
      over.addEventListener("abort", leave, { once: true });
    });
  };

  /** A place for one look, or null when the time of the call was over before one was free. */
  return async (over) => {
    const id = await take(over);
    if (!id) return null;
    const close = () => endSession(id).catch(() => false);
    return {
      closes: true,
      run: (work) => context.run({ ...context.getStore(), sessionId: id, look: true }, work),
      // `running` is what the end of the call overtook. It can hold the tab, or be about to open it: the closing then goes
      // on after the reply, and the next look gets this session only when it is done. A tab that would not close stays
      // among the session's tabs, and the next look that ends in this session closes it too.
      leave(running) {
        const closing = close().then((closed) => (running ? running.catch(() => {}).then(close) : closed));
        void closing.then(() => give(id));
        return within(CLOSING_MS, closing);
      },
    };
  };
}

// ---------- glances ----------

// A new tab shows an empty page until its address arrives, and a tab on its way to another site belongs to neither. Both
// answer in a moment.
const notYet = (error) => error?.code === "TAB" && error.ran === "no" && !error.closed;

// A page answers in milliseconds, or it is one that cannot be asked.
const PAGE = `JSON.stringify([location.href, document.title.replace(/\\s+/g, " ").trim().slice(0, 80)])`;
const PAGE_MS = 1500;

const STATE = `[document.readyState, ((document.body || {}).innerText || "").trim() ? "text" : "", location.href].join(" ")`;

const plain = (address) => {
  const { host, pathname } = new URL(address);
  return host.replace(/^www\./, "") + pathname.replace(/\/+$/, "");
};
const sameAddress = (one, other) => { try { return plain(one) === plain(other); } catch { return true; } };

/**
 * What the server lends to safari_run_script. The function it returns takes the tools of one MCP session, what the SDK
 * gave this call, and the names its steps have to hold to, if there are any.
 *   context         the AsyncLocalStorage that says which session a call belongs to
 *   send, waitFor   a command to the extension, and AppleScript's wait, which stands in for the extension's
 *   evaluate        a page script, as safari_evaluate runs it; one that only `reads` is asked again when its answer got lost
 *   reaches         whether the extension answers for a tab
 *   useTab          makes the tab of a receipt the session's current one
 *   current, fresh  the receipt of the session's current tab, and the newest name of a receipt
 *   seen            notes that the caller knows the page a tab is on
 *   safeUrl         an address without what may be a secret in it
 *   missed          whether a tool's reply says that it found nothing to act on
 *   noteTask        keeps what the agent says it is doing
 *   endSession      closes a look's tabs, and says whether they are all closed
 */
export function createBatchHost({ context, send, waitFor, evaluate, reaches, useTab, current, fresh, seen, safeUrl, missed, noteTask, endSession }) {
  const look = lookSessions({ context, endSession });
  const here = { closes: false, run: (work) => work(), leave: async () => true };

  // A question to the page goes past the tools: a wait of 10 s is one step, and not 25 calls. And a page that the caller
  // has not heard about stays so (_followTab in index.js). A site that the person keeps agents out of is asked nothing.
  const asking = async (receipt, question) => {
    await context.getStore()?.wall?.tool("wait_for", { receipt });
    const call = { op: "wait_for", moved: null, refused: null };
    const answer = await context.run({ ...context.getStore(), call }, question);
    return { answer, moved: call.moved && `The tab had moved ${call.moved.from ? `from ${call.moved.from} ` : ""}to ${call.moved.to}.` };
  };
  // Frame 0 is the page itself, asked in the extension's own world where the page refuses scripts.
  const ask = async (script, receipt) => {
    const { value } = await evaluate({ script, receipt, ...(reaches(receipt) ? { frame: 0 } : {}) }, { reads: true });
    return String(value ?? "");
  };

  const GLANCES = {
    async js(receipt, script) {
      const wanted = promiseOf(runnableScript(script));
      const { value, note } = await evaluate({ script: `(async () => (await ${wanted}) || null)()`, receipt }, { reads: true });
      return value === null || value === undefined ? { why: note } : { hit: true, gave: String(value) };
    },
    async url(receipt, part) {
      return { hit: (await ask("location.href", receipt)).includes(part) };
    },
    async shown(receipt, wanted) {
      const reply = await send("wait_for", { ...wanted, timeout: 1, ...useTab({ receipt }) }, () => waitFor({ ...wanted, timeout: 50 }).catch(() => ""));
      return { hit: /^Found/.test(String(reply)) };
    },
  };

  return (tools, extra, list = null) => ({
    tools, extra, list, cancelled: extra?.signal, here, look, current, fresh, missed, noteTask, now: Date.now, sleep,

    async open(url, task, signal) {
      const { content, isError } = await tools.get("safari_new_tab").handler({ url, ...(task ? { task } : {}) }, { ...extra, signal });
      if (isError) throw new Error(content[0].text);
      const { receipt, note } = JSON.parse(content[0].text);
      return { receipt: receipt || "", note };
    },

    /** How far the page of a new tab is ("complete text", "interactive", …), and where its address led on to, if it did. */
    async state(receipt, asked) {
      try {
        const { answer } = await asking(receipt, () => ask(STATE, receipt));
        const [ready, text, address = ""] = answer.split(" ");
        if (!/^https?:/.test(address)) return { ready: "loading" };
        return { ready: text ? `${ready} text` : ready, ledTo: sameAddress(asked, address) ? "" : safeUrl(address) };
      } catch (error) {
        if (error?.code === "BLOCKED") throw error;
        return { ready: notYet(error) ? "loading" : "unknown" };
      }
    },

    /** Whether what a step waits for is there now. `gave`: what its script gave. `why`: what may stand in the way. */
    async glance(receipt, kind, wanted) {
      try {
        const { answer, moved } = await asking(receipt, () => (GLANCES[kind] ? GLANCES[kind](receipt, wanted) : GLANCES.shown(receipt, { [kind]: wanted })));
        if (answer.hit) seen(receipt);
        return { ...answer, moved };
      } catch (error) {
        if (notYet(error)) return {};
        if (kind === "js" && error?.code === "THREW") return { why: error.message }; // it may find next time what it misses now
        throw error;
      }
    },

    /** The address and the title of a tab's page, or null when it does not say in a moment. */
    async page(receipt) {
      const told = await within(PAGE_MS, asking(receipt, () => ask(PAGE, receipt)).catch(() => null));
      try {
        const [address, title] = JSON.parse(told.answer);
        return { address: safeUrl(address), title, moved: told.moved };
      } catch {
        return null;
      }
    },

    /** Where the tab is now, or "" when nobody can say. */
    async address(receipt) {
      const { answer } = await asking(receipt, () => ask("location.href", receipt)).catch(() => ({ answer: "" }));
      return /^https?:/.test(answer) ? safeUrl(answer) : "";
    },
  });
}
