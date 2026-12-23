// A drag as a hand makes it, played in the page (safari_drag).
//
// A page follows a drag in one of three ways and is deaf to the other two: pointer events (dnd-kit, most sliders and crop
// frames), mouse events (older sliders, many maps), and the browser's own drag and drop (most boards, SortableJS in Safari),
// during which the pointer is silent. So the page gets what a hand would cause, in that order: the pointer comes, presses,
// rests (some lists let a row go only after a moment), moves in steps, rests where it wants to go, and lets go. Whether the
// browser's own drag begins is decided after the press, as the browser decides it.
//
// The browser drops something only where the page says that it takes it, so nothing is dropped anywhere else. And the reply
// is made of what stands in the page afterwards: that events were sent does not mean that anything moved.

/**
 * Runs in the page, as one line, so it has no comment that ends with its line. `from` and `to` are each a `selector` or a
 * point `x`, `y` in the window. Returns what is known, as JSON.
 */
/* global window, requestAnimationFrame, browser -- the page's own, and beside it the extension's. */
export async function dragInPage(from, to) {
  /* Each wait begins from a message: in a page that is not in front, a chain of timers soon ticks only once a second. */
  const rest = (ms) => new Promise((done) => {
    const { port1, port2 } = new MessageChannel();
    port1.onmessage = () => { port1.close(); setTimeout(done, ms); };
    port2.postMessage(0);
  });
  /* Until the page has drawn itself, which one that nobody sees may never do. */
  const drawn = () => Promise.race([new Promise((done) => { requestAnimationFrame(done); }), rest(60)]);
  const up = (node) => node.parentElement || node.getRootNode().host || null;
  const around = (node) => { const all = []; for (let at = node; at; at = up(at)) all.push(at); return all; };
  const inside = (node, outer) => Boolean(outer) && around(node).includes(outer);
  /* In web components and frames of the same site as well. */
  const find = (selector, root) => {
    let found = root.querySelector(selector);
    for (const el of found ? [] : root.querySelectorAll("*")) {
      const inner = el.shadowRoot || (el.localName === "iframe" && el.contentDocument);
      found = inner && find(selector, inner);
      if (found) break;
    }
    return found || null;
  };
  const source = from.selector ? find(from.selector, window.document) : null;
  const target = to.selector ? find(to.selector, window.document) : null;
  if (from.selector && !source) return JSON.stringify({ missing: "Source" });
  if (to.selector && !target) return JSON.stringify({ missing: "Target" });

  /* A frame counts from its own corner. */
  let view = (source || target || window).ownerDocument?.defaultView || window;
  const corner = { x: 0, y: 0 };
  const intoFrame = (frame) => { const box = frame.getBoundingClientRect(); corner.x += box.left + frame.clientLeft; corner.y += box.top + frame.clientTop; };
  for (let at = view; at !== window; at = at.parent) intoFrame(at.frameElement);
  const under = ({ x, y }) => {
    let el = view.document.elementFromPoint(x, y);
    while (el?.shadowRoot) {
      const inner = el.shadowRoot.elementFromPoint(x, y);
      if (!inner || inner === el) break;
      el = inner;
    }
    return el;
  };
  const inFrame = ({ x, y }) => ({ x: x - corner.x, y: y - corner.y });
  if (!source && !target) {
    for (let el = under(inFrame(from)); el?.localName === "iframe" && el.contentDocument; el = under(inFrame(from))) {
      intoFrame(el);
      view = el.contentWindow;
    }
  }
  if (source && target && source.ownerDocument !== target.ownerDocument) return JSON.stringify({ apart: true });

  /* The middle of what the window shows of it. */
  const middle = (el) => {
    const box = el.getBoundingClientRect();
    const mid = (a, b, room) => (b > 0 && a < room ? Math.max(a, 0) + Math.min(b, room) : a + b) / 2;
    return { x: mid(box.left, box.right, view.innerWidth), y: mid(box.top, box.bottom, view.innerHeight) };
  };
  const inWindow = (el) => {
    const box = el.getBoundingClientRect();
    const fits = (a, b, room) => (a >= 0 && b <= room) || b - a > room;
    return fits(box.left, box.right, view.innerWidth) && fits(box.top, box.bottom, view.innerHeight) && inside(under(middle(el)), el);
  };
  const bring = (el) => {
    for (const where of ["nearest", "center"]) if (!inWindow(el)) el.scrollIntoView({ block: where, inline: where, behavior: "instant" });
  };
  /* A point holds for the window as it is: it goes along when the window is scrolled for the other end. */
  const there = target ? null : inFrame(to);
  if (source) {
    const before = source.getBoundingClientRect();
    const [a, b] = [before, target?.getBoundingClientRect() || before];
    /* Where both do not fit into the window, the target is brought there while the button is down, as a wheel would. */
    const both = Math.max(a.right, b.right) - Math.min(a.left, b.left) <= view.innerWidth && Math.max(a.bottom, b.bottom) - Math.min(a.top, b.top) <= view.innerHeight;
    if (target && both) bring(target);
    bring(source);
    const after = source.getBoundingClientRect();
    if (there) { there.x += after.left - before.left; there.y += after.top - before.top; }
    /* The page hears of the scrolling a moment later, and a list that hears of it after the press lets go. */
    if (after.left !== before.left || after.top !== before.top) { await drawn(); await drawn(); }
  }
  const goal = () => (target?.isConnected ? middle(target) : there || last);

  /* A slider of the browser's own: which place stands for which value. */
  const along = (slider) => {
    const box = slider.getBoundingClientRect();
    const style = view.getComputedStyle(slider);
    const old = style.appearance === "slider-vertical";
    const tall = old || /^(vertical|sideways)/.test(style.writingMode);
    const [start, length] = tall ? [box.top, box.height] : [box.left, box.width];
    const share = (part) => (old || style.direction === "rtl" ? 1 - part : part);
    const min = Number(slider.min || 0);
    const span = Number(slider.max || 100) - min;
    /* The middle of the knob, some 16 pixels wide, goes from half its width to half its width before the end. */
    return {
      valueAt: (p) => min + span * share(Math.min(1, Math.max(0, ((tall ? p.y : p.x) - start - 8) / (length - 16 || 1)))),
      knob: () => {
        const at = start + 8 + (length - 16) * share(span ? (Number(slider.value) - min) / span : 0);
        return tall ? { x: box.left + box.width / 2, y: at } : { x: at, y: box.top + box.height / 2 };
      },
    };
  };
  /* Where a hand takes hold of it: in the middle, or beside it when what is there has a use of its own. */
  const grasp = (el) => {
    const box = el.getBoundingClientRect();
    const free = (p) => {
      const all = around(under(p));
      return all.includes(el) && !all.slice(0, all.indexOf(el)).some((one) => one.matches("a[href],img,button,input,select,textarea,video,audio,[role=button],[contenteditable=true]"));
    };
    const beside = [[0.5, 0.15], [0.5, 0.85], [0.1, 0.5], [0.9, 0.5], [0.05, 0.1], [0.95, 0.1]].map(([x, y]) => ({ x: box.left + box.width * x, y: box.top + box.height * y }));
    return [middle(el), ...beside].find(free) || middle(el);
  };
  const start = source?.matches("input[type=range]") ? along(source).knob() : source ? grasp(source) : inFrame(from);
  const hit = under(start);
  const pressed = source && !inside(hit, source) ? source : hit;
  if (!pressed) return JSON.stringify({ missing: "Source" });
  const thing = source || pressed;
  const slider = pressed.matches("input[type=range]") ? pressed : null;
  if (slider?.matches(":disabled")) return JSON.stringify({ off: true });

  /* ---------- what stood where ---------- */
  const words = (el) => (/^(HTML|BODY)$/.test(el.tagName) ? "" : (el.getAttribute("aria-label") || el.textContent || "").replace(/\s+/g, " ").trim());
  const name = (el, said = words(el)) => {
    /* Much text is told by its beginning, which is mostly a title. */
    const texts = said.length > 40 && !el.getAttribute("aria-label") ? el.ownerDocument.createTreeWalker(el, 4) : null;
    let text = texts ? "" : said;
    while (!text && texts?.nextNode()) text = texts.currentNode.data.replace(/\s+/g, " ").trim();
    return el.tagName + (el.id ? `#${el.id}` : "") + (text ? ` "${text.length > 40 ? `${text.slice(0, 40)}\u2026` : text}"` : "");
  };
  /* The first words of a list are those of a row. It is told by its heading, in it or before it. */
  const listName = (list, row) => {
    const head = list.firstElementChild;
    let said = head && head.localName !== row.localName ? words(head) : "";
    for (let at = list, i = 0; at && !said && i < 3; at = up(at), i++) {
      const before = at.previousElementSibling;
      said = at.getAttribute("aria-label") || (before && (before.localName !== at.localName || !before.children.length) ? words(before) : "");
      if (said.length > 40) said = "";
    }
    return name(list, said);
  };
  const way = (node) => around(node.host || node).map((one) => (one.parentNode ? Array.from(one.parentNode.children).indexOf(one) : 0)).join("/");
  const place = (el) => {
    const holder = el.parentNode;
    const peers = Array.from(holder.children).filter((one) => one.localName === el.localName);
    const [box, outer] = [el.getBoundingClientRect(), up(el).getBoundingClientRect()];
    return {
      holder, way: way(holder), index: peers.indexOf(el), of: peers.length, width: box.width, height: box.height,
      left: box.left - outer.left + up(el).scrollLeft, top: box.top - outer.top + up(el).scrollTop,
    };
  };
  const mark = (el) => el.children.length + (words(el).slice(0, 200) || el.outerHTML.slice(0, 300));
  /* What is dragged may be the thing itself, what it is part of (a card by its handle), or what lies in it (a map). */
  const all = around(pressed).filter((el) => up(el) && el !== view.document.body);
  const places = all.slice(0, all.indexOf(thing) + 9).map((el) => ({ el, was: place(el), mark: mark(el), root: el.getRootNode() }));
  const amount = () => {
    const meter = slider || thing.closest("[aria-valuenow]") || thing.querySelector("[aria-valuenow],input[type=range]");
    return meter?.isConnected ? (meter.localName === "input" ? meter.value : meter.getAttribute("aria-valuenow")) : null;
  };
  const amountBefore = amount();
  const names = { from: name(thing), over: source && !inside(hit, source) && hit ? name(hit) : null };
  const changes = [];
  const watch = new view.MutationObserver((records) => { if (changes.length < 5000) changes.push(...records); });
  for (const root of new Set([view.document, pressed.getRootNode(), (target || pressed).getRootNode()])) {
    watch.observe(root, { subtree: true, childList: true, attributes: true, attributeOldValue: true, characterData: true, characterDataOldValue: true });
  }

  /* ---------- the pointer ---------- */
  let last = start;
  let buttons = 0;
  let quiet = false;
  const send = (type, Kind, el, p, more) => el.dispatchEvent(new view[Kind](type, {
    bubbles: true, cancelable: true, composed: true, view, clientX: p.x, clientY: p.y, screenX: view.screenX + p.x, screenY: view.screenY + p.y,
    movementX: p.x - last.x, movementY: p.y - last.y, button: 0, buttons, ...more,
  }));
  const POINTER = { pointerId: 1, pointerType: "mouse", isPrimary: true, width: 1, height: 1 };
  const pointer = (what, el, p, more) => send(`pointer${what}`, "PointerEvent", el, p, { ...POINTER, button: -1, pressure: buttons / 2, ...more });
  const mouse = (what, el, p, more) => (quiet && /^(down|move|up)$/.test(what)) || send(`mouse${what}`, "MouseEvent", el, p, more);

  /* A page that takes the pointer for one element hears everything there. The browser gives a script's pointer to nobody. */
  const proto = view.Element.prototype;
  const { setPointerCapture, releasePointerCapture, hasPointerCapture } = proto;
  let wanted = null;
  let holder = null;
  proto.setPointerCapture = function (id) { if (id !== 1) setPointerCapture.call(this, id); else if (buttons) wanted = this; };
  proto.releasePointerCapture = function (id) { if (id !== 1) releasePointerCapture.call(this, id); else if (wanted === this) wanted = null; };
  proto.hasPointerCapture = function (id) { return id === 1 ? wanted === this : hasPointerCapture.call(this, id); };
  const handOver = () => {
    if (wanted && !wanted.isConnected) wanted = null;
    if (wanted === holder) return;
    const before = holder;
    holder = wanted;
    if (before) send("lostpointercapture", "PointerEvent", before, last, { ...POINTER, cancelable: false });
    if (holder) send("gotpointercapture", "PointerEvent", holder, last, { ...POINTER, cancelable: false });
  };

  let here = null;
  const goOver = (el, p) => {
    if (el === here) return;
    const before = here;
    const [left, entered] = [around(before), around(el)];
    here = el;
    const tell = (what, one, more) => { pointer(what, one, p, more); mouse(what, one, p, more); };
    const alone = { bubbles: false, cancelable: false, composed: false };
    if (before) tell("out", before, { relatedTarget: el });
    for (const one of left) if (!entered.includes(one)) tell("leave", one, { ...alone, relatedTarget: el });
    tell("over", el, { relatedTarget: before });
    for (const one of entered.reverse()) if (!left.includes(one)) tell("enter", one, { ...alone, relatedTarget: before });
  };
  const slide = (p) => {
    const before = slider.value;
    Object.getOwnPropertyDescriptor(view.HTMLInputElement.prototype, "value").set.call(slider, String(along(slider).valueAt(p)));
    if (slider.value !== before) slider.dispatchEvent(new view.Event("input", { bubbles: true, composed: true }));
  };
  /* From beside a page that refuses scripts, it cannot be heard whether the page takes the pointer for what was pressed.
     Most do, and what listens further out hears it all the same. */
  const beside = typeof browser === "object" && Boolean(browser?.runtime?.id);
  const lying = (p) => under(p) || view.document.documentElement;
  const hears = (p) => holder || (beside && buttons ? pressed : lying(p));
  const movePointer = (p) => {
    handOver();
    goOver(holder || lying(p), p);
    const el = hears(p);
    const same = { clientX: p.x, clientY: p.y, movementX: p.x - last.x, movementY: p.y - last.y, buttons, ...POINTER, button: -1, view };
    pointer("move", el, p, { coalescedEvents: [new view.PointerEvent("pointermove", same)] });
    mouse("move", el, p);
    if (slider && buttons) slide(p);
    last = p;
  };
  const letGo = (p) => {
    const held = holder;
    const el = hears(p);
    buttons = 0;
    pointer("up", el, p, { button: 0 });
    wanted = null;
    handOver();
    mouse("up", held || lying(p), p, { detail: 1 });
    if (slider && slider.value !== amountBefore) slider.dispatchEvent(new view.Event("change", { bubbles: true }));
    /* A press and a release make a click on what both lie in. Lists that swallow it would swallow the next real one instead. */
    const both = held || around(pressed.isConnected ? pressed : null).find((one) => inside(lying(p), one));
    if (both) send("click", "PointerEvent", both, p, { ...POINTER, detail: 1 });
  };

  /* ---------- the browser's own drag and drop ---------- */
  /* What it would carry. Some lists make a row draggable only when it is pressed, so this is asked after that. */
  const carried = () => around(pressed).find((el) => {
    const how = view.getComputedStyle(el).webkitUserDrag;
    return how === "element" || (how !== "none" && el.draggable);
  });
  let item = null;
  let over = null;
  let taken = false;
  let starting = false;
  let effect = "none";
  let allowed = "uninitialized";
  const cargo = view.DataTransfer ? new view.DataTransfer() : null;
  /* What a page sets here is dropped by Safari when a script made the object, and a page says no with it. */
  if (cargo) {
    Object.defineProperties(cargo, {
      dropEffect: { get: () => effect, set: (value) => { if (/^(none|copy|link|move)$/.test(value)) effect = value; } },
      effectAllowed: { get: () => allowed, set: (value) => { if (starting) allowed = String(value); } },
    });
  }
  const drag = (type, el, p, more) => send(type, "DragEvent", el, p, { dataTransfer: cargo, ...more });
  const lift = async (p) => {
    item = quiet || slider || !cargo ? null : carried() || null;
    if (!item) return;
    starting = true;
    if (/^(img|a)$/.test(item.localName)) cargo.setData("text/uri-list", item.currentSrc || item.href);
    const goes = drag("dragstart", item, start);
    starting = false;
    if (!goes) { item = null; return; }
    wanted = null;
    pointer("cancel", holder || here, p, { cancelable: false });
    handOver();
    /* The page has seen its row being lifted before anything is under it. */
    await rest(60);
    await rest(0);
    await rest(0);
  };
  const carry = (p) => {
    drag("drag", item, p);
    const el = lying(p);
    const offered = /^link/.test(allowed) ? "link" : /^(move|none)$/.test(allowed) ? allowed : "copy";
    if (el !== over) {
      const before = over;
      over = el;
      effect = offered;
      drag("dragenter", el, p, { relatedTarget: before });
      effect = "none";
      if (before) drag("dragleave", before, p, { relatedTarget: el, cancelable: false });
    }
    effect = offered;
    const held = !drag("dragover", el, p);
    taken = held && effect !== "none" && (/^(all|uninitialized)$/.test(allowed) || allowed.toLowerCase().includes(effect));
    last = p;
  };
  const drop = (p) => {
    if (taken) drag("drop", over, p);
    else { effect = "none"; drag("dragleave", over, p, { cancelable: false }); }
    buttons = 0;
    drag("dragend", item, p, { cancelable: false });
  };

  /* ---------- what a page behind others waits for ---------- */
  /* A transition stands still at its beginning there, and the page never hears of its end: many a list puts the row in its
     new place only then. Whether time goes by for it is seen by looking twice. */
  const settled = new Map(view.document.getAnimations().map((one) => [one, null]));
  const finish = (one) => {
    const { endTime } = one.effect.getComputedTiming();
    one.finish();
    const about = { bubbles: true, elapsedTime: endTime / 1000 };
    if (one.transitionProperty) one.effect.target.dispatchEvent(new view.TransitionEvent("transitionend", { ...about, propertyName: one.transitionProperty }));
    else if (one.animationName) one.effect.target.dispatchEvent(new view.AnimationEvent("animationend", { ...about, animationName: one.animationName }));
    else one.dispatchEvent(new view.AnimationPlaybackEvent("finish", { currentTime: endTime }));
  };
  const settle = () => {
    let left = 0;
    for (const one of view.document.getAnimations()) {
      if (settled.get(one) === null || one.playState !== "running" || !(one.playbackRate > 0) || !Number.isFinite(one.effect?.getComputedTiming().endTime)) continue;
      const stands = settled.get(one) === one.currentTime;
      settled.set(one, one.currentTime);
      if (stands) finish(one); else left++;
    }
    return left;
  };
  /* A list that looks every moment what is under the pointer looks once a second there. */
  const { setInterval, clearInterval } = view;
  const looks = new Map();
  view.setInterval = (work, ...more) => {
    const id = setInterval.call(view, typeof work === "function" ? function (...given) { if (looks.has(id)) looks.set(id, looks.get(id) + 1); return work.apply(this, given); } : work, ...more);
    if (typeof work === "function" && !(more[0] > 500)) looks.set(id, 0);
    return id;
  };
  view.clearInterval = (id) => { looks.delete(id); clearInterval.call(view, id); };

  /* ---------- the drag ---------- */
  const toward = (a, b, share) => ({ x: a.x + (b.x - a.x) * share, y: a.y + (b.y - a.y) * share });
  const away = (a, b) => Math.hypot(b.x - a.x, b.y - a.y);
  const boxes = [view.document.scrollingElement || view.document.documentElement, ...places.map(({ el }) => el)];
  let scrolls = [];
  let end = null;
  let onTop = null;
  try {
    movePointer(start);
    buttons = 1;
    /* A slider of the browser's own would follow the person's mouse from now on: it does not hear the release. */
    const hush = (event) => { event.preventDefault(); Object.defineProperty(event, "defaultPrevented", { value: false }); };
    if (slider) view.addEventListener("mousedown", hush, { capture: true, once: true });
    quiet = !pointer("down", pressed, start, { button: 0 });
    const still = !mouse("down", pressed, start, { detail: 1 });
    view.removeEventListener("mousedown", hush, true);
    if (slider) slide(start);
    await rest(300);

    const far = away(start, goal()) || 1;
    movePointer(toward(start, goal(), Math.min(1, 5 / far)));
    await drawn();
    if (!still) await lift(last);
    if (!item) { movePointer(toward(start, goal(), Math.min(1, 12 / far))); await drawn(); }
    const go = item ? carry : movePointer;
    for (let tries = 0; tries < 3; tries++) {
      /* Only now: some lists give up when the window is scrolled before the drag has begun. */
      if (target) bring(target);
      scrolls = boxes.map((el) => [el.scrollLeft, el.scrollTop]);
      /* It stays where the target is now: rows make room under the pointer, and to follow them would turn that round. */
      const begin = last;
      end = goal();
      const top = under(end);
      if (!tries && target && top && !inside(top, target) && !inside(top, thing)) onTop = name(top);
      const steps = Math.min(12, Math.max(5, Math.ceil(away(begin, end) / 40)));
      for (let i = 1; i <= steps; i++) {
        go(toward(begin, end, i / steps));
        await drawn();
      }
      /* Rows that make room move for a while, and what hears the pointer looks again only when it has moved. */
      let seen = null;
      for (let i = 1; i <= 24; i++) {
        await rest(70);
        settle();
        go({ x: end.x + (i % 2), y: end.y + (i % 2) });
        if (i === 4) seen = new Map(looks);
        if (seen && i % 2 === 0 && [...looks].every(([id, times]) => times > (seen.get(id) || 0) || !seen.has(id))) break;
      }
      /* In a long list the rows that close up may have pushed the target on instead. */
      const box = target?.isConnected ? target.getBoundingClientRect() : null;
      const reached = !box || (end.x >= box.left && end.x <= box.right && end.y >= box.top && end.y <= box.bottom);
      const now = goal();
      if (reached || (now.x - end.x) * (end.x - start.x) + (now.y - end.y) * (end.y - start.y) <= 0) break;
    }
    await rest(60);
    if (item) drop(end); else letGo(end);
  } finally {
    Object.assign(proto, { setPointerCapture, releasePointerCapture, hasPointerCapture });
    Object.assign(view, { setInterval, clearInterval });
  }

  /* ---------- what stands where now ---------- */
  const told = (el, was, is) => {
    /* What is made anew in the same place, or pushed on by something new before it, was not moved. */
    const same = is.holder === was.holder || (!was.holder.isConnected && is.way === was.way);
    const pushed = same && is.index - was.index === is.of - was.of;
    return pushed ? null : { was: { in: listName(was.holder.host || was.holder, el), index: was.index + 1, of: was.of }, is: { in: listName(is.holder.host || is.holder, el), index: is.index + 1, of: is.of }, same };
  };
  const compare = () => {
    let anew = 0;
    for (const { el, was, mark: seen, root } of places.filter(({ el }) => !el.isConnected).toReversed()) {
      const twins = Array.from(root.querySelectorAll(el.localName)).filter((one) => mark(one) === seen);
      if (twins.length === 1) {
        const moved = told(twins[0], was, place(twins[0]));
        if (moved) return moved;
      }
      anew ||= twins.length;
    }
    const agrees = ({ x, y }) => x * (end.x - start.x) + y * (end.y - start.y) > 0;
    const connected = places.filter(({ el }) => el.isConnected).map(({ el, was }) => ({ el, was, is: place(el) }));
    for (const [i, { el, was, is }] of connected.entries()) {
      const what = el === thing ? {} : { what: name(el), within: inside(el, thing) };
      const moved = told(el, was, is);
      if (moved) return { ...what, ...moved };
      const by = { x: Math.round(is.left - was.left), y: Math.round(is.top - was.top) };
      const size = (one) => [one.was.width, one.was.height, one.is.width, one.is.height].map(Math.round);
      const grew = (one) => { const [a, b, c, d] = size(one); return Math.abs(a - c) > 2 || Math.abs(b - d) > 2; };
      const shifted = Math.abs(by.x) > 2 || Math.abs(by.y) > 2;
      if (shifted ? el === thing || agrees(by) : el === thing && grew({ was, is })) {
        const box = el.getBoundingClientRect();
        /* The corner of a frame is dragged for the sake of the frame. */
        const frame = [{ el, was, is }, connected[i + 1]].find((one) => one && grew(one));
        return {
          ...what, ...(shifted ? { by, at: { x: Math.round(box.left + corner.x), y: Math.round(box.top + corner.y) } } : {}),
          ...(frame && !item ? { size: size(frame), ...(frame.el === el ? {} : { frame: name(frame.el) }) } : {}),
        };
      }
    }
    if (!thing.isConnected) return anew ? { anew: anew > 1 } : { gone: true };
    for (const [i, el] of boxes.entries()) {
      const [x, y] = [Math.round(el.scrollLeft - scrolls[i][0]), Math.round(el.scrollTop - scrolls[i][1])];
      if (Math.abs(x) > 2 || Math.abs(y) > 2) return { scrolled: { x, y }, ...(el === thing ? {} : { what: i ? name(el) : "the page" }) };
    }
    return null;
  };
  let moved = null;
  let before = "";
  for (let i = 0; i < 8; i++) {
    await rest(100);
    const moving = settle();
    moved = compare();
    const now = JSON.stringify([moved, amount()]);
    if (now === before && !moving && (moved || amount() !== amountBefore)) break;
    before = now;
  }
  changes.push(...watch.takeRecords());
  watch.disconnect();
  /* The agent's pointer, and what only a screen reader hears, are no answer of the page. */
  const mine = (node) => (node.nodeType === 1 ? node : node.parentElement)?.closest("safari-mcp-pointer,[aria-live],[role=status]");
  const [left, came, values] = [new Set(), new Set(), new Map()];
  let reacted = false;
  for (const { type, target: node, attributeName, oldValue, addedNodes, removedNodes } of changes) {
    if (mine(node) || Array.from(addedNodes).some((one) => one.localName === "safari-mcp-pointer")) continue;
    reacted = true;
    for (const one of removedNodes) if (!came.has(one)) left.add(one);
    for (const one of addedNodes) if (!left.has(one)) came.add(one);
    if (type === "childList") continue;
    if (!values.has(node)) values.set(node, new Map());
    if (!values.get(node).has(attributeName)) values.get(node).set(attributeName, oldValue || "");
  }
  /* A style that was set and taken back is written in other words than the page's author did. */
  const plain = (key, text) => { const one = view.document.createElement("i"); if (key === "style") one.style.cssText = text; return key === "style" ? one.style.cssText : text; };
  const differs = ([node, olds]) => node.isConnected && Array.from(olds).some(([key, old]) => plain(key, (key ? node.getAttribute(key) : node.data) || "") !== plain(key, old));
  const changed = [...came].some((one) => one.isConnected) || [...left].some((one) => !one.isConnected) || [...values].some(differs);
  const amounts = [amountBefore, amount()];
  return JSON.stringify({
    ...names, to: item && !target ? name(over) : null, own: Boolean(item), taken, onTop, moved, reacted, changed, slider: Boolean(slider),
    ...(amounts[0] !== amounts[1] && !amounts.includes(null) ? { amounts } : {}),
    drawing: Boolean(pressed.closest("canvas") || thing.querySelector("canvas")), bare: /^(HTML|BODY)$/.test(pressed.tagName),
  });
}

/** AppleScript cannot wait for the page, so the page keeps its answer until it is asked for it. */
export const dragJS = (from, to) => `(function(){var said=window.__mcpDragged={};var run=(${dragInPage})(${JSON.stringify(from)},${JSON.stringify(to)});` +
  "run.then(function(facts){said.facts=facts},function(e){said.failed=String(e&&e.message||e)});return run})()";
export const DRAGGED_JS = "JSON.stringify(window.__mcpDragged||{gone:true})";

// ---------- in words ----------

const point = ({ x, y }) => `(${x}, ${y})`;
const no = (why) => new Error(`safari_drag: ${why}`);

/** What safari_drag says to what the page gave back. */
export function toldDrag(facts, from, to) {
  if (facts.missing) {
    const { selector, ...place } = facts.missing === "Source" ? from : to;
    return `${facts.missing} not found: ${selector ?? `nothing is at ${point(place)} in the window`}`;
  }
  if (facts.apart) throw no("nothing was dragged. The two are in different frames of the page: name two places in the same one.");
  if (facts.off) throw no("nothing was dragged, because the slider is disabled.");

  const { moved, amounts } = facts;
  const onto = to.selector ?? facts.to ?? point(to);
  const now = [];
  if (amounts) now.push(`its value was ${amounts[0]} and is ${amounts[1]} now${facts.slider ? " (safari_fill sets an exact one)" : ""}`);
  if (moved) {
    const it = moved.what ? `${moved.what}${moved.within ? " in it" : ""}` : "it";
    if (moved.gone) now.push("it is not on the page any more");
    if ("anew" in moved) now.push(`the page has drawn it anew${moved.anew ? ", and more than one thing looks like it now: safari_snapshot shows them" : ", in the same place"}`);
    if (moved.scrolled) now.push(`${it} was scrolled by ${point(moved.scrolled)}`);
    if (moved.was) now.push(`${it} was ${moved.was.index} of ${moved.was.of} in ${moved.was.in} and is ${moved.is.index} of ${moved.is.of} ${moved.same ? "there" : `in ${moved.is.in}`} now`);
    if (moved.by) now.push(`${it} moved by ${point(moved.by)} and is at ${point(moved.at)} now`);
    if (moved.size) now.push(`${moved.frame ?? it} was ${moved.size[0]} x ${moved.size[1]} and is ${moved.size[2]} x ${moved.size[3]} now`);
  }
  if (now.length) return `Dragged ${facts.from} to ${onto}: ${now.join(", and ")}.${facts.own && !facts.taken ? " The page took no drop there, so look whether that stays." : ""}`;

  const above = facts.onTop ? ` ${facts.onTop} lies over it there.` : "";
  if (facts.own && !facts.taken) {
    throw no(`${facts.from} was not dropped and is where it was. The page takes nothing on ${onto}.${above} Name what takes it, such as a list, a column or a drop zone.`);
  }
  const elsewhere = "Something else on the page has changed: safari_snapshot with diff shows what.";
  if (facts.own) return `${onto} took the drop of ${facts.from}, which is where it was so far. ${facts.changed ? elsewhere : "Look again in a moment."}`;
  if (facts.drawing) return `Dragged ${facts.from} to ${onto}. What a canvas shows cannot be told from here: look at it with safari_screenshot.`;
  if (facts.changed) return `Dragged ${facts.from} to ${onto}. It is where it was. ${elsewhere}`;
  if (facts.bare) throw no(`nothing was dragged. ${from.selector ?? `At ${point(from)}`} is only the page itself. Name the thing that is to be moved.`);
  throw no(`${facts.from} is where it was. ${facts.reacted ? "What the page did while it was dragged, it took back." : "The page did not answer the drag."}` +
    `${facts.over ? ` ${facts.over} lies over it.` : above} If it is moved by a handle of its own, name the handle.`);
}
