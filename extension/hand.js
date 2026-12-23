// What a person's hand does on a page: it finds a thing, presses it, fills it in. One definition for every way into a
// page, so that all of them do the same. The bridge in the page calls it (command-content.js), and background.js sends it
// into a tab, into one frame of it, or into the page's own world, where closed shadow roots open. Safari takes a function
// for that as its text alone, so everything it needs stands inside it. The server finds things with it too where there is
// no extension (mcp-helpers.js): it sends this file as one line and without its comments, so each of them has lines of
// its own. Only ASCII outside comments.
//
// order.do      "click", "fill", "double_click", "right_click" or "hover". "find" and "reach" are for the agent's pointer
//               (presence.js), which arrives where the click will: they give the element, or bring one into the window.
// order.probe   only says whether this frame has the thing: true, "MAIN" when it stands in a closed shadow root, which
//               opens in the page's own world alone, "WITHIN" when it stands in a frame of this one, or false
// order.near    for words: not the thing with exactly these, but the nearest with these among others
// order.frames  looks into the frames of this page as well, as far as they are of its own site
// order.later   answers first and acts right behind the answer. This is the way for a bridge that gave no answer
// order.deaf    with it: the bridge of this page hears nothing any more
// order.commandId, order.bridge   one order can come by two ways, and only one of them acts: see claimed()
//
// The answer is { ok, result } with words for the agent, or else { taken: true } when another way has done it,
// { scheduled: true } for later, { moved: true } when the page it was meant for has made way for this one, and
// { list: true } or { editor: true } for a fill that has a way of its own in background.js.
function mcpHand(order) {
  const { ref, selector, text, x, y } = order;

  // ---------- finding ----------

  const shadowOf = window.__mcpGetShadowRoot || ((host) => host.shadowRoot);

  // The page, and then what its web components hold, each place when its turn comes.
  function* places(root = document) {
    yield root;
    const frames = [];
    for (const host of root.querySelectorAll("*")) {
      const inside = shadowOf(host);
      if (inside) yield* places(inside);
      else if (order.frames && /^i?frame$/.test(host.localName) && host.contentDocument) frames.push(host.contentDocument);
    }
    for (const page of frames) yield* places(page);
  }

  // Whether an element has a place on the page. The snapshot gives a ref to a transparent tick box that lies on a drawn
  // one, to what stands at opacity 0 in a tab nobody looks at because no fade-in plays there, and to a link that has a
  // size only through what floats in it.
  function isDrawn(el) {
    const style = getComputedStyle(el);
    if (style.display === "none" || style.visibility === "hidden") return false;
    const rect = el.getBoundingClientRect();
    if (rect.width > 0 && rect.height > 0) return true;
    return el.childElementCount > 0 && el.getClientRects().length > 0 && style.overflowX === "visible" && style.overflowY === "visible";
  }

  // The words of something can be read only where it shows.
  const isSeen = (el) => isDrawn(el) && parseFloat(getComputedStyle(el).opacity || "1") !== 0;

  // The first one that a person could see. A page often has a thing twice, and the copy that comes first belongs to a
  // menu for the telephone that is shut. When none of them shows it is the first, if there is one before a hidden input,
  // which nobody ever sees.
  function firstShown(query) {
    let hidden = null;
    for (const place of places()) {
      for (const el of place.querySelectorAll(query)) {
        if (isDrawn(el)) return el;
        if (!hidden || (hidden.type === "hidden" && el.type !== "hidden")) hidden = el;
      }
    }
    return hidden;
  }

  const CONTROLS = "button, a, summary, input[type=submit], input[type=button], input[type=reset], input[type=image], " +
    ["button", "link", "tab", "option", "menuitem", "menuitemcheckbox", "menuitemradio", "treeitem", "combobox", "switch", "checkbox", "radio"]
      .map((role) => `[role=${role}]`).join();
  const NAMES = ["aria-label", "title", "alt", "placeholder", "data-testid"];

  // Words as they are read: "Next&nbsp;step" and "Pay<br>now" have a space, and nobody sees a direction mark.
  const plain = (words) => String(words ?? "").replace(/[\u200B-\u200F\u202A-\u202E\u2060\u2066-\u2069\uFEFF]/g, "").replace(/\s+/g, " ").trim();
  // A button that is an <input> has its words as its value.
  const wordsOn = (el) => (el.localName !== "input" ? [el.innerText, el.textContent]
    : /^(?:submit|button|reset)$/.test(el.type) ? [el.value] : []).map(plain);
  const namesOf = (el) => NAMES.map((name) => plain(el.getAttribute(name)));

  // The smallest element with these words, a control or not. They can stand in several parts of it, "<b>Pay</b> now".
  // `loose`: with the same letters, whatever space there is between them.
  function byText(all, want, loose) {
    const letters = (words) => plain(words).replace(/ /g, "");
    const wanted = letters(want);
    for (const place of all) {
      const page = place.ownerDocument || place;
      const walker = page.createTreeWalker(place.body || place, NodeFilter.SHOW_TEXT);
      while (walker.nextNode()) {
        const part = letters(walker.currentNode.data);
        if (!part || !wanted.startsWith(part)) continue;
        let el = walker.currentNode.parentElement;
        let words = walker.currentNode.data;
        while (el && letters(words) !== wanted) {
          words = el.textContent;
          if (letters(words) === wanted) words = el.innerText ?? words;
          else el = wanted.startsWith(letters(words)) ? el.parentElement : null;
        }
        if (el && (loose || plain(words) === plain(want)) && isSeen(el) && isName(el, want)) return el;
      }
    }
    return null;
  }

  // Part of what a button says is not its name, as the "Save" in "<b>Save</b> draft". A line of its own is, in a card
  // that is one link, and a number beside the words ("Inbox 3") does not change them.
  function isName(el, want) {
    const letters = (words) => plain(words).replace(/[^\p{L}]/gu, "").toLowerCase();
    const control = el.closest(CONTROLS);
    return !control || String(control.innerText ?? control.textContent).split("\n").some((line) => letters(line) === letters(want));
  }

  function byWords(want) {
    if (!want) return null;
    const all = [...places()];
    const every = (query) => all.flatMap((place) => [...place.querySelectorAll(query)]);
    const named = NAMES.map((name) => `[${name}]`).join();
    if (!order.near) {
      // As they are drawn, and then as they are written: a style can make capitals of them.
      const controls = every(CONTROLS);
      return controls.find((el) => wordsOn(el)[0] === want && isSeen(el)) || controls.find((el) => wordsOn(el)[1] === want && isSeen(el)) ||
        byText(all, want) || every(named).find((el) => namesOf(el).includes(want) && isSeen(el)) || null;
    }
    const same = byText(all, want, true);
    if (same) return same;
    // The shortest text that has them, and whole words before a part of one: "Save" is nearer to "Save draft" than to
    // "Saved", and to neither when there is "Save all". What is no control counts where it can be clicked: the page shows a
    // hand over it, or it says so itself.
    const apart = (words) => " " + words.replace(/[^\p{L}\p{N}]+/gu, " ").trim() + " ";
    let nearest = null, least = Infinity;
    const compare = (el, words) => {
      if (!words.includes(want)) return;
      const far = words.length + (apart(words).includes(apart(want)) ? 0 : 1e6);
      if (far < least && isSeen(el)) [nearest, least] = [el, far];
    };
    for (const el of every(CONTROLS)) for (const words of [...wordsOn(el), ...namesOf(el)]) compare(el, words);
    for (const place of all) {
      const walker = (place.ownerDocument || place).createTreeWalker(place.body || place, NodeFilter.SHOW_TEXT);
      while (walker.nextNode()) {
        const [words, el] = [plain(walker.currentNode.data), walker.currentNode.parentElement];
        if (el && words.includes(want) && (getComputedStyle(el).cursor === "pointer" || el.closest("[onclick]:not(body)"))) compare(el, words);
      }
    }
    return nearest;
  }

  // What stands on top at a point of a page, inside web components too.
  function topmost(atX, atY, root = document) {
    let deepest = null;
    for (let depth = 0; root && depth < 32; depth++) {
      let hit = null;
      try { hit = root.elementFromPoint(atX, atY); } catch (_) {}
      if (!hit || hit === deepest) break;
      deepest = hit;
      root = shadowOf(hit);
      if (typeof root?.elementFromPoint !== "function") break;
    }
    return deepest;
  }

  // Where to press, when the order gives no element but a point of the window.
  let point = null;

  function find() {
    const query = ref ? '[data-mcp-ref="' + String(ref).replace(/["\\]/g, "\\$&") + '"]' : selector;
    if (query) {
      // The page may have copied the mark of a ref to another element since the snapshot, or dropped it. Its book of refs
      // (snapshot-refs.js) sets that right first, and hears this event in every world.
      document.dispatchEvent(new InputEvent("__mcp_ref", { data: query, cancelable: true }));
      try { return firstShown(query); } catch (_) { return null; }
    }
    if (text) return byWords(plain(text));
    if (x == null || y == null) return null;
    let el = null, atX = Number(x), atY = Number(y);
    for (let hit = topmost(atX, atY); hit; ) {
      [el, point] = [hit, { clientX: atX, clientY: atY }];
      // What stands in a frame is counted from the corner of the frame.
      const page = /^I?FRAME$/.test(hit.tagName) && hit.contentDocument, box = page && hit.getBoundingClientRect();
      if (page) [atX, atY] = [atX - box.left - hit.clientLeft, atY - box.top - hit.clientTop];
      hit = page && topmost(atX, atY, page);
    }
    return el;
  }

  // ---------- acting once ----------

  // One order can come by two ways: the bridge is slow to answer, and background.js has the page do the same through
  // another one (#270). Whoever comes first claims the order's id. DOM events reach every world, so it holds in all.
  function claimed() {
    if (!order.commandId) return true;
    const claim = "__mcp_claim_" + order.commandId;
    if (!document.dispatchEvent(new Event(claim, { cancelable: true }))) return false;
    document.addEventListener(claim, (event) => event.preventDefault());
    return true;
  }

  // ---------- pressing ----------

  const tell = (el, event) => { try { return el.dispatchEvent(event); } catch (_) { return true; } };
  const said = (words) => ({ ok: true, result: words });
  const refused = (words) => ({ ok: false, result: words });

  // Scrolls only when the middle of the element cannot be reached where it is. A page that jumps at every step is hard to
  // follow for the person who watches it. At once, not gliding: the click comes right after.
  function reach(el) {
    const rect = el.getBoundingClientRect();
    const { innerWidth, innerHeight } = el.ownerDocument.defaultView;
    if (rect.top >= 0 && rect.left >= 0 && rect.bottom <= innerHeight && rect.right <= innerWidth) {
      const hit = topmost(rect.left + rect.width / 2, rect.top + rect.height / 2, el.ownerDocument);
      if (hit && (hit === el || el.contains(hit))) return rect;
    }
    el.scrollIntoView({ block: "center", inline: "center", behavior: "instant" });
    return el.getBoundingClientRect();
  }

  // The point that was given, and nothing is scrolled then: the fifth star of a row, a place on a map. Else the middle.
  function spot(el) {
    if (point) return point;
    const rect = reach(el);
    return { clientX: rect.left + rect.width / 2, clientY: rect.top + rect.height / 2 };
  }

  // The address for which Safari leaves the page after a click on this link that nobody prevented, "" when it stays on it:
  // the link leads to another place in the page, to another tab, a file or another app, or it is part of a text that is
  // being edited.
  function leavesFor(link) {
    // SVG keeps them in objects.
    const read = (value) => (value && typeof value === "object" ? value.baseVal : value) || "";
    const address = link && !link.isContentEditable ? read(link.href) : "";
    const frame = address && (read(link.target) || document.querySelector("base[target]")?.target || "");
    if (!address || !/^(?:_self|_top|_parent)?$/i.test(frame)) return "";
    let to;
    try { to = new URL(address, document.baseURI); } catch { return ""; }
    if (!/^https?:$/.test(to.protocol) || (link.hasAttribute("download") && to.origin === location.origin)) return "";
    const page = (url) => url.split("#")[0];
    return to.href.includes("#") && page(to.href) === page(location.href) ? "" : to.href;
  }

  // What else a hand does at a place: it clicks twice, takes the right button, or only rests there.
  function gesture(el) {
    const page = el.ownerDocument, at = { bubbles: true, cancelable: true, composed: true, view: page.defaultView, ...spot(el) };
    let from = topmost(at.clientX, at.clientY, page);
    if (!from || !(from === el || el.contains(from))) from = el;
    const mouse = (type, more) => tell(from, new MouseEvent(type, { ...at, ...more }));
    const pointer = (type, more) => tell(from, new PointerEvent(type, { ...at, pointerId: 1, pointerType: "mouse", isPrimary: true, width: 1, height: 1, ...more }));
    if (order.do === "hover") {
      pointer("pointerover");
      mouse("mouseover");
      // Everything around it is entered too, from the outside in. These two do not bubble.
      const around = [];
      for (let place = from; place; place = place.parentElement || place.getRootNode().host) around.unshift(place);
      for (const place of around) tell(place, new PointerEvent("pointerenter", { ...at, bubbles: false, pointerId: 1, pointerType: "mouse", isPrimary: true }));
      for (const place of around) tell(place, new MouseEvent("mouseenter", { ...at, bubbles: false }));
      pointer("pointermove");
      mouse("mousemove");
      return said("Hovered: " + el.tagName);
    }
    if (order.do === "right_click") {
      mouse("contextmenu", { button: 2 });
      return said("Right-clicked: " + el.tagName);
    }
    for (const detail of [1, 2]) {
      pointer("pointerdown", { buttons: 1, pressure: 0.5 });
      mouse("mousedown", { buttons: 1, detail });
      pointer("pointerup");
      mouse("mouseup", { detail });
      mouse("click", { detail });
    }
    mouse("dblclick", { detail: 2 });
    return said("Double-clicked: " + el.tagName);
  }

  function click(el) {
    if (!(ref || selector ? isDrawn(el) : isSeen(el))) return refused("Element not visible");
    if (el.disabled || el.getAttribute("aria-disabled") === "true") return refused("Element is DISABLED \u2014 cannot click");
    return () => press(el);
  }

  // Where a person's click leaves the caret: behind the text. focus() by itself puts it before the text of a text area and
  // of an editor, and marks all of a field that nobody has been in, so the next key wiped it. A caret or a selection that
  // the page or the agent has put there stays. (type_text in background.js does the same.)
  function caretInto(el) {
    let field = el;
    while (field.isContentEditable && field.parentElement?.isContentEditable) field = field.parentElement;
    const caret = el.ownerDocument.defaultView.getSelection(), editor = field.isContentEditable;
    let held = el.ownerDocument.activeElement;
    for (let within; (within = held && shadowOf(held)?.activeElement);) held = within;
    if (held !== field || field === el.ownerDocument.body) {
      const fresh = editor ? !field.contains(caret.focusNode) : field.selectionEnd === 0;
      if (fresh && !editor) field.setSelectionRange(field.value.length, field.value.length);
      field.focus({ preventScroll: true });
      // These two do not tell where their caret is.
      if (editor ? fresh : /^(?:email|number)$/.test(field.type)) caret.modify("move", "forward", "documentboundary");
    }
    if (field !== el && !el.contains(caret.focusNode)) { caret.selectAllChildren(el); caret.collapseToEnd(); }
  }

  function press(el) {
    const page = el.ownerDocument, view = page.defaultView;
    const { clientX, clientY } = spot(el);
    // A real click comes from the deepest thing under the pointer, the label inside the button. Pages that look at where
    // it comes from (Meta's rel=dialog links, the routers of some apps) refuse one that comes from the button itself.
    let from = topmost(clientX, clientY, page);
    if (!from || !(from === el || el.contains(from))) from = el;
    // The link that this click is on, also from inside of it.
    const link = from.closest("a, area") || el.closest("a, area");

    const mouse = (type, buttons = 0) => tell(from, new MouseEvent(type, {
      bubbles: true, cancelable: true, composed: true, view, clientX, clientY, button: 0, buttons, detail: 1,
    }));
    const pointer = (type, buttons = 0, pressure = 0) => tell(from, new PointerEvent(type, {
      bubbles: true, cancelable: true, composed: true, view, clientX, clientY, button: 0, buttons, detail: 1,
      pointerId: 1, pointerType: "mouse", isPrimary: true, width: 1, height: 1, pressure,
    }));

    // Meta's rel=dialog handler looks at the click alone, and the pointer events before it harm it in Safari.
    if (el.closest("a[href]")?.getAttribute("rel") === "dialog") {
      return said(mouse("click") ? "rel=dialog handler did not claim click" : "Clicked rel=dialog link");
    }

    pointer("pointerover");
    mouse("mouseover");
    pointer("pointerenter");
    mouse("mouseenter");
    pointer("pointermove");
    mouse("mousemove");
    pointer("pointerdown", 1, 0.5);
    mouse("mousedown", 1);
    try { caretInto(el); } catch (_) {}
    pointer("pointerup");
    mouse("mouseup");

    // One click, and nothing after it. By the time it returns, a submit button has sent its form (or the page has stopped
    // it), as after a person's press. The form was once sent by hand as well when no submit event was seen. But a form in
    // a shadow root keeps that event to itself, and a button that switches itself off in its own click sends nothing on
    // purpose: both ordered twice.
    const allowed = mouse("click");
    // Safari follows the link by itself. The address is asked for only now: what listens to the click may have given the
    // link another one.
    const label = (wordsOn(el).find(Boolean) || "").substring(0, 50);
    const words = el.tagName + (label && ` "${label}"`) + (order.near ? ` (nothing here is called just "${plain(text).substring(0, 50)}")` : "");
    if (view !== top) return said("Clicked (iframe): " + words);
    const to = allowed ? leavesFor(link) : "";
    return said(to ? "__MCP_NAVIGATE__:" + to + "\n" + words : "Clicked: " + words);
  }

  // ---------- filling ----------

  function fill(el) {
    // Both are for background.js, which has one way for every tool: it chooses from a list, and it writes into an editor
    // in more than one step.
    if (el.tagName === "SELECT") return { list: true };
    if (el.disabled || el.getAttribute("aria-disabled") === "true") return refused("Element is DISABLED \u2014 cannot fill");
    if (el.isContentEditable) return { editor: true };
    if (!("value" in el)) return refused("Element is not fillable");
    return () => {
      const value = String(order.value ?? "");
      el.focus();
      // The setter of the page's own fields is behind any that a framework has put over it.
      const kind = el.tagName === "TEXTAREA" ? HTMLTextAreaElement : HTMLInputElement;
      Object.getOwnPropertyDescriptor(kind.prototype, "value").set.call(el, value);
      tell(el, new InputEvent("input", { bubbles: true, composed: true, inputType: "insertText", data: value }));
      tell(el, new Event("change", { bubbles: true, composed: true }));
      return said("Filled " + el.tagName + ": " + value.length + " chars");
    };
  }

  // ---------- scrolling ----------

  // What a person's wheel would move: the page, or, where that has nowhere to go, the box in the middle of the window, in
  // which many apps keep all they show. Says what truly moved.
  function scroll() {
    const page = document.scrollingElement || document.documentElement;
    const longer = (box) => box.scrollHeight - box.clientHeight > 1;
    const middle = topmost(innerWidth / 2, innerHeight / 2);
    let boxes = [middle?.contentDocument?.scrollingElement].filter(Boolean);
    for (let at = middle; at && at !== page; at = at.parentElement || at.getRootNode().host) {
      if (longer(at) && /auto|scroll/.test(getComputedStyle(at).overflowY)) boxes.push(at);
    }
    // A page that is held still behind a dialog, or that shows all it has in one box, moves for no wheel.
    const still = boxes.length > 0 && [page, document.body].some((el) => el && /hidden|clip/.test(getComputedStyle(el).overflowY));
    // At the end of a page that does scroll, a small list that happens to stand in the middle is not what is meant.
    if (longer(page) && !still) boxes = order.to ? [] : boxes.filter((box) => box.clientHeight > innerHeight / 2);
    let box, from, asked;
    const moves = (it) => {
      box = it;
      from = it.scrollTop;
      asked = order.to ? order.to[1] : from + (order.pages ? order.pages * it.clientHeight * 0.875 : order.by);
      if (asked === "end") asked = it.scrollHeight - it.clientHeight;
      const left = it.scrollLeft;
      it.scrollTo({ left: order.to ? order.to[0] : left, top: asked, behavior: "instant" });
      return Math.abs(it.scrollTop - from) >= 1 || it.scrollLeft !== left;
    };
    const moved = (still ? [...boxes, page] : [page, ...boxes]).some(moves);
    const down = asked >= from, at = Math.round(box.scrollTop), short = Math.abs(box.scrollTop - asked) > 1;
    // A page that goes from section to section stops elsewhere too.
    const over = down ? box.scrollHeight - box.clientHeight - box.scrollTop <= 1 : box.scrollTop <= 1;
    const name = box === page || box === document.body ? "the page" : box.ownerDocument !== document ? "the frame in the middle" : box.localName + (box.id ? "#" + box.id : box.classList[0] ? "." + box.classList[0] : "");
    if (!moved && short) {
      return "Nothing scrolled: " + (boxes.length || longer(page) ? name + (over ? " is at its " + (down ? "end" : "top") : " went back to where it was. It stops only at its sections, so ask for more px")
        : /^I?FRAME$/.test(middle?.tagName) ? "the page is as high as the window, and in its middle is a frame of another site" : "all of the page is in the window already");
    }
    const words = order.to ? "Scrolled to (" + Math.round(box.scrollLeft) + ", " + at + ")" : "Scrolled " + (down ? "down " : "up ") + Math.round(Math.abs(box.scrollTop - from)) + "px";
    return words + (name === "the page" ? "" : " inside " + name) + (short && over ? ", " + name + " is at its " + (down ? "end" : "top") : "");
  }

  // ---------- the order ----------

  if (order.do === "find") return { el: find() };
  if (order.do === "reach") return { rect: reach(order.el) };
  if (order.do === "focus") return caretInto(order.el);
  if (order.do === "scroll") return scroll();
  if (order.probe) {
    const el = find();
    if (!el) return false;
    if (el.ownerDocument !== document) return "WITHIN";
    for (let root = el.getRootNode(); root instanceof ShadowRoot; root = root.host.getRootNode()) {
      if (root.mode === "closed") return "MAIN";
    }
    return true;
  }
  // The bridge of the page is told first. One that has not heard of this order stands in another page.
  const bridge = globalThis.__mcpContentCommandState;
  if (order.later && !order.deaf && bridge?.active && bridge.heard?.has(order.commandId) === false) return { moved: true };
  try {
    // The bridge claims what it has found, so that a miss leaves the others free to look. For them it is the other way
    // round: after their miss background.js looks in the frames, and a bridge that takes the order only now must not act
    // on what it finds.
    if (!order.bridge && !claimed()) return { taken: true };
    const el = find();
    if (!el) {
      return refused(ref || selector || text || x == null || y == null ? "Element not found"
        : "No element at (" + x + ", " + y + "): the window shows " + innerWidth + " x " + innerHeight + " px");
    }
    if (point && /^I?FRAME$/.test(el.tagName)) {
      return refused("No element at (" + x + ", " + y + ") that can be reached: a frame of another site is there. Take a ref inside it from safari_snapshot");
    }
    const act = order.do === "fill" ? fill(el) : /^(?:hover|double_click|right_click)$/.test(order.do) ? () => gesture(el) : click(el);
    if (act.list || act.editor) return act;
    if (order.bridge && !claimed()) return { taken: true };
    if (typeof act !== "function") return act;
    if (!order.later) return act();
    setTimeout(() => { try { act(); } catch (_) {} }, 0);
    return { scheduled: true };
  } catch (error) {
    return refused(`Content ${order.do} failed: ${error?.message || error}`);
  }
}
