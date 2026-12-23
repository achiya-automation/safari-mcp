// What an editor holds, all of it, and where that parts from what it should hold: the two questions of safari_verify_state.
// safari_extract_tables reads the cells of a table with shownText too.
//
// They run in the page, as one line, so they have no comment that ends with its line.
/* global getComputedStyle -- the page's own. */

/**
 * The text a page shows inside an element, with a break wherever the page puts one: `textContent` has none between two
 * paragraphs or at a <br>, so "First line" and "Second line" read as "First lineSecond line". `innerText` has them, but not
 * in a tab that Safari has never drawn. An emoji drawn as a picture carries the character as its `alt`, in some chats its
 * name (:tada:). Any other picture is no text.
 */
export function shownText(node) {
  if (node.nodeType === 3) return node.nodeValue;
  if (node.nodeType !== 1 || /^(SCRIPT|STYLE|TEMPLATE|NOSCRIPT)$/.test(node.nodeName)) return "";
  if (node.nodeName === "BR") return "\n";
  if (node.nodeName === "IMG") {
    /* The digits belong to emoji like 1\uFE0F\u20E3, and are none by themselves. */
    return /^(?![\d#*]+$)[\p{Extended_Pictographic}\p{Emoji_Component}]+$|^:[\w+-]+:$/u.test(node.alt) ? node.alt : "\n";
  }
  const { display } = getComputedStyle(node);
  if (display === "none") return "";
  let text = "";
  for (const child of node.childNodes) text += shownText(child);
  return /^(inline|contents|ruby)/.test(display) ? text : `\n${text}\n`;
}

/**
 * The text of a ProseMirror document: what the editor will send, whatever its page shows. Only what stands inside a line
 * and is no text, like a mention or a date, is read from `page`, the editor's element: its words are in attributes, and
 * every app has other names for those.
 */
export function docText(doc, page) {
  const drawn = new Map(Array.from(page.querySelectorAll("*"), (el) => [el.pmViewDesc && el.pmViewDesc.node, el]));
  const read = (node) => {
    if (node.isText) return node.text;
    if (node.isLeaf) {
      if (node.type.spec.leafText) return node.type.spec.leafText(node);
      return node.isInline && drawn.has(node) ? shownText(drawn.get(node)) : "\n";
    }
    let text = "";
    node.forEach((child) => { text += read(child); });
    return node.isBlock ? `\n${text}\n` : text;
  };
  return read(doc);
}

/**
 * "" when the whole of two texts is the same, otherwise a sentence that says where they first part. White space counts as
 * one space unless `exact`: an editor makes paragraphs of line breaks, and no-break spaces of two spaces in a row. The
 * characters without a width that editors put into an empty line, or beside a mention, do not count then either.
 */
export function textDiff(wanted, held, exact) {
  const fold = (text) => text.replace(/[\u200B\u2060\uFEFF]/g, "").replace(/\s+/g, " ").trim();
  const want = exact ? wanted : fold(wanted);
  const have = exact ? held : fold(held);
  if (want === have) return "";
  const count = (text) => `${text.length} character${text.length === 1 ? "" : "s"}`;
  const from = (text) => JSON.stringify(text.length > 40 ? `${text.slice(0, 40)}\u2026` : text);
  if (!have) return "The field is empty.";
  if (!want) return `The field should be empty, and holds ${count(have)}: ${from(have)}.`;
  let at = 0;
  while (want[at] === have[at]) at++;
  /* An emoji is two characters to a script, and is not cut in half. */
  if (/[\uDC00-\uDFFF]/.test(want[at] || have[at]) && at) at--;
  if (fold(want) === fold(have)) return `Only white space differs, from character ${at + 1}.`;
  const start = have.indexOf(want);
  if (start >= 0) {
    const before = have.slice(0, start).trim();
    const after = have.slice(start + want.length).trim();
    const more = [before && `${count(before)} before it, ${from(before)}`, after && `${count(after)} after it, ${from(after)}`];
    return `The whole text is there, but not alone: ${more.filter(Boolean).join(", and ")}.`;
  }
  if (at === have.length) return `The field ends after character ${at}. Missing: ${from(want.slice(at))}.`;
  return `The first difference is at character ${at + 1}: expected ${from(want.slice(at))}, the field holds ${from(have.slice(at))}.`;
}

export const PAGE_EDITOR_TEXT_JS = `${shownText}\n${docText}\n${textDiff}\n`;
