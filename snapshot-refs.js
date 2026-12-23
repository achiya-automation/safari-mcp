// Which ref belongs to which element, for as long as a page lives.
//
// An element keeps the ref it was given. The next snapshot shows it again, so safari_snapshot
// diff:true has only what changed, and a ref from an earlier look still works. Every lookup finds
// the element by an attribute, and the page can spoil that: it clones an element together with it (a
// new row from the row before), and it takes it off (a morph that makes the page what the server
// sent). So a book in the page knows which element was given which ref, and the attributes follow the
// book: in each snapshot, and before a lookup. A click and a fill look from another JavaScript world,
// which cannot see the book. An event reaches every world of a page, so a lookup asks with one, whose
// `data` is the ref or its selector.
//
// A number is given once in a page, also when its element is gone: such a ref then leads nowhere, and
// a copy of the element does not take its place. A ref begins with the number of the snapshot that
// first saw its page. So a ref of the page before is never taken for one of this page, as long as
// every page gets a number nobody has seen yet (getNextSnapshotGen in safari.js).
//
// The extension runs the same function (background.js, "snapshot"), and test/snapshot-refs.test.mjs
// holds the two together.

/* global window, document, InputEvent -- openRefBook runs in the page. */

/**
 * Runs in the page at the start of a snapshot, and returns what gives an element its ref.
 * @param {number} first the number of this snapshot
 * @param {string} frame the name of this document among the documents of its page: "" for the page
 *   itself, a name of its own and "_" in a frame
 * @returns {(el: Element) => string}
 */
export function openRefBook(first, frame) {
  const MARK = "data-mcp-ref";
  let book = window.__mcpRefBook;
  if (!book || book.page !== document) {
    const refs = new WeakMap();
    let start = first + "_" + frame;
    let given = 0;
    /* A snapshot that Safari ran in another world of this page may have opened a book there with the same number. */
    if (!document.dispatchEvent(new InputEvent("__mcp_ref", { data: start + "1", cancelable: true }))) {
      start += Math.random().toString(36).slice(2, 9) + "_";
    }
    const setMark = (el) => {
      const ref = refs.get(el) || null;
      if (el.getAttribute(MARK) === ref) return;
      if (ref) el.setAttribute(MARK, ref);
      else el.removeAttribute(MARK);
    };
    const answer = (event) => {
      const ref = (/^(?:\[data-mcp-ref=")?(\d+_[\w-]+)(?:"\])?$/.exec(event.data) || [])[1];
      if (!ref || event.defaultPrevented) return;
      /* A ref that another document gave can only be here on a copy: the mark goes. */
      if (ref.slice(0, ref.lastIndexOf("_") + 1) === start) event.preventDefault();
      const shadowOf = window.__mcpGetShadowRoot || ((el) => el.shadowRoot);
      const look = (root) => {
        for (const el of root.querySelectorAll("*")) {
          if (refs.get(el) === ref || el.getAttribute(MARK) === ref) setMark(el);
          const shadow = shadowOf(el);
          if (shadow) look(shadow);
        }
      };
      look(document);
    };
    book = window.__mcpRefBook = {
      page: document,
      open() {
        /* Each time: document.open() takes the listeners of a page away, and the same one is not added twice. */
        document.addEventListener("__mcp_ref", answer);
        document.querySelectorAll("[" + MARK + "]").forEach(setMark);
      },
      refOf(el) {
        if (!refs.has(el)) refs.set(el, start + ++given);
        setMark(el);
        return refs.get(el);
      },
    };
  }
  book.open();
  return book.refOf;
}
