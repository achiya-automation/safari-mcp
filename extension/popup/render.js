// Turns a view (state.js) into elements. This file and popup.css are the whole look: another look means another pair of
// these two, and nothing else changes.
//
// It is one paragraph that a person reads, with the words they can press inside it. The elements are made once and then
// only filled in, so the keyboard focus stays where it is when the words change and VoiceOver hears the new sentence
// instead of a new page.
//
// A plain script that leaves one name behind (see state.js for why). Only ASCII outside comments.
(function (root) {
  "use strict";

  const faces = new WeakMap(); // container -> its elements
  const filled = new WeakMap(); // element -> the text it shows

  function make(tag, className, attributes = {}) {
    const element = root.document.createElement(tag);
    if (className) element.className = className;
    for (const [name, value] of Object.entries(attributes)) element.setAttribute(name, value);
    return element;
  }

  // A name from outside: a site, a task, an agent. It gets an element of its own, so that it keeps its own reading
  // direction. A site's name stays in one piece where a line can hold it, and otherwise breaks after a dot.
  function foreign(text) {
    const name = make("bdi", !/\s/.test(text) && text.length <= 22 ? "whole" : "");
    if (name.className || /\s/.test(text)) name.textContent = text;
    else text.split(".").forEach((part, index) => name.append(...(index ? [".", make("wbr")] : []), part));
    return name;
  }

  // state.js marks the two kinds of names: U+2068 ... U+2069 around any of them, and U+E000 ... U+E001 around the
  // agent's own where it is drawn as the tag the agent carries on the page.
  function fill(element, text) {
    if (filled.get(element) === text) return;
    filled.set(element, text);
    element.replaceChildren(...String(text).split(/(\uE000[^\uE001]*\uE001|\u2068[^\u2069]*\u2069)/).filter(Boolean).map((part) => {
      if (part.startsWith("\u2068")) return foreign(part.slice(1, -1));
      if (!part.startsWith("\uE000")) return root.document.createTextNode(part);
      const tag = make("span", "agent");
      const name = make("bdi");
      name.textContent = part.replace(/[\uE000\uE001\u2068\u2069]/g, "");
      tag.append(name);
      return tag;
    }));
    element.hidden = !text;
  }

  // Words with a space between them, as in any sentence.
  const spaced = (element, ...parts) => {
    element.append(...parts.flatMap((part, index) => (index ? [" ", part] : [part])));
    return element;
  };
  const word = (type = "button") => make("button", "word", { type });

  function build(container, act) {
    const at = {};
    at.face = make("div", "face");

    // Read aloud as one piece when it changes, and only then. The words to press come after it, not in it.
    const news = make("span", "", { role: "status", "aria-live": "polite", "aria-atomic": "true" });
    spaced(news, at.sentence = make("span", "sentence"), at.detail = make("span", "detail"));
    // A few words and the button they lead to stay together at the end of a line.
    at.first = spaced(make("span", "then"), at.lead = make("span"), at.primary = word());
    at.second = spaced(make("span", "then"), at.or = make("span"), at.secondary = word());
    at.say = spaced(make("p", "say"), news, at.first, at.second);

    at.failed = make("p", "failed", { role: "status", "aria-live": "polite" });

    at.code = make("form", "code", { novalidate: "" });
    at.label = make("label", "", { for: "code" });
    at.field = make("input", "", {
      id: "code", type: "text", dir: "ltr", inputmode: "numeric", autocomplete: "off", autocapitalize: "characters",
      spellcheck: "false", maxlength: "9", "aria-describedby": "code-answer",
    });
    at.submit = word("submit");
    at.submit.classList.add("main");
    at.answer = make("p", "answer", { id: "code-answer", role: "status", "aria-live": "polite" });
    const row = make("div", "row");
    row.append(at.field, at.submit);
    at.code.append(at.label, row, at.answer);
    at.code.hidden = true;

    at.jobs = make("ul", "jobs", { role: "list" });
    at.more = make("p", "more");
    at.here = make("p", "here");
    at.left = spaced(make("p", "left"), at.leftText = make("span"),
      spaced(make("span", "then"), at.leftLead = make("span"), at.leftButton = word()));
    at.note = make("p", "note");

    at.face.append(at.say, at.failed, at.code, at.jobs, at.more, at.here, at.left, at.note);
    container.replaceChildren(at.face);

    at.press = (button) => () => {
      if (button.view?.act === "type") typing(at, at.code.hidden);
      else if (button.view) act(button.view);
    };
    for (const button of [at.primary, at.secondary, at.leftButton]) button.addEventListener("click", at.press(button));
    at.code.addEventListener("submit", (event) => {
      event.preventDefault();
      act({ act: "code", code: at.field.value, say: (text) => fill(at.answer, text) });
    });
    return at;
  }

  // The field for the code opens below the word that asks for it, and that word says whether it is open.
  function tellOpen(at) {
    let opener = null;
    for (const button of [at.primary, at.secondary]) {
      if (button.view?.act !== "type") button.removeAttribute("aria-expanded");
      else (opener = button).setAttribute("aria-expanded", String(!at.code.hidden));
    }
    return opener;
  }

  function typing(at, open) {
    const leaves = !open && at.code.contains(root.document.activeElement);
    at.code.hidden = !open;
    const opener = tellOpen(at);
    if (open) return at.field.focus();
    fill(at.answer, "");
    if (leaves) opener?.focus();
  }

  function dress(element, button) {
    element.view = button;
    element.hidden = !button;
    if (!button) return;
    fill(element, button.label);
    element.classList.toggle("main", button.main);
    element.classList.toggle("stop", button.act === "pause");
  }

  /**
   * Shows a view inside a container, for as long as the container lives.
   * @param {object} view  from FaceState.describe()
   * @param {Element} container
   * @param {(button: {act: string, id?: string}) => void} act  what to do when something is pressed
   */
  function render(view, container, act = () => {}) {
    let at = faces.get(container);
    if (!at) faces.set(container, at = build(container, act));

    // The style sheet answers a change once. The first drawing is not a change.
    if (at.face.dataset.kind && at.face.dataset.kind !== view.kind) at.face.dataset.turn = at.face.dataset.turn === "a" ? "b" : "a";
    at.face.dataset.kind = view.kind;
    at.face.toggleAttribute("data-long", view.long);
    at.face.lang = view.lang;
    at.face.dir = view.dir;

    for (const slot of ["sentence", "detail", "lead", "or", "failed", "more", "here", "note"]) fill(at[slot], view[slot]);
    dress(at.primary, view.primary);
    dress(at.secondary, view.secondary);
    at.first.hidden = !view.primary;
    at.second.hidden = !view.secondary;

    while (at.jobs.children.length > view.jobs.length) at.jobs.lastElementChild.remove();
    view.jobs.forEach((job, index) => {
      let button = at.jobs.children[index]?.firstElementChild;
      if (!button) {
        const row = make("li");
        row.append(button = make("button", "", { type: "button" }));
        button.append(make("span", "task"), make("span", "place"));
        button.addEventListener("click", at.press(button));
        at.jobs.append(row);
      }
      button.view = job;
      button.title = job.hint;
      fill(button.firstElementChild, job.text);
      fill(button.lastElementChild, job.place);
    });
    at.jobs.hidden = view.jobs.length === 0;

    at.left.hidden = !view.left;
    fill(at.leftText, view.left?.text || "");
    fill(at.leftLead, view.left?.lead || "");
    dress(at.leftButton, view.left);

    if (view.code) {
      fill(at.label, view.code.label);
      fill(at.submit, view.code.submit);
    } else if (!at.code.hidden) {
      typing(at, false);
    }
    tellOpen(at);
    return at;
  }

  root.FaceRender = { render, typing };
})(globalThis);
