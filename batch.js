// safari_run_script: several steps in one call, in a tab of its own (`url`) or in the caller's.
//
// A step is any tool of the server, by its name. It goes through the tool's own handler, so it takes what the tool takes, is
// refused where the tool is, and answers what the tool answers. Every step is checked before the first one runs: a slip in
// the last one must not leave a form half filled.
import { z } from "zod";
import { annotationsFor, SECRET_READERS } from "./agent-guide.js";
import { describe } from "./describe.js";
import { toolName } from "./registry.js";

// ---------- the steps ----------

// Two actions are not tools of the server.
const CONDITIONS = ["text", "selector", "js", "url", "ms"];
const OWN = new Map(Object.entries({
  safari_wait: {
    description: "Wait for one thing: `text` on the page, an element (`selector`), something true from a script (`js`), `url` in the tab's address, or just `ms`.",
    shape: {
      text: z.string().min(1).optional().describe("Until the page shows this text"),
      selector: z.string().min(1).optional().describe("Until this element is on the page"),
      js: z.string().min(1).optional().describe("Until this script gives something true; what it gave is returned"),
      url: z.string().min(1).optional().describe("Until the tab's address contains this"),
      ms: z.coerce.number().optional().describe("This many milliseconds"),
      timeout: z.coerce.number().optional().describe("Give up after this many ms (default: 10000)"),
    },
  },
  safari_help: {
    description: "What an action takes, or which actions a word is about.",
    shape: { tool: z.string().optional().describe("The action's name"), word: z.string().optional().describe("A word, such as cookie") },
  },
}));

const names = (list) => new Set(list.split(" ").map((name) => `safari_${name}`));
// A step's answer comes back when the step was there to ask something. The others only confirm what they did.
const ASKS = names("evaluate eval_file navigate_and_read click_and_read ask_person setup");
const asks = (name) => name !== "safari_wait_for" &&
  (ASKS.has(name) || SECRET_READERS.has(name) || Boolean(annotationsFor(name)?.readOnlyHint));
// After these the session works in another tab. The caller needs to hear of a tab that stays open.
const TURNS = names("new_tab switch_tab wait_for_new_tab click_and_open_popup");
const PICTURES = names("screenshot screenshot_element");
const MOST_PICTURES = 3;

const coded = (text, code, ran) => Object.assign(new Error(text), { code, ran });
const unusable = (text) => coded(`Nothing ran. ${text}`, "USAGE", "no");
const sentence = (text) => (/[.!?]$/.test(text.trim()) ? text.trim() : `${text.trim()}.`);

// `list` holds the names the person gave with SAFARI_MCP_TOOLS. Without one a step can be any tool.
const onList = (list, name) => !list || list.has(name) || OWN.has(name);
/** Refuses what needs a tool that is not on the person's list. */
function holdTo(list, what, name) {
  if (onList(list, name)) return;
  throw coded(`Nothing ran. ${what} needs ${name}, which the person at this Mac did not give you (SAFARI_MCP_TOOLS): do without it, or ask them to add it.`, "BLOCKED", "no");
}
/** The same for a call in the form this tool had first: its steps, {action, args}, do not go through planOf. */
export function holdFormer(list, steps, tools) {
  steps?.forEach(({ do: named, action }, at) => {
    const name = toolName(String(action));
    if (named === undefined && tools.has(name)) holdTo(list, `Step ${at + 1} (${action})`, name);
  });
}

/** The steps as calls of tools, or an error that says which of them cannot be run, and why. */
function planOf(steps, actions, list) {
  const plan = steps.map(({ do: named, args, ...rest }, at) => {
    const given = { ...args, ...rest };
    const verb = String(named ?? given.action ?? "");
    if (named === undefined) delete given.action; // beside `do` it is a parameter, as handle_dialog has it
    const step = `Step ${at + 1}${verb && ` (${verb})`}`;
    const name = toolName(verb);
    const action = actions.get(name);
    if (name === "safari_run_script") throw unusable(`${step} cannot be run_script itself. Put its steps in this list.`);
    if (!action) throw unusable(`${step} names no action there is. {do:"help"} lists them all.`);
    holdTo(list, step, name === "safari_wait" && given.js !== undefined ? "safari_evaluate" : name); // a wait for a script runs one
    if (name === "safari_evaluate" && given.script === undefined && given.js !== undefined) {
      given.script = given.js;
      delete given.js;
    }
    const takes = Object.keys(action.shape);
    const odd = Object.keys(given).filter((key) => !takes.includes(key));
    if (odd.length) {
      const known = takes.filter((key) => key !== "receipt").join(", ") || "nothing";
      throw unusable(`${step} has no parameter ${odd.map((key) => `"${key}"`).join(" or ")}. It takes: ${known}.`);
    }
    const checked = z.object(action.shape).safeParse(given);
    if (!checked.success) {
      const [{ path, message }] = checked.error.issues;
      throw unusable(given[path[0]] === undefined ? `${step} needs "${path[0]}".` : `${step} cannot take that "${path.join(".")}". ${sentence(message)}`);
    }
    if (name === "safari_wait" && CONDITIONS.filter((key) => given[key] !== undefined).length !== 1) {
      throw unusable(`${step} waits for one thing: text, selector, js, url or ms.`);
    }
    return { verb, name, params: checked.data, takesReceipt: takes.includes("receipt") };
  });
  if (plan.filter(({ name }) => PICTURES.has(name)).length > MOST_PICTURES) {
    throw unusable(`One call returns at most ${MOST_PICTURES} pictures. Take the others in a second call.`);
  }
  return plan;
}

// These answer in JSON, and one field of it says whether it went as it was asked.
const TELLS = {
  safari_verify_state: ({ match }) => match === false,
  safari_react_select_set: ({ ok }) => ok === false,
  safari_react_select_list_options: ({ ok }) => ok === false,
  safari_get_indexed_db: ({ error }) => Boolean(error),
  safari_list_indexed_dbs: ({ error }) => Boolean(error),
};
const NOT_THERE = /^(?:\{"error":")?(?:Element (?:not found|not visible|is DISABLED|has no visible area)|No click target|Tab not found|TIMEOUT)\b/;

/** Whether a tool's reply says that it did not do its work. What a page or a script says is never taken for that. */
function missed(name, { content, isError }, host) {
  if (isError) return true;
  if (name === "safari_evaluate" || name === "safari_eval_file") return false;
  const answer = textOf(content.slice(0, 1)); // what follows is about it: where the tab is now, for one
  if (TELLS[name]) {
    try { return TELLS[name](JSON.parse(answer)); } catch { return false; }
  }
  return asks(name) ? NOT_THERE.test(answer) : host.missed(answer, name);
}

// ---------- time ----------

const LOAD_MS = 15_000;
const WAIT_MS = 10_000;
// A page is ready when it is complete and shows text. One that draws itself later gets 2 s for that, one that never becomes
// complete is taken 3 s after its text was there, and one that cannot be asked (a PDF) is left to the first step.
const READY_AFTER = { "complete text": 0, complete: 2000, "interactive text": 3000, unknown: 1000 };
// A wait ends this long before the call does, so that it can say itself what did not come.
const SPARE_MS = 500;
// One glance at a page takes milliseconds. The pauses between them grow, and Safari serves the other sessions meanwhile.
const FIRST_PAUSE = 100;
const nextPause = (pause) => Math.min(pause * 1.5, 500);
const LONGER = "`timeout` gives a call up to 110 s";
const seconds = (ms) => `${Math.round(ms / 100) / 10} s`;

const OVER = Symbol("over");
/** The time of one call. The client can take its call back as well, and then no further step runs. */
function timeFor(ms, cancelled) {
  const end = new AbortController();
  const stop = () => end.abort();
  const over = new Promise((resolve) => { end.signal.addEventListener("abort", () => resolve(OVER), { once: true }); });
  const timer = setTimeout(stop, ms);
  cancelled?.addEventListener("abort", stop, { once: true });
  if (cancelled?.aborted) stop();
  return {
    limit: ms,
    signal: end.signal,
    race: (work) => Promise.race([over, work]),
    clear: () => { clearTimeout(timer); cancelled?.removeEventListener("abort", stop); },
  };
}

// ---------- the call ----------

const say = (text) => ({ type: "text", text });
const textOf = (content) => content.filter((block) => block.type === "text").map((block) => block.text).join("\n");

const NOT_COME = {
  text: (text) => `The text "${text}" did not appear`,
  selector: (selector) => `No element matched ${selector}`,
  js: () => "The script gave nothing true",
  url: (part) => `The address did not contain "${part}"`,
};

/** What a call that stopped says about its other steps. */
function whatRan(done, count) {
  const steps = (from, to) => (from > to ? "" : from === to ? `step ${from}` : `steps ${from} ${to - from > 1 ? "to" : "and"} ${to}`);
  const before = steps(1, done);
  const after = steps(done + 2, count);
  const text = [before && `${before} ran`, after && `${after} did not${before ? "" : " run"}`].filter(Boolean).join("; ");
  return text && `${text[0].toUpperCase()}${text.slice(1)}.`;
}

/** What an agent hears of the tab that the call opened. */
function tabNote({ receipt, stays, closed }, failure) {
  const name = receipt && ` receipt: ${receipt}`;
  if (stays) return `The tab is open.${name}`;
  if (!closed) return `The tab could not be closed yet; safari_close_tab closes it.${name}`;
  return failure ? "The tab was closed." : "";
}

/** The call's reply. A client may show an agent only the first text of an error, so all that was read before it is there. */
function replyOf({ failure, said, notes, done, opened }) {
  const note = [...notes, opened && tabNote(opened, failure)].filter(Boolean).join(" ");
  const blocks = said.map(({ block }) => block);
  if (failure) {
    const read = blocks.filter((block) => block.type === "text").map((block) => block.text);
    const what = [`${failure.at}${failure.why}`, failure.rest, note].filter(Boolean).join(" ");
    const text = [what, ...(read.length ? ["What was read before that:", ...read] : [])].join("\n\n");
    return { isError: true, content: [say(text), ...blocks.filter((block) => block.type !== "text")] };
  }
  if (!blocks.length) return { content: [say(`${done} ${done === 1 ? "step" : "steps"} ran. ${note}`.trim())] };
  return { content: note ? [...blocks, say(note)] : blocks };
}

/** One call of safari_run_script. `host` is the server's side of it (host.js). */
export async function runBatch(args, host) {
  const steps = args.steps?.length ? args.steps : args.url ? [{ do: "read" }] : [];
  return replyOf(await runSteps({ ...args, steps }, host));
}

/**
 * The steps of one call, run. What came of them is not in words yet: an agent gets a reply (replyOf), a shell a line and an
 * exit code (endpoint.js). It throws when nothing could begin.
 *   said     what the steps were asked for: { block, from, aside }, an MCP content block, the action that gave it, and
 *            whether it is what the server added to that action's answer. `return: "all"` adds what the others answered,
 *            each after its name, and "bare" adds the same without the names
 *   notes    what else the caller should hear
 *   failure  null, or the step that stopped: { at, why, rest, code, ran, error }. `rest` tells of the steps around it
 *   done     how many steps ran
 *   tab      the receipt of the tab they worked in last
 *   page     its { address, title }, when `page` asks for them and the page answers
 *   opened   null, or the tab that `url` opened: { receipt, stays, closed }
 */
export async function runSteps({ url, receipt, steps, keepOpen, return: tell, timeout, task, page }, host) {
  if (url && receipt) {
    throw unusable('`url` opens a tab of its own and `receipt` works in yours, so give one of them. To send your tab to an address, start with {do:"go", url}.');
  }
  if (url && !/^https?:\/\//i.test(url)) throw unusable(`\`url\` has to be a whole web address, with its https:// or http://. This is "${url.slice(0, 40)}".`);
  if (!url && !steps.length) throw unusable("Give `url` to look at a page, or `steps` to work in your tab.");
  const actions = new Map([...host.tools, ...OWN]);
  actions.delete("safari_run_script"); // it runs the steps, and cannot be one
  if (url && !host.list?.has("safari_run_script")) holdTo(host.list, "Opening a page", "safari_new_tab"); // a shell needs no safari_run_script
  const plan = planOf(steps, actions, host.list);
  for (const name of actions.keys()) if (!onList(host.list, name)) actions.delete(name); // {do:"help"} does not offer them
  const time = timeFor(Math.min(Math.max(Number(timeout) || 45_000, 1000), 110_000), host.cancelled);
  try {
    const place = url && !keepOpen ? await host.look(time.signal) : host.here;
    if (!place) {
      throw coded(`Nothing ran. Other calls were looking at three pages already, and none of them ended within ${seconds(time.limit)}. Repeat the call.`, "BUSY", "no");
    }
    return await place.run(() => perform({ plan, actions, url, receipt, keepOpen, tell, task, asksPage: page }, { host, place, time }));
  } finally {
    time.clear();
  }
}

async function perform({ plan, actions, url, receipt, keepOpen, tell, task, asksPage }, { host, place, time }) {
  const { now, sleep } = host;
  const deadline = now() + time.limit;
  const said = [];
  const notes = [];
  let tab = receipt || (url ? "" : host.current());
  let opened = null; // the receipt of the tab this call opened
  let done = 0;
  let at = "";
  let failure = null;
  let running = null; // what the end of the call's time overtook

  const inTime = async (work) => {
    const first = await time.race(work);
    if (first === OVER) running = work;
    return first;
  };

  const load = async () => {
    const began = now();
    const end = Math.min(began + LOAD_MS, deadline);
    let last = "";
    let since = began;
    for (let pause = FIRST_PAUSE; !time.signal.aborted; pause = nextPause(pause)) {
      const { ready, ledTo } = await host.state(tab, url);
      if (ready !== last) [last, since] = [ready, now()];
      if (now() - since >= (READY_AFTER[ready] ?? Infinity)) {
        if (ledTo) notes.push(`That address led on to ${ledTo}.`);
        return;
      }
      if (now() >= end) {
        notes.push(`The page was still loading after ${seconds(now() - began)}.`);
        return;
      }
      await sleep(Math.min(pause, end - now()));
    }
  };

  // What the script gave, for a wait that has one.
  const wait = async ({ ms, timeout: patience = WAIT_MS, ...condition }) => {
    const began = now();
    if (ms !== undefined) return void await sleep(Math.min(ms, deadline - began));
    const [[kind, wanted]] = Object.entries(condition);
    const left = deadline - SPARE_MS - began;
    const end = began + Math.min(patience, left);
    for (let pause = FIRST_PAUSE; !time.signal.aborted; pause = nextPause(pause)) {
      const { hit, gave, moved, why } = await host.glance(tab, kind, wanted);
      if (moved) notes.push(moved);
      if (hit) return gave;
      if (now() >= end) {
        const waited = seconds(now() - began);
        const where = await host.address(tab);
        throw coded([
          `${NOT_COME[kind](wanted)} in ${patience <= left ? waited : `the ${waited} that were left of this call (${LONGER})`}.`,
          where && `The tab is on ${where}.`,
          why && sentence(why),
        ].filter(Boolean).join(" "), "TIMEOUT", "no");
      }
      await sleep(Math.min(pause, end - now()));
    }
    return undefined;
  };

  const run = async ({ verb, name, params, takesReceipt }) => {
    // A tool's answer is its first block, so that a caller can parse it. A text after that is about it: where the tab is now, for one.
    const add = (...content) => { said.push(...content.map((block, at) => ({ block, from: name, aside: at > 0 && block.type === "text" }))); };
    if (name === "safari_help") return add(say(describe(actions, params.tool ? toolName(params.tool).replace("safari_", "") : params.word)));
    if (name === "safari_wait") {
      const began = now();
      const gave = await wait(params);
      if (gave !== undefined && gave !== "true") add(say(gave));
      else if (tell === "all") add(say(`${verb}: done after ${seconds(now() - began)}`));
      return undefined;
    }
    // A switch names the tab to go to, and not the one to work in.
    const pinned = tab && takesReceipt && !params.receipt && name !== "safari_switch_tab";
    // A step that still waits for its turn when the time of the call is over never begins: nobody would hear how it ended.
    const { content, isError } = await host.tools.get(name).handler({ ...params, ...(pinned ? { receipt: tab } : {}) }, { ...host.extra, signal: time.signal });
    if (time.signal.aborted) return undefined; // the reply says already that nobody knows how this step ended
    const text = textOf(content);
    if (missed(name, { content, isError }, host)) {
      throw isError ? new Error(text) : coded(text, text.startsWith("TIMEOUT") ? "TIMEOUT" : "MISS", "no");
    }
    if (TURNS.has(name) || (name === "safari_close_tab" && !params.receipt)) tab = host.current();
    if (tell === "bare" || asks(name) || (TURNS.has(name) && !place.closes)) add(...content);
    else if (tell === "all") add(say(`${verb}: ${text}`), ...content.filter((block) => block.type !== "text"));
    else notes.push(...content.slice(1).filter((block) => block.type === "text").map((block) => block.text)); // the tab had moved
    return undefined;
  };

  try {
    if (task && !url) host.noteTask(task);
    if (url) {
      const answer = await inTime(host.open(url, task, time.signal));
      if (answer === OVER) throw coded(`The page did not open within ${seconds(time.limit)}. safari_doctor says what is wrong.`, "TIMEOUT", "no");
      opened = tab = answer.receipt;
      if (keepOpen && answer.note) notes.push(answer.note);
      await inTime(load());
    }
    for (const step of plan) {
      at = `Step ${done + 1} of ${plan.length} (${step.verb}): `;
      const over = `the ${seconds(time.limit)} of this call were over`;
      if (time.signal.aborted) throw coded(`${over} before it (${LONGER}).`, "TIMEOUT", "no");
      if (await inTime(run(step)) === OVER) throw coded(`${over} before it was done, and it may still finish (${LONGER}).`, "TIMEOUT", "maybe");
      done++;
    }
  } catch (error) {
    failure = {
      at, why: sentence(String(error?.message || error)), rest: at ? whatRan(done, plan.length) : "No step ran.",
      code: error?.code, ran: error?.ran, error,
    };
  }

  running?.catch(() => {});
  const inTab = (opened !== null || !url) && plan[done - 1]?.name !== "safari_close_tab";
  const shown = asksPage && inTab && !running ? await host.page(tab) : null;
  if (shown?.moved) notes.push(shown.moved);
  const closed = await place.leave(running);
  return {
    failure, said, notes, done, tab: tab && host.fresh(tab), page: shown,
    opened: opened === null ? null : { receipt: opened && host.fresh(opened), stays: Boolean(keepOpen), closed },
  };
}
