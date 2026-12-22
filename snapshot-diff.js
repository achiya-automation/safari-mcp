// safari_snapshot diff mode (idea from PR #201 by @fahadjibransheikh). After a click or a fill an
// agent usually needs only what changed, and a full snapshot costs it the whole page again.
//
// A snapshot is cut into lines at line breaks and before block tags, and lines are compared as a
// multiset, first whole and then without their refs. An element keeps its ref while it is on the
// page (snapshot-refs.js), so the same words with another ref (~) mean one of two things. The page
// made that element anew, and its earlier ref leads nowhere. Or it filled its elements in another
// order, as a list does that reuses its rows, and a ref the agent knows now has other words: such a
// line is always shown. When not one earlier ref is left (another page, or an extension from before
// refs were kept), the words alone are compared and the first line says so.
// Added lines carry their refs, which the agent can use. Removed lines are shown without.

const MAX_TABS_REMEMBERED = 50;
const MAX_REMOVED_SHOWN = 50;
const MAX_REMADE_SHOWN = 10;

const _BLOCK_START = /\n|(?=<(?:li|p|h[1-6]|form|section|article|nav|header|footer|main|aside|dialog|ul|ol|button|label|tr)\b)/;
// ref="3_12" from the extension, ref=3_12 from the AppleScript snapshot.
const _REF = / ?\bref=("[^"]*"|\S+)/g;

export function snapshotLines(text) {
  return String(text).split(_BLOCK_START).map((line) => line.trim()).filter(Boolean);
}

export function withoutRefs(line) {
  return line.replace(_REF, "").trim();
}

// The refs of a line in their order. A `ref=` inside an address of the page is none of them.
function _refsOf(line) {
  return Array.from(line.matchAll(/<[\w-]+ ref="([^"]+)"|^ref=(\S+)/g), (m) => m[1] || m[2]);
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

export function diffSnapshots(previous, current) {
  const before = snapshotLines(previous);
  const now = snapshotLines(current);
  const known = new Set(before.flatMap(_refsOf));
  const allNew = known.size > 0 && !now.flatMap(_refsOf).some((ref) => known.has(ref));
  const note = allNew ? " Earlier refs are gone: find gives an element's new one." : "";

  const whole = _byKey(before, (line) => line);
  const changed = now.filter((line) => whole.get(line)?.shift() === undefined);
  const words = _byKey([...whole.values()].flat(), withoutRefs);
  const shown = [];
  let added = 0;
  let remade = 0;
  let unshown = 0;
  for (const line of changed) {
    const earlier = words.get(withoutRefs(line))?.shift();
    if (earlier === undefined) {
      added++;
      shown.push(`+ ${line}`);
    } else if (!allNew) {
      remade++;
      const refs = _refsOf(earlier);
      const reused = _refsOf(line).some((ref, i) => known.has(ref) && ref !== refs[i]);
      if (reused || remade - unshown <= MAX_REMADE_SHOWN) shown.push(`~ ${line}`);
      else unshown++;
    }
  }
  if (unshown) shown.push(`~ … ${unshown} more lines have the same words and a new ref: find shows it`);
  const removed = [...words].flatMap(([key, lines]) => lines.map(() => `- ${key}`));
  if (!added && !removed.length && !remade) return `No changes since the previous snapshot.${note}`;
  shown.push(...removed.slice(0, MAX_REMOVED_SHOWN));
  if (removed.length > MAX_REMOVED_SHOWN) shown.push(`- … ${removed.length - MAX_REMOVED_SHOWN} more removed lines`);
  const counts = `(${added} added, ${removed.length} removed${remade ? `, ${remade} with a new ref` : ""})`;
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

/**
 * The snapshot lines that contain `query` (case-insensitive; `a|b` matches either), each with its
 * refs, so an agent that knows what it wants skips the rest of the page.
 */
export function findInSnapshot(text, query) {
  const needles = String(query).split("|").map((s) => s.trim().toLowerCase()).filter(Boolean);
  if (!needles.length) return String(text);
  const found = [];
  let total = 0;
  for (const line of snapshotLines(text)) {
    // The words as the page shows them: a snapshot writes < > & " of the page as &lt; and so on.
    const lower = _plain(line).toLowerCase();
    let at = -1;
    for (const needle of needles) {
      const i = lower.indexOf(needle);
      if (i >= 0 && (at < 0 || i < at)) at = i;
    }
    if (at < 0) continue;
    total++;
    if (found.length < FIND_MAX_LINES) found.push(_around(line, at));
  }
  const shown = needles.join('" or "');
  if (!total) return `No line of the snapshot contains "${shown}". Try other words, or take the snapshot without find.`;
  const more = total > found.length ? ` (first ${found.length} shown; narrow the words or add selector)` : "";
  return `${total} line${total === 1 ? " contains" : "s contain"} "${shown}"${more}:\n${found.join("\n")}`;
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

export function interactiveOnly(text) {
  const out = [];
  let elements = 0;
  for (const line of snapshotLines(text)) {
    const fallback = line.match(_FALLBACK_LINE);
    if (fallback) {
      if (_FALLBACK_NOT_ACTIONABLE.has(fallback[1])) continue;
      if (fallback[1] !== "heading") elements++;
      out.push(line.length > 300 ? `${line.slice(0, 300)}…` : line);
      continue;
    }
    // A heading line with no control of its own stays, cut short, to say where things are.
    if (_HEADING_TAG.test(line) && !/ ref=/.test(line)) {
      const words = line.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
      if (words) out.push(`# ${words.slice(0, INTERACTIVE_LABEL_CHARS)}`);
      continue;
    }
    for (const m of line.matchAll(_REF_ELEMENT)) {
      elements++;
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
      out.push(`<${m[1]} ref=${m[2]}${attrs}>${label.length > INTERACTIVE_LABEL_CHARS ? `${label.slice(0, INTERACTIVE_LABEL_CHARS)}…` : label}`);
    }
  }
  if (!elements) return "No element on this part of the page can be clicked or typed into. Take the snapshot without interactiveOnly to read it.";
  return `${elements} element${elements === 1 ? "" : "s"} you can act on, by ref (a named link's address is left out: find shows it; # lines are headings):\n${out.join("\n")}`;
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
