// A page script as an agent writes it, made into what a page can run, and its answer told apart: the value it gave,
// or the error it threw.
//
// eval takes a script, not a function body, so a `return` or an `await` at the top level is a syntax error there. Those
// two are the most common slip of an agent, and the script is right in every other way: it runs here as the body of
// an async function. A script that eval takes is sent as it is, so its globals and its value stay what they were.
//
// Nothing in this file runs a script. vm.Script only parses.
import vm from "node:vm";
import { randomUUID } from "node:crypto";

export const parses = (source) => { try { new vm.Script(source); return true; } catch { return false; } };
const asyncBody = (statements) => `(async () => {\n${statements}\n})()`;
const NOTHING = /^(?:\s+|\/\/[^\n]*(?:\n|$)|\/\*[\s\S]*?\*\/)*/; // spaces and comments

// ---------- the script ----------

// `await (x)` parses as a call to a function named "await", which no page has. Where `await x (y)` does not parse
// either, that await stands at the top level; inside an async function it parses.
const AWAIT_AS_A_NAME = /(?<![.$\w])await(?=\s*[([+\-/`]|\s*\n)/g;
const awaitsAtTheTop = (source) => source.replace(AWAIT_AS_A_NAME, "await x") !== source &&
  !parses(source.replace(AWAIT_AS_A_NAME, "await x"));

// Other browser tools take a function to call, so agents send one. Its value as a script is its own source text.
const LONE_FUNCTION = /^(?:async\s*)?(?:\(\s*\)\s*=>|function\s*\(\s*\)\s*\{)/;

/** What evaluate, eval_file and run_script run for the script an agent wrote. */
export function runnableScript(source) {
  const text = source.replace(NOTHING, "").replace(/[;\s]+$/, "");
  if (LONE_FUNCTION.test(text) && parses(`(${text}\n)()`)) return `(${text}\n)()`;
  if (parses(source) && !awaitsAtTheTop(source)) return source;
  if (!parses(asyncBody(source))) return source; // broken in a way nobody can guess: Safari names the error
  return promiseOf(source);
}

/** The script as one expression: a promise of what it returns or, without a return, of its last expression's value. */
export function promiseOf(source) {
  const { ends, stop } = statementEnds(source);
  const cuts = ends.filter((end) => end.at < stop).reverse().slice(0, 50); // the last statement first
  for (const { at, closed } of [...cuts, { at: 0, closed: true }]) {
    const tail = source.slice(at, stop).replace(NOTHING, "");
    // A line that starts like this goes on with the one before it, unless that one ended in a semicolon. And a
    // function or a class at the end is a declaration the lines above may use, not the script's value.
    if (!tail || (!closed && /^[([`+\-*/%,.?&|^<>=]/.test(tail)) || /^(?:async\s+)?(?:function|class)\b/.test(tail)) continue;
    if (!parses(`async () => (\n${tail}\n)`)) continue;
    const head = source.slice(0, at);
    const whole = asyncBody(`${head}\nreturn (\n${tail}\n);`);
    if (parses(asyncBody(head)) && parses(whole)) return whole;
  }
  return asyncBody(source);
}

// Where a statement can end: after a semicolon, a closing brace or a line break outside every bracket, string,
// template, comment and regular expression. `closed` says that the last thing before it was a semicolon, and `stop`
// is where the script's last word ends. The parser checks every cut made here, so a wrong guess about a slash or
// a brace costs the script's value and never changes what runs.
function statementEnds(source) {
  const ends = [];
  const holes = []; // the depth outside each open ${ } of a template
  let depth = 0;
  let last = "";
  let stop = 0;
  const skipTemplate = (from) => {
    let i = from;
    for (; i < source.length && source[i] !== "`"; i++) {
      if (source[i] === "\\") i++;
      else if (source[i] === "$" && source[i + 1] === "{") {
        holes.push(depth++);
        return i + 1;
      }
    }
    return i;
  };
  const skipUntil = (end, from) => {
    let inClass = false; // a slash inside [ ] does not end a regular expression
    for (let i = from; i < source.length && source[i] !== "\n"; i++) {
      if (source[i] === "\\") i++;
      else if (source[i] === end && !inClass) return i;
      else if (end === "/" && source[i] === "[") inClass = true;
      else if (source[i] === "]") inClass = false;
    }
    return -1;
  };
  for (let i = 0; i < source.length; i++) {
    const c = source[i];
    if (c === "\n" && !depth) ends.push({ at: i + 1, closed: last === ";" });
    if (/\s/.test(c)) continue;
    if (c === "/" && source[i + 1] === "/") {
      while (i + 1 < source.length && source[i + 1] !== "\n") i++;
      continue;
    }
    if (c === "/" && source[i + 1] === "*") {
      const end = source.indexOf("*/", i + 2);
      if (end < 0) break;
      i = end + 1;
      continue;
    }
    if (c === "'" || c === '"') {
      const end = skipUntil(c, i + 1);
      if (end > 0) i = end;
    } else if (c === "/" && /(?:^|[([{,;=:!&|?+\-*%~^<>}]|\b(?:return|typeof|case|in|of|delete|void|throw|new|do|else|await))\s*$/.test(source.slice(Math.max(0, i - 40), i))) {
      const end = skipUntil("/", i + 1);
      if (end > 0) i = end;
    } else if (c === "`") {
      i = skipTemplate(i + 1);
    } else if (c === "(" || c === "[" || c === "{") {
      depth++;
    } else if (c === "}" && holes.length && holes.at(-1) === depth - 1) {
      depth = holes.pop();
      i = skipTemplate(i + 1);
      stop = i + 1;
      continue; // this brace ends a hole, not a statement
    } else if (c === ")" || c === "]" || c === "}") {
      depth = Math.max(0, depth - 1);
    }
    last = c;
    if (c !== ";") stop = i + 1;
    if (!depth && (c === ";" || c === "}")) ends.push({ at: i + 1, closed: c === ";" });
  }
  return { ends, stop };
}

// A page that refuses eval and inline scripts still lets the extension try a Worker, where there is no page: `location`
// is the Worker's own there, and a promise comes back as "{}". The extension keeps a script out of it when the
// script names the page, and this names it. Beside the page the same script gets a true answer.
const NAMES_THE_PAGE = /\b(?:document|window|querySelector|getElementById|innerHTML|textContent|style|className)\b/;
export const stayInPage = (source) => (NAMES_THE_PAGE.test(source) ? source : `/*window*/${source}`);

// ---------- its answer ----------

/** A word that no page text holds, to tell a thrown error from a value (markedScript). */
export const newMark = () => `mcp-threw-${randomUUID()}:`;

/**
 * The same script, with what it throws marked. It runs through an eval of its own, so it needs a page that allows
 * one: a frame, and the world beside a page that refuses scripts, which run a script no other way.
 */
export function markedScript(source, mark) {
  return `/*window*/(async () => { try { const v = await (0, eval)(${JSON.stringify(source)}); ` +
    `return v === undefined || v === null ? null : typeof v === "object" ? JSON.stringify(v) : String(v); } ` +
    `catch (e) { return ${JSON.stringify(mark)} + JSON.stringify([String((e && e.name) || ""), String((e && e.message) || e)]); } })()`;
}

/** What a marked script threw, or null when the reply is its value. */
export function thrownBy(reply, mark) {
  if (typeof reply !== "string" || !reply.startsWith(mark)) return null;
  const [name, message] = JSON.parse(reply.slice(mark.length));
  return { name, message };
}

/**
 * A script that threw comes back as the text "Error: ...", and so does a page text that starts with those words. The
 * page keeps each run for half a minute (_evalRunner in the extension), so this question, sent right after, tells
 * the two apart: the newest run that ended in this text answers "value" or "thrown".
 */
export function wasItAValue(reply) {
  return `/*window*/(async (start, length) => {
    const same = (text) => text.length === length && text.startsWith(start);
    const runs = [];
    Object.getOwnPropertyNames(window).filter((key) => key.startsWith("__mcp_run_")).reverse().forEach((key, at) => {
      try { window[key].then((run) => { runs[at] = run; }, () => {}); } catch (_) {}
    });
    for (let turn = 0; turn < 20; turn++) await null; // a run that has ended answers within a few turns
    for (const run of runs) {
      if (run && run.ok === true && same(String(run.value))) return "value";
      if (run && run.ok === false && same("Error: " + run.error)) return "thrown";
    }
    return "thrown";
  })(${JSON.stringify(reply.slice(0, 200))}, ${reply.length})`;
}

// What Safari's parser says about a script it cannot read, as opposed to a script that failed while it ran: the opening
// words of its messages, taken from JavaScriptCore's own jsc on macOS 27.
const PARSER_SAYS = new RegExp("^(?:" + [
  "Unexpected", "Unterminated", "Unescaped", "Invalid", "Incomplete", "Expected", "Parser error", "Cannot (?:declare|use)",
  "Left (?:hand )?side", "Return statements", "Rest parameter", "(?:Function|Class) statements", "No identifiers allowed",
  "Can't create duplicate variable", "Decimal integer literals", "Bare private name", "super is not valid", "new\\.target is only",
  "'(?:break|continue|with)'",
].join("|") + ")");

/** The error for a script that threw. `ran` and `code` are for callers that go on from it (batch.js). */
export function scriptThrew({ name = "", message }, source) {
  const what = name && !message.startsWith(name) ? `${name}: ${message}` : message;
  const sentence = /[.!?]$/.test(what) ? what : `${what}.`;
  if (!parses(source) && (name === "SyntaxError" || PARSER_SAYS.test(message))) {
    return Object.assign(new Error(`Safari could not read the script, so nothing ran. ${sentence}`), { ran: "no", code: "SYNTAX" });
  }
  return Object.assign(new Error(`The script threw${name ? "" : ":"} ${sentence} It ran up to there.`), { ran: "yes", code: "THREW" });
}

/** The error for a script that gave no result in the time one run has, or the error itself when it says something else. */
export function scriptTookTooLong(error) {
  const said = String(error?.message || error);
  const seconds = said.match(/no result within (\d+(?:\.\d+)?)\s?s\b|did not settle within (\d+)s/)?.slice(1).find(Boolean);
  if (!seconds) return error;
  // The extension says this of a page that gave no answer from before the script came, and it keeps the script from
  // beginning when the page comes free. A Mac at its limit can also take so long to wake a page that was left alone, so
  // nobody says that it is stuck.
  if (/has not begun the script/.test(said)) {
    return Object.assign(new Error(
      `Nothing ran. The page gave no answer for ${seconds} s: it is stuck, a dialog of its own (confirm, alert, prompt) is open, or this Mac is very busy. ` +
      "The script will not run later either, so you can send it again. If the page stays silent, close the tab with safari_close_tab and open the address again."
    ), { ran: "no", code: "BUSY", cause: error });
  }
  return Object.assign(new Error(
    `The script gave no result in ${seconds} s. It may still be running in the page, but its result is lost, and it was not run again. ` +
    "For longer work start it and return at once, (async () => { window.done = await work() })(); 1, and then wait with " +
    'safari_run_script {steps:[{do:"wait", js:"window.done"}]}.'
  ), { ran: "maybe", code: "SCRIPT_RUNNING", cause: error });
}
