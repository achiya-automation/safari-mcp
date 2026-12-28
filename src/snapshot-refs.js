// Which ref belongs to which element, for as long as a page lives: a ref leads to what the agent
// saw, or nowhere.
//
// The rule. An element keeps its ref while it is on the page, is called the same and its row says
// the same: its row is the table row, list item or article it stands in, or the part around it that
// has one like it beside it, or the words beside it where a list has no boxes; an element in no row
// keeps its ref by its name. Short numbers count only where no word tells the rows apart, so a clock,
// a price or "3 minutes ago" changes no ref; one like 1042 counts as a word. A ref that is used
// without another look is refused only when the page shows that it filled its rows anew: this row says
// now what another one said, another says what this one said, or it is one of several and nothing is
// left of what only this one said.
//
// Why the element alone is not enough: a page that fills a list by place (React without keys, a
// table that uses its rows again) keeps the button that was Alice's and writes Carol beside it. A
// look gives a new ref sooner than a use refuses one. In a look the agent has the new ref at once. A
// refusal costs it one look more, and it may have changed the row itself: by typing into it, or by a
// press that made "Following" of "Follow".
//
// What it cannot tell: one single thing in the place of another one (the next message in a reading
// pane, the next step of a form) leaves the controls their refs, and a look shows the new words. And
// rows that only their fields tell apart are not told from typing before the next look.
//
// Every lookup finds the element by an attribute, and the page can spoil that: it clones an element
// together with it (a new row from the row before), and it takes it off (a morph that makes the page
// what the server sent). So a book in the page knows which element was given which ref, and the
// attributes follow the book: in each snapshot, and before a lookup. A click and a fill look from
// another JavaScript world, which cannot see the book. An event reaches every world of a page, so a
// lookup asks with one, whose `data` is the ref or its selector.
//
// A number is given once in a page, also when its element is gone: such a ref then leads nowhere, and
// a copy of the element does not take its place. A ref begins with the number of the snapshot that
// first saw its page. So a ref of the page before is never taken for one of this page, as long as
// every page gets a number of its own: they go on from look to look, and a server that was started
// again begins somewhere else (getNextSnapshotGen in safari.js).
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
    /* Of each element: its ref, and what it was called and where it stood when a snapshot last showed it. */
    const entries = new WeakMap();
    let start = first + "_" + frame;
    let given = 0;
    let look = null;
    /* A snapshot that Safari ran in another world of this page may have opened a book there with the same number. */
    if (!document.dispatchEvent(new InputEvent("__mcp_ref", { data: start + "1", cancelable: true }))) {
      start += Math.random().toString(36).slice(2, 9) + "_";
    }

    const LONGEST = 400;
    const LINE = 'tr, li, article, [role="row"], [role="listitem"], [role="article"]';
    const wordsOf = (text) => text.match(/\p{L}[\p{L}\p{M}\p{N}]*|\p{N}(?:[\p{N}.,:]*\p{N})?/gu) || [];
    /* What stays when a clock, a counter or "3 minutes ago" goes on: the words, and a number like 1042. */
    const lastingOf = (text) => wordsOf(text).filter((word) => /^(?:\p{L}|\p{N}{4,}$)/u.test(word)).join(" ");
    const roleOf = (el) => el.getAttribute("role") || "";
    const isButton = (el) => el.localName === "button" || /^(?:button|switch|checkbox|radio)$/.test(roleOf(el)) ||
      (el.localName === "input" && /^(?:submit|button|reset|image)$/.test(el.type));
    const isField = (el) => !isButton(el) && (/^(?:input|select|textarea)$/.test(el.localName) ||
      /^(?:textbox|searchbox|combobox|spinbutton|slider)$/.test(roleOf(el)) ||
      /^(?:|true|plaintext-only)$/.test(el.getAttribute("contenteditable") ?? "false"));
    /* Whether two parts of the page are built the same: then they can be rows of one list. */
    const isLike = (one, other) => {
      if (one.localName !== other.localName) return false;
      const [mine, its] = [one, other].map((el) => (el.getAttribute("class") || "").split(/\s+/).filter(Boolean));
      if (!mine.length || !its.length || mine.some((name) => its.includes(name))) return true;
      /* Not `children`: a form that asks for the number of children has its field there. */
      let [a, b] = [one.firstElementChild, other.firstElementChild];
      while (a && b && a.localName === b.localName) [a, b] = [a.nextElementSibling, b.nextElementSibling];
      return !a && !b;
    };

    /* Reads what the page says in and around its controls. It goes by the document alone, never by
       a style or a size: that is quick, and a look at one part of the page reads the same. */
    const readPage = () => {
      const shadowOf = window.__mcpGetShadowRoot || ((el) => el.shadowRoot);
      const texts = [new Map(), new Map(), new Map()];
      const [labels, labelled, kinds, lists] = [new Map(), new Map(), new Map(), new Map()];
      const once = (map, key, make) => map.has(key) ? map.get(key) : map.set(key, make()).get(key);

      /* What stands in a field, or in a text of the page that one can write in. */
      const heldIn = (field) => !/^(?:input|select|textarea)$/.test(field.localName) ? field.textContent.trim().slice(0, 40)
        : /^(?:password|checkbox|radio|file)$/.test(field.type) ? "" : String(field.value || "").slice(0, 40);
      /* The words of a node. With `more` also what is on buttons, and where links and pictures lead; with 2, what is in fields too. */
      const hear = (node, more = 0) => {
        if (node.nodeType === 3) return node.data.trim();
        if (node.nodeType !== 1 || /^(?:script|style|noscript|template|svg)$/.test(node.localName)) return "";
        if (!node.hasAttributes() && !/^(?:button|input|select|textarea)$/.test(node.localName)) return textOf(node, more);
        if (isField(node)) return [node.getAttribute("aria-label"), more > 1 && heldIn(node)].filter(Boolean).join(" ");
        if (isButton(node) && !isLong(node)) return more ? labelOf(node) : "";
        const called = node.getAttribute("aria-label") || node.getAttribute("alt");
        const leads = more && (node.getAttribute("href") || node.getAttribute("src") || "").replace(/^\w+:\/\/[^/]+/, "").slice(0, 60);
        return [called, leads, textOf(node, more)].filter(Boolean).join(" ");
      };
      const textOf = (part, more = 0) => {
        let text = texts[more].get(part);
        if (text !== undefined) return text;
        const slotted = part.localName === "slot" ? part.assignedNodes() : [];
        text = "";
        for (let node = slotted[0] || (shadowOf(part) || part).firstChild, i = 0; node && text.length < LONGEST; node = slotted.length ? slotted[++i] : node.nextSibling) {
          const heard = hear(node, more);
          if (heard) text += text ? " " + heard : heard;
        }
        text = text.slice(0, 2 * LONGEST);
        texts[more].set(part, text);
        return text;
      };

      /* What an element is called. A field is called by its label, never by what was typed into it. */
      const labelOf = (el) => once(labels, el, () => {
        let label = el.getAttribute("aria-label");
        if (!label && isField(el)) {
          const root = el.getRootNode();
          /* `el.labels` goes through the whole page for each field. */
          const byId = once(labelled, root, () => new Map([...root.querySelectorAll("label[for]")].map((one) => [one.getAttribute("for"), one])));
          const by = (root.getElementById && root.getElementById(el.getAttribute("aria-labelledby"))) || byId.get(el.id) || el.closest("label");
          label = (by && textOf(by)) || el.getAttribute("title") || el.getAttribute("name") || el.getAttribute("placeholder");
        } else if (!label) label = (el.localName === "input" ? el.value : textOf(el)) || el.getAttribute("title");
        return (label || "").trim();
      });
      /* Too much to be a name: a card that can be clicked as a whole. */
      const isLong = (el) => labelOf(el).length > 100;
      /* A name goes without its counters: "Comments (3)". A day, a page and a cross have none. */
      const nameOf = (el) => isLong(el) ? "" : lastingOf(labelOf(el));

      /* All elements of the kind of `el` in its document or shadow root, in the order of the page, with their names.
         A row that can be clicked is of one kind with all that lie as deep: its class may say that it is selected. */
      const keyOf = (el, depth) => roleOf(el) ? "[" + roleOf(el) : el.localName === "input" ? "input " + el.type
        : /^(?:a|button|select|textarea|summary|details|label)$|-/.test(el.localName) ? el.localName : el.localName + " " + depth;
      const kindOf = (el) => {
        const root = el.getRootNode();
        const { byKey, depths } = once(kinds, root, () => {
          const [byKey, depths] = [new Map(), new Map([[root, 0]])];
          for (const one of root.querySelectorAll("*")) {
            const depth = depths.get(one.parentNode) + 1;
            depths.set(one, depth);
            once(byKey, keyOf(one, depth), () => ({ all: [] })).all.push(one);
          }
          return { byKey, depths };
        });
        const kind = once(byKey, keyOf(el, depths.get(el)), () => ({ all: [el] }));
        if (!kind.at) {
          kind.names = kind.all.map(nameOf);
          kind.at = new Map(kind.all.map((one, i) => [one, i]));
          kind.alike = new Map();
          kind.all.forEach((one, i) => once(kind.alike, kind.names[i], () => []).push(one));
        }
        return kind;
      };

      /* What a place says: a part of the page, what stands on one side of it up to the next of `others`, or an element itself. */
      const read = ({ part, side, others }, more) => {
        if (side === "=") return isField(part) ? labelOf(part) : hear(part, 1);
        if (!side) return [part.getAttribute("aria-label") || part.getAttribute("title"), textOf(part, more)].filter(Boolean).join(" ");
        let text = "";
        for (let [node, i] = [part, 0]; i < 40 && text.length < LONGEST; i++) {
          node = side === "<" ? node.previousSibling : node.nextSibling;
          if (!node || others.some((other) => node.contains(other))) break;
          text += " " + hear(node, more);
        }
        return text.trim();
      };
      /* Whether beside a part stands one that is built like it and holds `other`: then the two are rows of a list. */
      const isTwin = (part, other) => {
        if (!part.parentNode || !part.parentNode.contains(other)) return false;
        let twin = other;
        while (twin.parentNode !== part.parentNode) twin = twin.parentNode;
        return isLike(part, twin);
      };
      /* Where alike[i] stands: the rows of a list around it, from the inside out, at most two that say something. */
      const placesOf = (alike, i, whole) => {
        const el = alike[i];
        const isCard = whole && !shadowOf(el);
        const own = whole ? "" : hear(el);
        const line = el.parentElement && el.parentElement.closest(LINE);
        const neighbours = [alike[i - 1], alike[i + 1]].filter(Boolean);
        /* A list can be written without a box for each row: then the row is the words beside the part. */
        const besides = (part, others, more) => ["", "<", ">"].map((side) => ({ el, part, side, others })).filter((place) => read(place, more));
        const isBeside = (places) => places.some((place) => place.side);
        let [before, after, rows, places, silent] = [i - 1, i + 1, 0, [], []];
        for (let part = alike.length > 1 || isCard ? el : line; part && rows < 2; part = alike.length > 1 && part.parentElement) {
          /* What holds more than that is no row. But the row of a table can hold a tick box for each day of a month. */
          const most = part === line ? 100 : 20;
          while (after - before < most && alike[before] && part.contains(alike[before])) before--;
          while (after - before < most && alike[after] && part.contains(alike[after])) after++;
          if (after - before === most) break;
          const others = [alike[before], alike[after]].filter(Boolean);
          const listed = others.some((other) => isTwin(part, other));
          if (!listed && part !== line && !(isCard && part === el)) continue;
          const bare = part === el ? !whole : read({ part, side: "" }) === own;
          const found = !bare ? [{ el, part, side: "", others }] : listed ? besides(part, others).filter((place) => place.side) : [];
          if (found.length) {
            places.push(...found);
            rows++;
          } else if (listed) silent = besides(part, others, 2);
        }
        /* A comment within a comment stands beside nothing that is built like it. */
        for (let [part, twin] = [el, neighbours[0]]; twin && !places.length;) {
          const [up, itsUp] = [part.parentElement, twin.parentElement];
          if (!up || !itsUp || up === itsUp || !isLike(up, itsUp)) break;
          if (isBeside(besides(part, neighbours))) places = besides(part, neighbours).map((place) => ({ ...place, nested: true }));
          [part, twin] = [up, itsUp];
        }
        return places.length || isField(el) ? places : silent;
      };
      /* The places of all elements that nothing else tells apart. */
      const listOf = (alike, whole) => once(lists, alike, () => {
        const rows = new Map(alike.map((el, i) => [el, placesOf(alike, i, whole)]));
        /* Words beside a part name its row only where another part beside it has words on the same side. The number in
           "- 1 +" names neither button, nor does the month between two arrows, or the title beside the buttons of a head. */
        const sides = new Map();
        const partsAt = ({ part, side }) => once(once(sides, part.parentNode, () => new Map()), side, () => new Set());
        for (const place of [...rows.values()].flat()) if (place.side) partsAt(place).add(place.part);
        for (const [el, places] of rows) rows.set(el, places.filter((place) => !place.side || place.nested || partsAt(place).size > 1));
        const list = [...rows.values()].flat();
        const saidBy = new Map();
        for (const place of list) {
          place.list = list;
          place.lasting = lastingOf(read(place));
          const said = place.side + place.lasting;
          saidBy.set(said, saidBy.has(said) && saidBy.get(said) !== place.part ? null : place.part);
        }
        for (const place of list) place.told = !!place.lasting && saidBy.get(place.side + place.lasting) !== null;
        /* Where the rows do not tell them apart, a number in the name may: "Room 12", the days of a month. */
        for (const [el, places] of rows) {
          if (alike.length < 2 || whole || places.some((place) => place.told)) continue;
          places.push({ el, part: el, side: "=", others: [], list, told: false });
          list.push(places[places.length - 1]);
        }
        if (list.some((place) => !place.told)) for (const place of list) [place.plain, place.full] = [read(place, 1), read(place, 2)];
        return { rows, list };
      });
      /* The few words around an element, for the day a list grows there. */
      const aroundOf = (el, more) => {
        let part = el;
        for (let up = el; up && textOf(up).length <= LONGEST / 2; up = up.parentElement || up.getRootNode().host) part = up;
        return labelOf(el) + " " + textOf(part, more);
      };

      const describe = (el) => {
        const { names, at, alike } = kindOf(el);
        const name = names[at.get(el)];
        let self = el;
        let { rows, list } = listOf(alike.get(name), isLong(el));
        /* A web component keeps its button to itself. Then it is the components that are alike. */
        for (let host = el.getRootNode().host; host && !rows.get(self).some((place) => place.side !== "="); host = host.getRootNode().host) {
          self = host;
          ({ rows, list } = listOf(kindOf(host).all, true));
        }
        const places = rows.get(self);
        const told = places.some((place) => place.told);
        return { name, names, at: at.get(el), href: el.getAttribute("href"), places, told, around: aroundOf(el, told ? 0 : 2), list };
      };
      /* What an earlier place says now. */
      const readAgain = (place) => !place.part.contains(place.el) ? null : place.told ? lastingOf(read(place)) : read(place, 2);
      return { labelOf, nameOf, aroundOf, read, readAgain, describe };
    };

    const said = (place) => place.told ? place.lasting : place.full;
    /* Which texts and which words are said, and by whom. */
    const countSaid = (sayings) => {
      const [texts, words] = [new Map(), new Map()];
      const add = (map, key, who) => map.has(key) ? map.get(key).add(who) : map.set(key, new Set([who]));
      for (const [text, who] of sayings) {
        if (text === undefined || texts.get(text)?.has(who)) continue;
        add(texts, text, who);
        for (const word of wordsOf(text)) add(words, word, who);
      }
      return { texts, words };
    };
    /* The same without what only `self` says. */
    const without = ({ texts, words }, self) => {
      const isSaid = (map, key) => map.has(key) && (map.get(key).size > 1 || !map.get(key).has(self));
      return {
        says: (text) => isSaid(texts, text), hasWord: (word) => isSaid(words, word),
        texts: () => [...texts.keys()].filter((text) => isSaid(texts, text)),
      };
    };
    /* What the others of a list say, in the way of this place. Each place of a list asks, and there may be thousands: the
       list is read once for all of them. */
    const counted = new WeakMap();
    const othersOf = (place, list) => {
      const way = [place.side, place.told, place.el.localName].join();
      if (!counted.has(list)) counted.set(list, new Map());
      const ways = counted.get(list);
      if (!ways.has(way)) {
        const alike = list.filter((one) => one.side === place.side && one.el.localName === place.el.localName);
        ways.set(way, countSaid(alike.map((one) => [place.told ? one.lasting : one.full, one.part])));
      }
      return without(ways.get(way), place.part);
    };
    /* Whether one says what another said, or another says what it said. */
    const isSwapped = (was, now, among, theirs) => was !== now &&
      ((!!was && theirs.says(was) && !among.says(was)) || (!!now && among.says(now) && !theirs.says(now)));
    /* How much is left of the words that only this one had. */
    const leftOf = (was, now, among) => {
      const [still, words] = [new Set(wordsOf(now)), wordsOf(was)];
      const own = words.filter((word) => !among.hasWord(word));
      const telling = own.length ? own : words;
      return telling.length ? telling.filter((word) => still.has(word)).length / telling.length : 1;
    };
    /* Whether only what stands in the fields of a row has changed: the agent may have typed it there. */
    const isTyped = (place, page) => !place.told && place.side !== "=" && place.plain === page.read(place, 1);
    /* Whether a list has grown around an element that stood alone: its row has words that were not there. */
    const isKnown = (words, around) => {
      const known = new Set(wordsOf(around));
      return wordsOf(lastingOf(words) || words).every((word) => known.has(word));
    };
    const isGrown = (was, now, page, more) => now.places.some((place) => !isKnown(page.read(place, more), was.around) &&
      !was.places.some((one) => one.part === place.part && one.side === place.side));

    /* Whether a later snapshot shows the same element: it is called the same, and its row says the same. */
    const isSame = (was, now, page) => {
      if (was.name !== now.name || isGrown(was, now, page, was.told ? 0 : 2)) return false;
      const isFirst = (place) => place.part === was.places[0].part;
      const told = was.places.some((place) => isFirst(place) && place.told);
      return was.places.every((place) => {
        const again = page.readAgain(place);
        if (again === said(place)) return true;
        if (isFirst(place) || !told) return false;
        if (again === null) return true;
        /* The list that a told row stands in may change, as long as it is the same list. */
        const [among, theirs] = [othersOf(place, place.list), othersOf(place, now.list)];
        return !isSwapped(said(place), again, among, theirs) && leftOf(said(place), again, among) > 0.5;
      });
    };
    /* Whether a row is the only one: none beside it is built like it and has one of the same kind. What it says may
       change as a whole, and it is still that row: "Off" becomes "On", and "December 2026" becomes "January 2027". */
    const isAlone = ({ el, part }) => {
      for (let one = part.parentNode && part.parentNode.firstElementChild; one; one = one.nextElementSibling) {
        if (one !== part && isLike(part, one) && (one.localName === el.localName || one.querySelector(el.localName))) return false;
      }
      return true;
    };
    /* Whether an element stands for something else than it did. A word that changed is no reason: it takes
       a sign that the page filled its rows anew. */
    const hasMoved = (el, was) => {
      const page = readPage();
      const [changed, stays] = [[], []];
      for (const place of was.places) {
        const again = page.readAgain(place);
        if (again === said(place)) stays.push(place);
        else if (again !== null) changed.push([place, again]);
      }
      if (page.nameOf(el) === was.name && !changed.length && page.aroundOf(el, was.told ? 0 : 2) === was.around) return false;
      const now = page.describe(el);
      const [isSomeGone, areAllGone] = [
        (among, theirs) => among.texts().some((text) => !theirs.says(text)),
        (among, theirs) => among.texts().length > 0 && !among.texts().some((text) => theirs.says(text)),
      ];
      /* "Play" that is called "Pause" now is still that button. It is another when what stood beside it is gone too, or when it leads elsewhere.
         And a field that only its placeholder names may show another example there. */
      const isHinted = isField(el) && page.labelOf(el) === (el.getAttribute("placeholder") || "").trim();
      const isToggle = isButton(el) || isHinted || (el.localName === "a" && was.href === now.href);
      for (const [place, again] of changed) {
        const [among, theirs] = [othersOf(place, place.list), othersOf(place, now.list)];
        if (isSwapped(said(place), again, among, theirs)) return true;
        if (isTyped(place, page)) continue;
        const left = leftOf(said(place), again, among);
        if (!left && (place.side !== "=" ? among.texts().length > 0 || !isAlone(place) : !isToggle || isSomeGone(among, theirs))) return true;
        /* Little is left, and none of the others is as it was. */
        if (place.told && left < 0.5 && areAllGone(among, theirs)) return true;
      }
      const namesOf = (one, near) => without(countSaid(one.names.map((name, i) => [name, i]).filter(([, i]) => Math.abs(i - one.at) <= near)), one.at);
      if (isSwapped(was.name, now.name, namesOf(was, Infinity), namesOf(now, Infinity))) return true;
      if (!stays.some((place) => place.told)) {
        const [among, theirs] = [namesOf(was, 3), namesOf(now, 3)];
        const left = leftOf(was.name, now.name, among);
        if (!left && (!isToggle || isSomeGone(among, theirs))) return true;
        if (left < 0.5 && areAllGone(among, theirs)) return true;
      }
      /* A list has grown around it, and one that is new there says what stood here. */
      const more = was.told ? 0 : 1;
      const known = new Set(was.places.flatMap((place) => place.list.map((one) => one.part)));
      return isGrown(was, now, page, more) && now.list.some((place) => {
        const words = known.has(place.part) || now.places.includes(place) ? "" : page.read(place, more);
        return !!words && words !== page.labelOf(place.el) && isKnown(words, was.around);
      });
    };

    const isAnother = (el, entry) => {
      try { return !!entry.places && hasMoved(el, entry); } catch { return false; }
    };

    const setMark = (el) => {
      const ref = entries.get(el)?.ref || null;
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
      const search = (root) => {
        for (const el of root.querySelectorAll("*")) {
          const entry = entries.get(el);
          const asked = entry && entry.ref === ref;
          /* The number of an element that stands for something else now is never given again. */
          if (asked && isAnother(el, entry)) entries.delete(el);
          if (asked || el.getAttribute(MARK) === ref) setMark(el);
          const shadow = shadowOf(el);
          if (shadow) search(shadow);
        }
      };
      search(document);
    };
    book = window.__mcpRefBook = {
      page: document,
      open() {
        /* Each time: document.open() takes the listeners of a page away, and the same one is not added twice. */
        document.addEventListener("__mcp_ref", answer);
        document.querySelectorAll("[" + MARK + "]").forEach(setMark);
        /* What was read is for this look alone. */
        look = null;
        (async () => { await null; look = null; })();
      },
      refOf(el) {
        const was = entries.get(el);
        const entry = { ref: was && was.ref };
        /* A page may have put something else in the place of what this reads with, such as Map. Then an element keeps its ref whatever it says. */
        try {
          look = look || readPage();
          const now = look.describe(el);
          if (was && was.places && !isSame(was, now, look)) entry.ref = null;
          Object.assign(entry, now, { list: null });
        } catch { /* It has no place then, and is found by itself alone. */ }
        entry.ref = entry.ref || start + ++given;
        entries.set(el, entry);
        setMark(el);
        return entry.ref;
      },
    };
  }
  book.open();
  return book.refOf;
}
