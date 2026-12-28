// The agent's own pointer, drawn on a page while a person is looking at it.
//
// It travels to the thing the agent is about to use, presses, and rests there. When the agent waits for the person, one
// sentence at the top of the page says what for, with the one word to press afterwards. It is a picture and nothing
// more: it takes no clicks (that one word does), it changes nothing in the page, and what an agent reads never contains it.
//
// The background puts this file into a page only when an agent works there, so the pages a person browses alone never
// carry it. Most pages an agent works in are not in view either. Then nothing is drawn and nobody waits: the page keeps the
// last order and shows it if somebody comes to look soon.
//
// It runs in the isolated world and draws in a closed shadow tree. Everything a person reads arrives translated from the
// background. Only ASCII outside comments: Safari does not read scripts as UTF-8.
(() => {
  "use strict";
  if (globalThis.__mcpPresence) return;

  const REST_MS = 20000; // no order for so long: the pointer turns hollow
  const LEAVE_MS = 75000; // and then it goes
  const STOPPED_MS = 6000; // the person took over, so it does not stay in the way
  const ASKED_MS = 1860000; // the server gives a question up a minute earlier; nobody says so once the extension is switched off
  const AWAY_MS = 20000; // no picture takes so long: whoever takes it is gone
  const STEADY_MS = 500; // nobody has read a question yet that is on the page for less
  const PUT_BACK = 60; // for each order: a dialog that counts down is written anew every second, and the agent asks again after a minute
  const UNDER = 72; // what the pointer and its name need under a field
  const ARROW = "M0 0v16.4l3.8-3.6 2.6 6.1 3-1.3-2.6-5.9h5.6z";
  // The agent's name in a sentence comes between these two, and is drawn as its tag: the same one as in the popover.
  const NAME = /\uE000([^\uE001]*)\uE001/;
  const TOUCHES = ["pointerdown", "mousedown", "pointerup", "mouseup", "click", "dblclick"];
  const KEYS = ["keydown", "keypress", "keyup"];

  // The page's own rules reach an element of the page, and `!important` inside the shadow tree is what outranks them.
  const CSS = `
:host{all:initial!important;position:fixed!important;inset:0 auto auto 0!important;display:block!important;width:0!important;height:0!important;overflow:visible!important;pointer-events:none!important;z-index:2147483647!important;direction:ltr!important}
@media print{:host{display:none!important}}
*{box-sizing:border-box}
[hidden]{display:none!important}
.all{width:100px}
.away{opacity:0!important}
.x,.y,.me{position:absolute;left:0;top:0}
.x,.y{will-change:transform}
.me{--c:#D04500;transition:opacity .2s}
.me.faint{opacity:.22}
.arrow{position:absolute;left:-3.4px;top:-3.4px;width:30px;height:40.3px;overflow:visible;transform-origin:3.4px 3.4px;fill:var(--c);stroke:#fff;stroke-width:1.6;stroke-linejoin:round;paint-order:stroke;filter:drop-shadow(0 2px 3px rgba(0,0,0,.32))}
.tag{position:absolute;left:19px;top:30px;max-width:240px;padding:6px 11px 7px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font:600 16px/1.1 -apple-system,system-ui,sans-serif;color:#fff;background:var(--c);border-radius:5px 14px 14px 14px;box-shadow:0 0 0 1.5px #fff,0 3px 8px rgba(0,0,0,.25)}
.tag.left{left:auto;right:4px;top:26px;border-radius:14px 5px 14px 14px}
.tag.up{top:auto;bottom:6px;left:8px;border-radius:14px 14px 14px 5px}
.tag.up.left{left:auto;right:8px;border-radius:14px 14px 5px 14px}
.hollow .arrow{fill:#fff;stroke:var(--c);stroke-width:2.2}
.hollow .tag{background:#fff;color:var(--c);box-shadow:0 0 0 2px var(--c)}
.wave{position:absolute;left:-24px;top:-24px;width:48px;height:48px;border-radius:50%;opacity:0;border:3px solid var(--c);box-shadow:0 0 0 1px rgba(255,255,255,.75),inset 0 0 0 1px rgba(255,255,255,.75)}
.ring{position:fixed;opacity:0;box-shadow:0 0 0 2.5px #D04500,0 0 0 4px rgba(255,255,255,.85)}
.line{--ground:#fff;--ink:#1D1D1F;--c:#D04500;--on:#fff;position:fixed;top:14px;left:50%;translate:-50% 0;width:max-content;max-width:min(600px,calc(100vw - 28px));padding:13px 20px 15px;border-radius:18px;background:var(--ground);color:var(--ink);font:400 19px/1.6 -apple-system,system-ui,sans-serif;letter-spacing:-.01em;text-wrap:balance;box-shadow:0 0 0 1px rgba(0,0,0,.08),0 10px 34px rgba(0,0,0,.22);transition:opacity .2s}
.line.faint{opacity:.16}
.line strong{font-weight:650}
.then{display:inline-block;max-width:100%}
.name{position:relative;display:inline-block;margin-left:.68em;padding:0 .4em .08em;border-radius:4px .5em .5em .5em;background:var(--c);color:var(--on);font-weight:650;line-height:1.2;white-space:nowrap}
[dir="rtl"] .name{margin-left:.8em}
.name svg{position:absolute;left:-.72em;top:-.16em;width:.75em;height:1.01em;overflow:visible;fill:var(--c);stroke:var(--c);stroke-width:1.6;stroke-linejoin:round}
button{all:unset;box-sizing:border-box;display:inline-block;max-width:100%;pointer-events:auto;cursor:pointer;padding:.04em .48em .12em;border-radius:.42em;background:var(--ink);color:var(--ground);font-weight:650;line-height:1.25;transition:scale .1s,opacity .15s}
button:hover{opacity:.86}
button:active{scale:.97}
button:disabled{opacity:.45;cursor:default}
button:focus-visible{outline:2.5px solid var(--ink);outline-offset:2px}
@media (prefers-color-scheme:dark){.line{--ground:#2C2C2E;--ink:#F5F5F7;--c:#FF8A50;--on:#1D1D1F;box-shadow:0 0 0 1px rgba(255,255,255,.14),0 10px 34px rgba(0,0,0,.5)}}
@media (prefers-contrast:more){.me,.ring{--c:#A83800}.line{box-shadow:0 0 0 2px var(--ink)}}
@media (prefers-contrast:more) and (prefers-color-scheme:light){.line{--c:#A83800}}
`;

  let ui = null; // the drawn elements
  let at = null; // where the tip is, in the window
  let before = null; // where it was when it left
  let state = "working"; // or "waiting", "stopped"
  let kept = null; // the order that came while nobody was looking: { order, since }
  let mouse = null; // the person's own, while the pointer is drawn
  let timer = 0;
  let away = 0; // a timer, for as long as a picture is taken

  const calm = () => matchMedia("(prefers-reduced-motion: reduce)").matches;
  const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const clamp = (value, low, high) => Math.max(low, Math.min(value, Math.max(low, high)));
  const room = () => ({ width: document.documentElement.clientWidth || innerWidth, height: innerHeight });
  const within = (box, x, y) => Boolean(box) && x > box.left && x < box.right && y > box.top && y < box.bottom;
  const over = (box, other) => Boolean(box) && other.left < box.right && other.right > box.left && other.top < box.bottom && other.bottom > box.top;
  const answer = () => ({ drawn: true, seen: document.hasFocus(), x: at.x, y: at.y });

  // ---------- the elements ----------

  function make(tag, className, parent) {
    const element = document.createElement(tag);
    if (className) element.className = className;
    parent?.append(element);
    return element;
  }

  function arrow(parent, className) {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("viewBox", "-2 -2 17.5 23.5");
    svg.setAttribute("aria-hidden", "true");
    if (className) svg.setAttribute("class", className);
    const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
    path.setAttribute("d", ARROW);
    svg.append(path);
    parent.append(svg);
    return svg;
  }

  function draw() {
    if (!ui) {
      const host = document.createElement("safari-mcp-pointer");
      host.setAttribute("popover", "manual");
      const root = host.attachShadow({ mode: "closed" });
      const sheet = new CSSStyleSheet();
      sheet.replaceSync(CSS);
      root.adoptedStyleSheets = [sheet];
      const all = make("div", "all", root);
      const rings = make("div", "", all);
      const x = make("div", "x", all);
      x.setAttribute("aria-hidden", "true"); // the sentence is for ears too, the pointer is only for eyes
      const y = make("div", "y", x);
      const me = make("div", "me", y);
      const wave = make("i", "wave", me);
      const line = make("div", "line", all);
      line.setAttribute("role", "status");
      line.hidden = true;
      ui = { host, root, all, rings, x, y, me, wave, arrow: arrow(me, "arrow"), tag: make("b", "tag", me), line, said: "", boxes: {} };
      for (const type of TOUCHES) addEventListener(type, touched, { capture: true });
      for (const type of KEYS) addEventListener(type, keyed, { capture: true });
      addEventListener("mousemove", stepAside, { capture: true, passive: true });
      addEventListener("keydown", stepAsideForWords, { capture: true, passive: true });
      addEventListener("resize", settle, { passive: true });
      addEventListener("pagehide", remove);
    }
    ui.saved = 0;
    ui.all.hidden = false;
    place(true);
    return ui;
  }

  // The page may have thrown it out, or opened something over it: what was opened last lies on top. And a page that opens a
  // modal dialog makes everything outside of it dead to the person's hand, what lies on top of it too. So a word to press
  // is inside of the dialog for as long as that is open.
  function place(raise) {
    const { host, line, root } = ui;
    const home = (!line.hidden && modal()) || document.documentElement;
    if (host.parentNode !== home) home.append(host);
    // Many such dialogs live in a component, and from the document nobody sees what happens in there.
    for (let tree = home.getRootNode(); tree.host; tree = tree.host.getRootNode()) watch.observe(tree, DIALOGS);
    if (host.showPopover) {
      const open = () => host.matches(":popover-open");
      if (raise && open() && !root.activeElement) host.hidePopover(); // not from under the person's keyboard
      if (!open()) host.showPopover();
    }
    unzoom(); // and not before: on top of everything it no longer counts that the dialog may still grow into place
  }

  // A page can enlarge itself, and what is drawn in it too, while every place here is one in the window: so a hundred has to
  // measure a hundred. Measured and not asked for, because not every Safari counts boxes on such a page the same way.
  function unzoom() {
    const { all } = ui;
    all.style.zoom = "";
    const { width } = all.getBoundingClientRect();
    if (width) all.style.zoom = 100 / width;
  }

  // The dialog that was opened last. Its backdrop covers the page, so it is what lies in the corner.
  function modal() {
    const is = (node) => node.localName === "dialog" && node.matches(":modal");
    let node = document.elementFromPoint(1, 1);
    for (let inner; (inner = node?.shadowRoot?.elementFromPoint(1, 1)) && inner !== node;) node = inner;
    for (; node; node = node.assignedSlot || node.parentNode || node.host) if (is(node)) return node;
    return [...document.querySelectorAll("dialog[open]")].filter(is).pop();
  }

  // Such a dialog opens, closes, is written anew for the next step of a sign-in or thrown out while the question stands.
  // None of that is meant for the drawing, so it is put back. A page that throws it out every time wins in the end.
  const DIALOGS = { subtree: true, childList: true, attributeFilter: ["open"] };
  const watch = new MutationObserver((changes) => {
    if (!ui || ui.line.hidden) return;
    if (!ui.host.isConnected) {
      if (++ui.saved > PUT_BACK) return;
    } else if (!changes.some((change) => change.type === "attributes")) return;
    place();
  });

  function remove() {
    clearTimeout(timer);
    watch.disconnect();
    for (const type of TOUCHES) removeEventListener(type, touched, { capture: true });
    for (const type of KEYS) removeEventListener(type, keyed, { capture: true });
    removeEventListener("mousemove", stepAside, { capture: true });
    removeEventListener("keydown", stepAsideForWords, { capture: true });
    removeEventListener("resize", settle);
    removeEventListener("pagehide", remove);
    ui?.host.remove();
    ui = null;
    before = at;
    at = mouse = null;
  }

  async function leave() {
    clearTimeout(timer);
    if (!ui) return;
    const mine = ui;
    const fade = mine.all.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 260, easing: "ease-out", fill: "forwards" });
    await Promise.race([fade.finished, pause(400)]).catch(() => {});
    if (ui !== mine) return;
    // An order that came during the fade wants it back.
    if (fade.playState === "idle") return;
    remove();
  }

  // ---------- where ----------

  // The same search the click itself makes (command-content.js), so the pointer arrives where the click will land.
  function find(target) {
    if (!target) return [];
    const deep = (selector) => {
      document.dispatchEvent(new InputEvent("__mcp_ref", { data: selector, cancelable: true })); // askForRef there
      return typeof deepQuery === "function" ? deepQuery(selector) : document.querySelector(selector);
    };
    const byRef = (ref) => deep(`[data-mcp-ref="${String(ref).replace(/["\\]/g, "\\$&")}"]`);
    try {
      if (target.fields) return target.fields.map((selector) => deep(selector)).filter(shown);
      if (target.focused) return [focused()].filter(shown);
      const element = typeof clickTarget === "function" ? clickTarget(target)
        : target.ref ? byRef(target.ref) : target.selector ? deep(target.selector) : null;
      return shown(element) ? [element] : [];
    } catch {
      return [];
    }
  }

  function focused() {
    let element = document.activeElement;
    while (element?.shadowRoot?.activeElement) element = element.shadowRoot.activeElement;
    return element === document.body || element === document.documentElement ? null : element;
  }

  function shown(element) {
    if (!element?.getBoundingClientRect) return false;
    const { width, height } = element.getBoundingClientRect();
    return width > 0 && height > 0 && getComputedStyle(element).visibility !== "hidden";
  }

  const inside = ({ left, top, right, bottom }) => top >= 0 && left >= 0 && bottom <= room().height && right <= room().width;

  // `still`: the page stays as the person has it.
  function aim(element, how, still) {
    const { width, height } = room();
    let box = element.getBoundingClientRect();
    const writing = how === "write";
    // The person will write here: with the field low in the window the name would hang over what they write.
    const cramped = writing && state === "waiting" && box.height < 64 && height - box.bottom < UNDER;
    // As the click will do it, and at once: the pointer must not chase a page that glides.
    if (!writing && typeof bringIntoReach === "function") box = bringIntoReach(element);
    else if (!still && (cramped || !inside(box))) {
      element.scrollIntoView({ block: "center", inline: "center", behavior: "instant" });
      box = element.getBoundingClientRect();
    }
    let x = box.left + box.width / 2;
    let y = box.top + box.height / 2;
    if (writing) {
      // Held like a pen at the lower edge: what is being written stays readable above it.
      const low = box.height < 64;
      const inset = low ? Math.min(box.width / 2, 130) : 34;
      const fromStart = low === (getComputedStyle(element).direction !== "rtl");
      x = fromStart ? box.left + inset : box.right - inset;
      y = low ? box.bottom - Math.min(7, box.height / 5) : box.top + Math.min(box.height / 2, 60);
    }
    return { x: clamp(x, 3, width - 6), y: clamp(y, 3, height - 6) };
  }

  // The name hangs on the side that has room for it.
  function hang({ x, y }) {
    const { width, height } = room();
    const { offsetWidth: w, offsetHeight: h } = ui.tag;
    const left = x + 19 + w > width - 8 && x > w + 8;
    const up = y + 30 + h > height - 8 && y > h + 8;
    ui.tag.classList.toggle("left", left);
    ui.tag.classList.toggle("up", up);
    ui.boxes.me = {
      left: x - (left ? w + 12 : 8), right: x + (left ? 34 : w + 27), top: y - (up ? h + 14 : 8), bottom: y + (up ? 44 : h + 38),
    };
  }

  function put(to) {
    const moved = !at || Math.hypot(to.x - at.x, to.y - at.y) > 2;
    ui.x.style.transform = `translateX(${to.x}px)`;
    ui.y.style.transform = `translateY(${to.y}px)`;
    at = to;
    hang(to);
    if (moved) dim();
  }

  // ---------- movement: always the answer to something the agent does, never by itself ----------

  async function travel(to, from) {
    const fresh = !at;
    let start = from || at || before || { x: to.x + 90, y: to.y + 70 };
    if (!fresh && ui.x.getAnimations().length) {
      // It is still on its way somewhere: turn from where it is now.
      const now = ui.me.getBoundingClientRect();
      start = { x: now.left, y: now.top };
    }
    const distance = Math.hypot(to.x - start.x, to.y - start.y);
    put(to); // the resting place, so nothing jumps when the movement ends or is cut short
    for (const running of [...ui.x.getAnimations(), ...ui.y.getAnimations()]) running.cancel();
    if (fresh) ui.me.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 160, easing: "ease-out" });
    if (distance < 3 || calm()) return;
    const duration = Math.min(420, 160 + distance * 0.42);
    // Two curves that differ a little bend the path, the way a hand moves.
    ui.x.animate([{ transform: `translateX(${start.x}px)` }, { transform: `translateX(${to.x}px)` }],
      { duration, easing: "cubic-bezier(.3,.05,.15,1)" });
    const last = ui.y.animate([{ transform: `translateY(${start.y}px)` }, { transform: `translateY(${to.y}px)` }],
      { duration, easing: "cubic-bezier(.48,0,.12,1)" });
    await Promise.race([last.finished, pause(duration + 100)]).catch(() => {});
  }

  function press(times) {
    const still = calm();
    if (!still) {
      ui.arrow.animate([{ transform: "scale(1)" }, { transform: "scale(.8)", offset: 0.38 }, { transform: "scale(1)" }],
        { duration: times > 1 ? 170 : 280, iterations: times, easing: "ease-in-out" });
    }
    ui.wave.animate([{ transform: `scale(${still ? 0.7 : 0.2})`, opacity: 0.95 }, { transform: `scale(${still ? 0.7 : 1})`, opacity: 0 }],
      { duration: 480, easing: "cubic-bezier(.15,.7,.3,1)" });
  }

  function outline(elements) {
    ui.rings.replaceChildren();
    const { height } = room();
    for (const element of elements.slice(0, 12)) {
      const box = element.getBoundingClientRect();
      if (box.bottom < 0 || box.top > height) continue;
      const ring = make("i", "ring", ui.rings);
      Object.assign(ring.style, {
        left: `${box.left - 2}px`, top: `${box.top - 2}px`, width: `${box.width + 4}px`, height: `${box.height + 4}px`,
        borderRadius: `${(parseFloat(getComputedStyle(element).borderTopLeftRadius) || 0) + 3}px`,
      });
      ring.animate([{ opacity: 0 }, { opacity: 1, offset: 0.1 }, { opacity: 1, offset: 0.75 }, { opacity: 0 }], { duration: 1300 })
        .finished.then(() => ring.remove(), () => {});
    }
    // They lie over the window, not in the page.
    addEventListener("scroll", () => ui?.rings.replaceChildren(), { capture: true, passive: true, once: true });
  }

  const dim = () => ui.me.classList.toggle("faint", Boolean(mouse) && within(ui.boxes.me, mouse.x, mouse.y));

  // The word is an answer to the agent and no click on the page. A page with a window of its own closes it at a click beside
  // it, or swallows every such click, so the press is taken here, before the page hears of it.
  function touched(event) {
    if (!ui || !event.composedPath().includes(ui.host)) return;
    event.stopImmediatePropagation();
    if (event.type === "click" && event.isTrusted) ui.go?.();
  }

  // Return and the space bar press the word too, and a page may have a use of its own for them. By the time the key comes
  // up the word can be gone, so that is known by the key that went down on it.
  let held = null; // and not "": a script that wakes a search field with a key names none, and that is the page's own
  function keyed(event) {
    const up = event.type === "keyup";
    const ours = up ? event.key === held : ["Enter", " "].includes(event.key) && event.composedPath().includes(ui?.host);
    held = ours && !up ? event.key : null;
    if (ours) event.stopImmediatePropagation();
  }

  // The pointer and the sentence never hide what the person's own mouse goes to. Events an agent makes are not trusted ones.
  function stepAside(event) {
    if (!event.isTrusted || !ui) return;
    const { clientX: x, clientY: y } = event;
    mouse = { x, y };
    dim();
    ui.line.classList.toggle("faint", within(ui.boxes.line, x, y) && !within(ui.boxes.word, x, y));
  }

  // The Mac hides its own pointer while a person types. This one hides too when it lies on the field they type in.
  function stepAsideForWords(event) {
    if (!event.isTrusted || !ui || state !== "waiting") return;
    const field = focused();
    if (field && over(ui.boxes.me, field.getBoundingClientRect())) ui.me.classList.add("faint");
  }

  function settle() {
    if (!ui || !at) return;
    unzoom();
    const { width, height } = room();
    put({ x: clamp(at.x, 3, width - 6), y: clamp(at.y, 3, height - 6) });
    measure();
  }

  // ---------- the sentence ----------

  const around = (element, gap) => {
    const { left, right, top, bottom } = element.getBoundingClientRect();
    return { left: left - gap, right: right + gap, top: top - gap, bottom: bottom + gap };
  };
  // As wide as its longest line, so a sentence of two short lines does not leave half of the box empty.
  function hug() {
    const { line } = ui;
    line.style.width = "";
    const words = document.createRange();
    words.selectNodeContents(line);
    const spare = line.getBoundingClientRect().width - 40 - (words.getBoundingClientRect?.().width || Infinity);
    if (spare > 1) line.style.width = `${Math.ceil(line.getBoundingClientRect().width - spare) + 1}px`;
  }
  function measure() {
    if (!ui.line.hidden) hug();
    const word = ui.line.querySelector("button");
    ui.boxes.line = ui.line.hidden ? null : around(ui.line, 0);
    ui.boxes.word = word && !ui.line.hidden ? around(word, 14) : null;
  }

  function sentence(text) {
    const strong = document.createElement("strong");
    const [before, name, after] = String(text).split(NAME);
    strong.append(before);
    if (name !== undefined) {
      const chip = make("span", "name", strong);
      arrow(chip);
      chip.append(name);
      strong.append(after);
    }
    return strong;
  }

  // says: { lang, dir, needs, what, when, go, going, failed, ask }
  function say(says) {
    const { line } = ui;
    // An agent that waits asks again about once a minute. Written again, the same words would be read out again, and the
    // word to press would be another one under the person's hand.
    const words = JSON.stringify(says);
    if (!line.hidden && ui.said === words) return measure();
    ui.said = words;
    line.lang = says.lang || "";
    line.dir = says.dir || "auto";
    const parts = [sentence(says.needs)];
    if (says.what) {
      const what = document.createElement("bdi"); // the agent's words may be in another language
      what.textContent = /[\p{L}\p{N}]$/u.test(says.what) ? `${says.what}.` : says.what;
      parts.push(" ", what);
    }
    if (says.ask) {
      const word = document.createElement("button");
      word.type = "button";
      word.textContent = says.go;
      // A click that was meant for the page, or for the question before this one, is no answer.
      const since = Date.now();
      ui.go = () => { if (!word.disabled && Date.now() - since >= STEADY_MS) void goOn(says, word); };
      const then = make("span", "then"); // kept together at the end of a line
      then.append(`${says.when} `, word);
      parts.push(" ", then);
    }
    const arriving = line.hidden;
    line.replaceChildren(...parts);
    line.hidden = false;
    place();
    watch.observe(document, DIALOGS);
    measure();
    if (arriving && !calm()) {
      line.animate([{ opacity: 0, transform: "translateY(-10px)" }, { opacity: 1, transform: "none" }],
        { duration: 220, easing: "cubic-bezier(.2,.8,.3,1)" });
    }
  }

  async function goOn(says, word) {
    word.disabled = true;
    const sent = await Promise.resolve()
      .then(() => browser.runtime.sendMessage({ action: "mcpAskDoneV1", ask: says.ask }))
      .catch(() => null);
    if (!ui) return;
    if (sent?.over) { // answered elsewhere, or the agent has given up
      state = "working";
      hush();
      return stay();
    }
    if (!sent?.ok) {
      word.disabled = false;
      if (!word.sorry) ui.line.append(make("br"), word.sorry = sentence(says.failed)); // the words and what to press stay one sentence
      return measure();
    }
    ui.line.replaceChildren(sentence(says.going));
    ui.said = "";
    ui.go = null;
    measure();
    state = "working";
    dim();
    stay();
    await pause(1500);
    if (ui && state === "working") hush();
  }

  function hush() {
    ui.line.hidden = true;
    ui.line.classList.remove("faint");
    ui.go = null;
    watch.disconnect();
    place();
    measure();
  }

  // ---------- orders ----------

  function stay() {
    clearTimeout(timer);
    ui.me.classList.toggle("hollow", state === "stopped");
    if (state === "waiting") {
      timer = setTimeout(() => { state = "working"; void leave(); }, ASKED_MS);
      return;
    }
    timer = setTimeout(() => {
      if (state === "stopped") return void leave();
      ui.me.classList.add("hollow");
      timer = setTimeout(leave, LEAVE_MS - REST_MS);
    }, state === "stopped" ? STOPPED_MS : REST_MS);
  }

  function restingPlace(from) {
    const { width, height } = room();
    if (from) return { x: clamp(from.x, 3, width - 6), y: clamp(from.y, 3, height - 6) };
    const side = getComputedStyle(document.documentElement).direction === "rtl" ? 0.12 : 0.86;
    return { x: width * side, y: height * 0.78 };
  }

  async function show(order, arriving) {
    draw();
    for (const fading of ui.all.getAnimations()) fading.cancel();
    if (ui.tag.textContent !== order.name) ui.tag.textContent = order.name || "";
    if (order.state) state = order.state;
    if (order.state && state !== "waiting") dim();
    stay();
    // An agent that waits asks again about once a minute, perhaps in better words. The person may have scrolled on to read
    // by then, so the page stays where it is.
    let again = false;
    if (order.says && state === "waiting") {
      const about = JSON.stringify([order.says.ask || order.says, order.target]);
      again = !ui.line.hidden && ui.about === about;
      ui.about = about;
      say(order.says);
    } else if (order.state && !ui.line.hidden) hush();

    const things = order.do === "point" || arriving ? find(order.target) : [];
    if (!things.length || (again && !inside(things[0].getBoundingClientRect()))) {
      if (at) hang(at); // the name may be another one now
      else {
        put(restingPlace(order.from || before));
        ui.me.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 200, easing: "ease-out" });
      }
      return answer();
    }
    if (arriving && !again) at = before = null; // it was here all along, and comes in beside the thing it works on
    await travel(aim(things[0], order.how, again), at || arriving ? null : order.from);
    if (!ui) return { drawn: false, seen: false };
    if (arriving || again) return answer();
    if (order.how === "write") outline(things);
    if (order.how === "press" || order.how === "twice") {
      press(order.how === "twice" ? 2 : 1);
      await pause(90); // the page answers while the pointer is down
    }
    return ui ? answer() : { drawn: false, seen: false };
  }

  function whenLookedAt() {
    if (document.visibilityState !== "visible" || away || !kept) return;
    document.removeEventListener("visibilitychange", whenLookedAt);
    const { order, since } = kept;
    kept = null;
    if (order.state !== "waiting" && state !== "waiting" && Date.now() - since > LEAVE_MS) return remove();
    void show(order, true).catch(() => {});
  }

  // A picture for the agent is taken without the pointer: it may lie on the very word the agent wants to read. It is only
  // made transparent, because a sentence that is taken away and put back is read out again. A page that comes into view for
  // the picture does not draw it either.
  async function stepOut() {
    clearTimeout(away);
    away = setTimeout(stepBack, AWAY_MS);
    if (!ui) return;
    ui.all.classList.add("away");
    if (document.visibilityState !== "visible") return;
    await Promise.race([new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))), pause(80)]);
  }
  function stepBack() {
    clearTimeout(away);
    away = 0;
    ui?.all.classList.remove("away");
    whenLookedAt();
  }
  // A picture of the window is macOS's own and does not go through the background. The server's script in the page has no
  // other way into this world, and learns from the event whether there is anything to wait for.
  document.addEventListener("safari-mcp-pointer-away", (event) => {
    if (ui) event.preventDefault();
    void stepOut();
  });
  document.addEventListener("safari-mcp-pointer-back", stepBack);

  /**
   * One order from the background. Resolves when the agent may act.
   * @param {{do: "point"|"here"|"away"|"back"|"gone", how?: "press"|"twice"|"over"|"write", name?: string,
   *   target?: object, from?: {x: number, y: number}, state?: string, says?: object}} order
   * @returns {Promise<{drawn: boolean, seen: boolean, x?: number, y?: number}>}
   *   seen: the page is in front of the person, who is using this window
   */
  globalThis.__mcpPresence = async (order) => {
    const nothing = { drawn: false, seen: false };
    if (order.do === "gone") {
      kept = null;
      state = "working";
      await leave();
      return nothing;
    }
    if (order.do === "away" || order.do === "back") {
      await (order.do === "away" ? stepOut() : stepBack());
      return nothing;
    }
    if (!(document.documentElement instanceof HTMLElement)) return nothing; // an SVG or XML file
    if (document.visibilityState !== "visible" || away) {
      if (!kept) document.addEventListener("visibilitychange", whenLookedAt);
      // A question stays open, and at its place, while the agent looks at the page again and again.
      kept = { order: kept?.order.state === "waiting" && !order.state ? kept.order : order, since: Date.now() };
      if (ui) ui.all.hidden = true;
      return nothing;
    }
    return show(order, false);
  };
})();
