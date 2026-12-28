// safari_snapshot diff mode (idea from PR #201 by @fahadjibransheikh). After a click or a fill an
// agent usually needs only what changed, and a full snapshot costs it the whole page again.
//
// A snapshot is cut into lines at line breaks and before block tags. A short row of a list or a table
// stays one line when a button in it has others like it on the page: "Delete" alone does not say whose
// it is. Lines are compared as a multiset, first whole and then without their refs, and of the lines
// with the same words those belong together that stand between the same lines.
//
// An element keeps its ref while it is on the page and in its row (snapshot-refs.js), so the same words
// with another ref (~) mean one of two things. The page made that element anew, or its row, and the
// earlier ref leads nowhere. Or a ref the agent knows has other words now: such a line is always shown.
// On another page, and with an extension from before refs were kept, not one earlier ref is left. Then
// the words alone are compared, and the first line says so.
// Added lines carry their refs, which the agent can use. Removed lines are shown without.

const MAX_TABS_REMEMBERED = 50;
const MAX_REMOVED_SHOWN = 50;
const MAX_REMADE_SHOWN = 10;
const MAX_ROW_CHARS = 400;

const _BLOCK_START = /(?=<(?:li|p|h[1-6]|form|section|article|nav|header|footer|main|aside|dialog|ul|ol|button|label|tr|td|th|div|dt|dd|figure|fieldset|details|summary|[a-z]\w*-[\w-]*)\b)/;
const _TAG = /<\/?([a-z][\w-]*)[^>]*>/gi;
// A cell with an id or a role has a tag of its own; a bare one is only its words, and its row one line.
const _CELL = /^<(?:(?:t[dh]|dd)\b|[^>]* role="(?:grid)?cell")/;
const _ROW_START = /^<(?:(?:li|tr|article)\b|[^>]* role="(?:row|listitem|article)")/;
// ref="3_12" from the extension, ref=3_12 from the AppleScript snapshot.
const _REF = / ?\bref=("[^"]*"|\S+)/g;

const _withoutRefs = (line) => line.replace(_REF, "").trim();

// A line and what is compared of it: without the tags that close at its end, which tell of the lines
// around it, and then without its refs. A `ref=` inside an address of the page is no ref.
function _line(text) {
  const whole = text.replace(/(?:\s*<\/[\w-]+>)+$/, "");
  const refs = text.includes("ref=") ? Array.from(text.matchAll(/<[\w-]+ ref="([^"]+)"|^ref=(\S+)/g), (m) => m[1] || m[2]) : [];
  return { text, whole, words: refs.length ? _withoutRefs(whole) : whole, refs };
}

// The lines of a part of a snapshot. A cell without a button goes on in the line of the words before it: "Haifa" says
// little without its number, and the number nothing without Haifa.
function _linesIn(part) {
  const lines = [];
  for (const piece of part.split(_BLOCK_START)) {
    const goesOn = lines.length > 0 && _CELL.test(piece) && ![lines.at(-1), piece].some((one) => one.includes("ref="));
    if (goesOn) lines.push(lines.pop() + piece);
    else lines.push(piece);
  }
  return lines.map((line) => _line(line.trim())).filter((line) => line.whole);
}

// From where to where the rows of lists and tables go that are short and hold no other row.
function _shortRows(text) {
  const rows = [];
  const open = [];
  for (const { 0: tag, 1: name, index } of text.matchAll(_TAG)) {
    if (tag.endsWith("/>")) continue;
    if (tag[1] !== "/") {
      open.push({ name, from: index, isRow: _ROW_START.test(tag), holdsRow: false });
      continue;
    }
    const at = open.findLastIndex((one) => one.name === name);
    if (at < 0) continue;
    const [row] = open.splice(at);
    if (!row.isRow) continue;
    for (const outer of open) outer.holdsRow = true;
    const to = index + tag.length;
    if (!row.holdsRow && to - row.from <= MAX_ROW_CHARS) rows.push([row.from, to]);
  }
  return rows;
}

// A snapshot in its lines, those of one row together: a list item, or what stands between two line
// breaks, as a table row and a card do. Where a button comes twice between two line breaks, they are
// no row.
function _rowsOf(snapshot) {
  const text = String(snapshot);
  const rows = [];
  const add = (part, isRow) => {
    const lines = _linesIn(part);
    const controls = lines.filter((line) => line.refs.length).map((line) => line.words);
    if (isRow || (part.length <= MAX_ROW_CHARS && new Set(controls).size === controls.length)) rows.push(lines);
    else rows.push(...lines.map((line) => [line]));
  };
  let at = 0;
  for (const [from, to] of [..._shortRows(text), [text.length, text.length]]) {
    for (const line of text.slice(at, from).split("\n")) add(line, false);
    add(text.slice(from, to).replace(/\s*\n\s*/g, " "), true);
    at = to;
  }
  return rows.filter((row) => row.length);
}

// The words of buttons and links that a snapshot shows more than once.
function _saidTwice(rows) {
  const [said, twice] = [new Set(), new Set()];
  for (const { words, refs } of rows.flat()) if (refs.length) (said.has(words) ? twice : said).add(words);
  return twice;
}

const _asOne = (row) => _line(row.map((line) => line.text).join(" "));

// The lines to compare, and for each the nearest one on both sides that is there only once.
function _linesOf(rows, twice) {
  const lines = rows.flatMap((row) => (row.length > 1 && row.some(({ text, words, refs }) => _CELL.test(text) || (refs.length && twice.has(words))) ? [_asOne(row)] : row));
  const byWords = _byKey(lines, (line) => line.words);
  for (const [side, order] of [["front", lines], ["behind", lines.toReversed()]]) {
    let near = "";
    for (const line of order) {
      line[side] = near;
      if (byWords.get(line.words).length === 1) near = line.words;
    }
  }
  return lines;
}

// The lines by what `keyOf` says of them, the first one first.
function _byKey(lines, keyOf) {
  const queues = new Map();
  for (const line of lines) {
    const key = keyOf(line);
    if (queues.has(key)) queues.get(key).push(line);
    else queues.set(key, [line]);
  }
  return queues;
}

// Which line of `before` each line of `now` was, and which of `before` are gone.
function _pair(before, now) {
  const gone = new Set(before);
  const was = new Map();
  for (const keyOf of [
    (line) => line.whole,
    (line) => `${line.front}\n${line.words}\n${line.behind}`,
    (line) => `${line.front}\n${line.words}`,
    (line) => `${line.words}\n${line.behind}`,
    (line) => line.words,
  ]) {
    const queues = _byKey(gone, keyOf);
    for (const line of now) {
      const earlier = was.has(line) ? undefined : queues.get(keyOf(line))?.shift();
      if (!earlier) continue;
      was.set(line, earlier);
      gone.delete(earlier);
    }
  }
  return { was, gone: [...gone] };
}

export function diffSnapshots(previous, current) {
  const both = [previous, current].map(_rowsOf);
  const twice = new Set(both.flatMap((rows) => [..._saidTwice(rows)]));
  const [before, now] = both.map((rows) => _linesOf(rows, twice));
  const known = new Set(before.flatMap((line) => line.refs));
  // A ref begins with the number of its page.
  const pages = new Set([...known].map((ref) => ref.split("_")[0]));
  const allNew = known.size > 0 && !now.some((line) => line.refs.some((ref) => pages.has(ref.split("_")[0])));
  const note = allNew ? " Earlier refs are gone: find gives an element's new one." : "";

  const { was, gone } = _pair(before, now);
  const shown = [];
  let added = 0;
  let remade = 0;
  let unshown = 0;
  for (const line of now) {
    const earlier = was.get(line);
    if (!earlier) {
      added++;
      shown.push(`+ ${line.text}`);
    } else if (earlier.whole !== line.whole && !allNew) {
      remade++;
      const reused = line.refs.some((ref, i) => known.has(ref) && ref !== earlier.refs[i]);
      if (reused || remade - unshown <= MAX_REMADE_SHOWN) shown.push(`~ ${line.text}`);
      else unshown++;
    }
  }
  if (unshown) shown.push(`~ … ${unshown} more lines have the same words and a new ref: find shows it`);
  if (!added && !gone.length && !remade) return `${_leftOut(current)}No changes since the previous snapshot.${note}`;
  shown.push(...gone.slice(0, MAX_REMOVED_SHOWN).map((line) => `- ${_withoutRefs(line.text)}`));
  if (gone.length > MAX_REMOVED_SHOWN) shown.push(`- … ${gone.length - MAX_REMOVED_SHOWN} more removed lines`);
  const counts = `(${added} added, ${gone.length} removed${remade ? `, ${remade} with a new ref` : ""})`;
  return `Changes since the previous snapshot ${counts}${note ? `.${note}` : ":"}\n${shown.join("\n")}`;
}

// --- What a snapshot reply holds -------------------------------------------------------------
// A content page snapshots to 20-35K characters (Wikipedia: 32,676), most of it text the agent
// does not act on. Two ways to get less: `find` returns only the lines that mention what the
// agent is looking for, and a cap cuts a long reply at a line break and says so.

export const SNAPSHOT_DEFAULT_MAX_CHARS = 25000;
const FIND_MAX_LINES = 40;
const FIND_LINE_CHARS = 500;

const _WRITTEN = { "&lt;": "<", "&gt;": ">", "&quot;": '"', "&amp;": "&" };
const _plain = (line) => line.replace(/&(?:lt|gt|quot|amp);/g, (written) => _WRITTEN[written]);

function _around(line, at) {
  if (line.length <= FIND_LINE_CHARS) return line;
  const from = Math.max(0, Math.min(at - 200, line.length - FIND_LINE_CHARS));
  const to = from + FIND_LINE_CHARS;
  return `${from > 0 ? "…" : ""}${line.slice(from, to)}${to < line.length ? "…" : ""}`;
}

// What the walk of a page left out, no filter sees: without a word of it "No line contains" says that it is not on the page.
const _leftOut = (text) => /\[Snapshot incomplete: [^\n]*\]\n/.exec(text)?.[0] ?? "";
// A tab without elements, such as a PDF, has one line instead that says what it shows and what reads it.
const _isNotice = (text) => /^\[This [^\n]*\]$/.test(text);

/**
 * The snapshot lines that contain `query` (case-insensitive; `a|b` matches either), each with its
 * refs, so an agent that knows what it wants skips the rest of the page. A row is shown whole when the
 * line alone would say too little: a name without its buttons, or one "Delete" of many.
 */
export function findInSnapshot(text, query) {
  const needles = String(query).split("|").map((s) => s.trim().toLowerCase()).filter(Boolean);
  if (!needles.length || _isNotice(text)) return String(text);
  // The words as the page shows them: a snapshot writes < > & " of the page as &lt; and so on.
  const placeIn = (line) => {
    const lower = _plain(line).toLowerCase();
    const places = needles.map((needle) => lower.indexOf(needle)).filter((at) => at >= 0);
    return places.length ? Math.min(...places) : -1;
  };
  const rows = _rowsOf(text);
  const twice = _saidTwice(rows);
  const found = [];
  let total = 0;
  for (const row of rows) {
    const hits = row.filter(({ text: line }) => placeIn(line) >= 0);
    const saysTooLittle = ({ words, refs }) => (refs.length ? twice.has(words) : row.some((other) => other.refs.length));
    for (const { text: line } of row.length > 1 && hits.some(saysTooLittle) ? [_asOne(row)] : hits) {
      total++;
      if (found.length < FIND_MAX_LINES) found.push(_around(line, placeIn(line)));
    }
  }
  const shown = needles.join('" or "');
  if (!total) return `${_leftOut(text)}No line of the snapshot contains "${shown}". Try other words, or take the snapshot without find.`;
  const more = total > found.length ? ` (first ${found.length} shown; narrow the words or add selector)` : "";
  return `${_leftOut(text)}${total} line${total === 1 ? " contains" : "s contain"} "${shown}"${more}:\n${found.join("\n")}`;
}

// --- interactiveOnly: what the agent can act on ----------------------------------------------
// Most of a content page's snapshot is prose around its links. An agent that wants to act needs
// each element that carries a ref with its own label, and the headings that place them.
// Two formats: the extension's markup (<a ref="3_5" href="/x">Text</a>) and the AppleScript
// fallback's lines (ref=3_5 link "Text" href="…"), where text and headings carry refs too.
const _REF_ELEMENT = /<([a-z][\w-]*) ref=("[^"]*"|[^\s>]+)([^>]*)>([^<]*)/gi;
const _HEADING_TAG = /^<h[1-6]\b[^>]*>/i;
const _FALLBACK_LINE = /^ref=\S+ (\S+)/;
const _FALLBACK_NOT_ACTIONABLE = new Set(["text", "paragraph", "generic", "img", "image", "listitem", "list", "presentation", "none"]);
const INTERACTIVE_LABEL_CHARS = 80;

// The value of attribute `name` in the attribute text of a snapshot tag, or undefined.
function _attr(attrs, name) {
  const m = attrs.match(new RegExp(` ${name}="([^"]*)"`));
  return m ? m[1] : undefined;
}

function _dropAttr(attrs, name) {
  return attrs.replace(new RegExp(` ${name}="[^"]*"`), "");
}

// What a row says beside its controls.
function _besideControls(row) {
  const words = _asOne(row).text.replace(_ROW_START, "<").replace(/<([a-z][\w-]*) ref=[^>]*?(?:\/>|>.*?<\/\1>)/gi, " ")
    .replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
  return /[\p{L}\p{N}]/u.test(words) ? words : "";
}

export function interactiveOnly(text) {
  if (_isNotice(text)) return text;
  const rows = _rowsOf(text).map((row) => ({ row, said: [], controls: [] }));
  let elements = 0;
  for (const { row, said, controls } of rows) {
    const control = (line) => { said.push(line); controls.push(line); };
    for (const { text: line } of row) {
      const fallback = line.match(_FALLBACK_LINE);
      if (fallback) {
        if (_FALLBACK_NOT_ACTIONABLE.has(fallback[1])) continue;
        if (fallback[1] !== "heading") elements++;
        control(line.length > 300 ? `${line.slice(0, 300)}…` : line);
        continue;
      }
      // A heading line with no control of its own stays, cut short, to say where things are.
      if (_HEADING_TAG.test(line) && !/ ref=/.test(line)) {
        const words = line.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
        if (words) said.push(`# ${words.slice(0, INTERACTIVE_LABEL_CHARS)}`);
        continue;
      }
      for (const m of line.matchAll(_REF_ELEMENT)) {
        elements++;
        control(_control(m));
      }
    }
  }
  if (!elements) return "No element on this part of the page can be clicked or typed into. Take the snapshot without interactiveOnly to read it.";
  const out = [];
  // "Delete" in each of many rows does not say whose it is: the words of its row do.
  const times = _byKey(rows.flatMap(({ controls }) => controls), _withoutRefs);
  for (const { row, said, controls } of rows) {
    const heading = said.findIndex((line) => line.startsWith("# "));
    const areMany = controls.length > 0 && controls.every((line) => times.get(_withoutRefs(line)).length > 1);
    const words = areMany && heading < 0 ? _besideControls(row) : "";
    if (words) said.unshift(`# ${words.slice(0, INTERACTIVE_LABEL_CHARS)}`);
    // The first heading names its card, also from behind a button. The ones after it stay in front of their own controls:
    // a short page can be one row, and the switches of its settings have no other name.
    else if (heading > 0) said.unshift(...said.splice(heading, 1));
    out.push(...said);
  }
  return `${_leftOut(text)}${elements} element${elements === 1 ? "" : "s"} you can act on, by ref (a named link's address is left out: find shows it; # lines are headings, or the words of a row):\n${out.join("\n")}`;
}

// One control as interactiveOnly shows it, from a match of _REF_ELEMENT.
function _control(m) {
  const label = m[4].replace(/\s+/g, " ").trim();
  let attrs = m[3].replace(/\/$/, "");
  // A field's own name: the words inside a list are what is chosen in it, not what it is.
  const fieldName = _attr(attrs, "label");
  const aria = _attr(attrs, "aria-label") ?? fieldName;
  // A title repeats a name the control already has; with no other name, it is the name.
  if (label || aria !== undefined) attrs = _dropAttr(attrs, "title");
  const named = (Boolean(label) && m[1].toLowerCase() !== "select") || aria !== undefined || _attr(attrs, "title") !== undefined;
  // A control with a name of its own is clicked by its ref: its address was half of these
  // lines (Wikipedia 17,920 characters with it, 10,695 without).
  if (named) attrs = _dropAttr(attrs, "href");
  // Next to a name or an address, an id (Wikipedia's "mwCg") adds nothing.
  if (named || _attr(attrs, "href") !== undefined) attrs = _dropAttr(attrs, "id");
  if (aria !== undefined && _attr(attrs, "placeholder") === aria) attrs = _dropAttr(attrs, "placeholder");
  return `<${m[1]} ref=${m[2]}${attrs}>${label.length > INTERACTIVE_LABEL_CHARS ? `${label.slice(0, INTERACTIVE_LABEL_CHARS)}…` : label}`;
}

/** `text` cut at a line break before `maxChars`, with a note saying what was left out and how to get it. */
export function capSnapshot(text, maxChars = SNAPSHOT_DEFAULT_MAX_CHARS) {
  const s = String(text);
  const limit = Math.floor(Number(maxChars));
  if (!Number.isFinite(limit) || limit <= 0 || s.length <= limit) return s;
  const lineEnd = s.lastIndexOf("\n", limit);
  const cut = lineEnd >= limit / 2 ? lineEnd : limit;
  return `${s.slice(0, cut)}\n[Snapshot cut at ${cut} of ${s.length} characters. Refs further down still work but are not shown here: narrow with selector, look one up with find, or raise maxChars.]`;
}

// The last snapshot of each (session, tab, selector), newest kept, so a diff has a base.
export function createSnapshotMemory(limit = MAX_TABS_REMEMBERED) {
  const last = new Map();
  return {
    // Stores `text` under `key` and returns what was stored there before (undefined if nothing).
    swap(key, text) {
      const previous = last.get(key);
      last.delete(key);
      last.set(key, text);
      if (last.size > limit) last.delete(last.keys().next().value);
      return previous;
    },
    get size() {
      return last.size;
    },
    has: (key) => last.has(key),
  };
}

// The base of safari_snapshot diff:true for this process. In HTTP mode every session's server
// shares it; the key carries the session.
export const lastSnapshots = createSnapshotMemory();
