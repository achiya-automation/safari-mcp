// How safari_scroll_to_element finds a text: the page goes down until the words are there to be seen.
//
// The page is asked for one look and at most one step, and answers at once. The waits and the deadline
// stand outside the page. As one long script in the page the search was cut off after six seconds,
// whatever time the call had named. It was begun a second time beside itself, and it scrolled on after
// the agent had been told that it had failed.
//
// The extension runs the same two functions (background.js, scroll_to_element), and
// test/scroll-to-element.test.mjs holds them together.
/* global window, document, innerWidth, innerHeight, getComputedStyle -- lookForText runs in the page. */

/**
 * In the page: brings the words into sight, or else goes one step down.
 *
 * { found } holds the words with what stands around them. { moved } says that it went down, and
 * { hidden } that the words are on the page where nobody sees them. With neither of the first two there
 * is nothing more to scroll. { above } says that something had been scrolled down before.
 *
 * Safari gets it as one line, so no comment in it may end with its line.
 */
export function lookForText(text, block) {
  /* As a person reads: a line break or several spaces are one space, and marks that nobody sees are nothing. */
  const plain = (s) => s.replace(/[\u00ad\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g, "").replace(/\s+/g, " ");
  const want = plain(String(text)).trim();
  const shadowOf = window.__mcpGetShadowRoot || ((el) => el.shadowRoot);
  const holderOf = (node) => node.parentElement || node.getRootNode().host || node.ownerDocument.defaultView?.frameElement;
  /* What a web component was given stands where the component puts it. */
  const around = (el) => el.assignedSlot || holderOf(el);
  /* Every word of the page in its order, with a border between the pieces it is made of, and whatever may scroll. */
  const nodes = [], starts = [], rooms = new Set();
  let all = "";
  const walk = (parent) => {
    for (let node = parent.firstChild; node; node = node.nextSibling) {
      if (node.nodeType === 3) {
        const words = plain(node.data);
        if (!words) continue;
        nodes.push(node);
        starts.push(all.length + 1);
        all += "\u0001" + words;
      } else if (node.nodeType === 1 && !/^(?:script|style|noscript|template|textarea)$/i.test(node.nodeName)) {
        if (node.clientHeight > 99) rooms.add(node);
        const inside = shadowOf(node);
        if (inside) walk(inside);
        if (/^i?frame$/i.test(node.nodeName) && node.clientHeight > 1) enter(node.contentDocument);
        walk(node);
      }
    }
  };
  const enter = (its) => {
    if (!its?.body) return;
    rooms.add(its.scrollingElement || its.documentElement).add(its.body);
    walk(its.body);
  };
  enter(document);

  const place = (at) => {
    let i = starts.length - 1;
    while (starts[i] > at) i--;
    const { data } = nodes[i];
    let from = 0, to = data.length - 1;
    while (from < to) {
      const middle = (from + to) >> 1;
      if (plain(data.slice(0, middle + 1)).length > at - starts[i]) to = middle; else from = middle + 1;
    }
    return { node: nodes[i], at: from };
  };
  const isDrawn = (range, holder) => {
    const box = range.getBoundingClientRect();
    let el = holder;
    while (el && getComputedStyle(el).display === "contents") el = around(el);
    return box.width > 0 && box.height > 0 && !/hidden|collapse/.test(getComputedStyle(holder).visibility) && el?.checkVisibility?.() !== false;
  };
  /* Inside the window, and not cut off or folded to nothing by what holds the words. */
  const inSight = (range, holder) => {
    const view = holder.ownerDocument.defaultView;
    let { left, right, top, bottom } = range.getBoundingClientRect();
    const cut = (room) => {
      left = Math.max(left, room.left);
      right = Math.min(right, room.right);
      top = Math.max(top, room.top);
      bottom = Math.min(bottom, room.bottom);
    };
    cut({ left: 0, right: view.innerWidth, top: 0, bottom: view.innerHeight });
    let placed = "";
    for (let el = holder; el && !/^(?:body|html)$/i.test(el.nodeName) && placed !== "fixed"; el = around(el)) {
      const { overflowX, position, display } = getComputedStyle(el);
      /* What is placed elsewhere on the page is not cut off by the element it is written in. */
      if (placed === "absolute" && position === "static") continue;
      if (/hidden|clip|auto|scroll/.test(overflowX) && display !== "inline") cut(el.getBoundingClientRect());
      placed = position;
    }
    return right - left >= 2 && bottom - top >= 2;
  };
  const bring = (range, el, holder) => {
    const stood = [];
    for (let up = el; up; up = around(up)) stood.push([up, up.scrollLeft, up.scrollTop]);
    el.scrollIntoView({ block: block || "center", inline: "nearest", behavior: "instant" });
    /* The words may stand far down in one long block, as in a log or a letter. */
    const its = el.ownerDocument, view = its.defaultView;
    for (let up = el; up && up.ownerDocument === its; up = around(up)) {
      const isPage = up === its.documentElement;
      if (!isPage && (up.scrollHeight - up.clientHeight < 2 || getComputedStyle(up).overflowY === "visible")) continue;
      const box = range.getBoundingClientRect(), room = isPage ? { top: 0, bottom: view.innerHeight } : up.getBoundingClientRect();
      if (box.top >= room.top && box.bottom <= room.bottom) continue;
      (isPage ? view : up).scrollBy({ top: (box.top + box.bottom - room.top - room.bottom) / 2, behavior: "instant" });
    }
    if (inSight(range, holder)) return true;
    /* A place that no scrolling reaches. The page goes back to where it stood, and the search goes on from there. */
    for (const [up, left, top] of stood) if (up.scrollLeft !== left || up.scrollTop !== top) up.scrollTo({ left, top, behavior: "instant" });
    return false;
  };

  const letters = [...want].map((c) => (c === " " ? "[ \u0001]+" : c.replace(/[\\^$.*+?()[\]{}|]/, "\\$&")));
  const wanted = new RegExp(letters.join("\u0001*"), "gi");
  let hidden = false;
  for (let hit; want && (hit = wanted.exec(all)); wanted.lastIndex = hit.index + 1) {
    const before = all[hit.index - 1] || "", after = all[hit.index + hit[0].length] || "";
    /* "Order 15" does not mean "Order 150". */
    if (/\d\d/.test(before + want[0]) || /\d\d/.test(want.slice(-1) + after)) continue;
    const first = place(hit.index), last = place(hit.index + hit[0].length - 1);
    const holder = holderOf(first.node);
    /* What the page shows as "SIGN IN" may be written "Sign in". Otherwise large and small letters are as asked for. */
    if (hit[0].replaceAll(" ", "").replaceAll("\u0001", "") !== want.replace(/ /g, "") && !/case|capitalize/.test(getComputedStyle(holder).textTransform)) continue;
    const range = holder.ownerDocument.createRange();
    range.setStart(first.node, first.at);
    if (first.node.getRootNode() === last.node.getRootNode()) range.setEnd(last.node, last.at + 1);
    else range.setEnd(first.node, first.node.data.length);
    const el = range.commonAncestorContainer.nodeType === 1 ? range.commonAncestorContainer : holder;
    if (!isDrawn(range, holder) || !bring(range, el, holder)) {
      hidden = true;
      continue;
    }
    const words = plain(el.textContent).trim(), at = words.indexOf(want), from = at > 30 ? at - 15 : 0;
    return { found: (from ? "..." : "") + words.slice(from, from + 50).trim() };
  }

  /* Not here yet. A dialog over the page is scrolled before the page, and a large list before a small one. A page that
     is not meant to scroll comes last. */
  let over = document.elementFromPoint?.(innerWidth / 2, innerHeight / 2);
  while (over && getComputedStyle(over).position !== "fixed") over = around(over);
  const isPage = (el) => el === (el.ownerDocument.scrollingElement || el.ownerDocument.documentElement);
  const isShut = (el) => isPage(el) && [el.ownerDocument.documentElement, el.ownerDocument.body].some((one) => /hidden|clip/.test(getComputedStyle(one).overflowY));
  const above = [...rooms].some((el) => el.scrollTop > 0);
  const below = [...rooms].filter((el) => el.scrollHeight - el.clientHeight - el.scrollTop > 1 && (isPage(el) || /auto|scroll|overlay/.test(getComputedStyle(el).overflowY)))
    .map((el) => ({ el, turn: (over && !over.contains(el) ? 2 : 0) + (isShut(el) ? 1 : 0), size: el.clientWidth * el.clientHeight }))
    .sort((a, b) => a.turn - b.turn || b.size - a.size);
  for (const { el } of below) {
    const from = el.scrollTop;
    /* Not a whole window at once: a list may draw only the rows in view, and none may be missed. */
    el.scrollBy({ top: el.clientHeight * 0.8, behavior: "instant" });
    if (el.scrollTop > from) return { moved: true, hidden, above };
  }
  return { hidden, above };
}

/**
 * Looks until the words are there, until nothing more comes, or until the time is over.
 *
 * `look` asks the page, with lookForText. `busy(error)` tells a page that was only slow to answer from a
 * tab that is lost. `further` marks a call that goes on where another one stopped.
 */
export async function goToText({ look, busy, sleep, text, timeout, further }) {
  const until = Date.now() + timeout;
  let last = null, above = false, stands = 0;
  for (;;) {
    let silent = null;
    const seen = await look().catch((error) => {
      if (!busy(error)) throw error;
      silent = error;
    });
    if (seen?.found) return `Found and scrolled to: "${seen.found}"`;
    const now = Date.now();
    if (seen) {
      above = last ? above : Boolean(seen.above) && !further;
      last = seen;
      stands = seen.moved ? 0 : stands || now;
    }
    // A list at its end may have asked for more, and gets as long as a click waits for its element.
    if (now < until && !(seen && stands && now - stands >= 3000)) {
      await sleep(Math.min(300, until - now));
      continue;
    }
    if (!last) throw silent;
    if (last.moved) return `Timeout: text not found within ${timeout}ms. The page was not at its end yet: call again to go on from here.`;
    return `Text not found: ${text} (scrolled to the end).` +
      (last.hidden ? " These words are on the page, but hidden, for example in a closed menu or a folded part. Open that first." : "") +
      (above ? " The search went down from where the page stood. A list that draws only the rows in view may have it further up." : "");
  }
}
