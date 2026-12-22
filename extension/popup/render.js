// Turns a view (state.js) into elements. This file and popup.css are the whole look: another look means another pair of
// these two, and nothing else changes.
//
// The elements are made once and then only filled in, so the keyboard focus stays where it is when the words change
// and VoiceOver hears the new sentence instead of a new page.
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

  // A part between U+2068 and U+2069 is a name from outside: a site, a task, an agent. It gets an element of its own,
  // so that it keeps its own reading direction, and is not cut in two at the end of a line where a whole line can hold it.
  function fill(element, text) {
    if (filled.get(element) === text) return;
    filled.set(element, text);
    element.replaceChildren(...String(text).split(/(\u2068[^\u2069]*\u2069)/).filter(Boolean).map((part) => {
      if (!part.startsWith("\u2068")) return root.document.createTextNode(part);
      const name = make("bdi", /\s/.test(part) ? "" : part.length <= 28 ? "whole" : "long");
      name.textContent = part.slice(1, -1);
      return name;
    }));
    element.hidden = !text;
  }

  function build(container, act) {
    const at = {};
    at.face = make("div", "face");

    const top = make("div", "top");
    const words = make("div", "words");
    // Read aloud as one piece when it changes, and only then.
    const live = make("div", "", { role: "status", "aria-live": "polite", "aria-atomic": "true" });
    live.append(at.sentence = make("p", "sentence"), at.detail = make("p", "detail"));
    words.append(live, at.place = make("p", "place"), at.here = make("p", "here"));
    top.append(make("i", "mark", { "aria-hidden": "true" }), words);

    // A real form: its submit button is the one Safari paints as the default button.
    at.actions = make("form", "actions");
    at.actions.append(at.secondary = make("button", "", { type: "button" }), at.primary = make("button", "", { type: "button" }));
    at.failed = make("p", "failed", { role: "status", "aria-live": "polite" });

    at.jobs = make("ul", "jobs", { role: "list" });
    at.more = make("p", "more");
    at.left = make("div", "left");
    at.left.append(at.leftText = make("p"), at.leftButton = make("button", "", { type: "button" }));
    at.last = make("p", "last");

    at.open = make("button", "link", { type: "button", "aria-expanded": "false" });
    at.code = make("form", "code", { novalidate: "" });
    at.label = make("label", "", { for: "code" });
    at.field = make("input", "", {
      id: "code", type: "text", dir: "ltr", inputmode: "numeric", autocomplete: "off", autocapitalize: "characters",
      spellcheck: "false", maxlength: "9", "aria-describedby": "code-answer",
    });
    at.submit = make("button", "", { type: "submit" });
    at.answer = make("p", "answer", { id: "code-answer", role: "status", "aria-live": "polite" });
    const row = make("div", "row");
    row.append(at.field, at.submit);
    at.code.append(at.label, row, at.answer);
    at.code.hidden = true;

    at.face.append(top, at.actions, at.failed, at.jobs, at.more, at.left, at.last, at.open, at.code);
    container.replaceChildren(at.face);

    const press = (button) => () => { if (button.view) act(button.view); };
    for (const button of [at.primary, at.secondary, at.leftButton]) button.addEventListener("click", press(button));
    at.actions.addEventListener("submit", (event) => event.preventDefault());
    at.open.addEventListener("click", () => typing(at, at.code.hidden));
    at.code.addEventListener("submit", (event) => {
      event.preventDefault();
      act({ act: "code", code: at.field.value, say: (text) => fill(at.answer, text) });
    });
    at.press = press;
    return at;
  }

  function typing(at, open) {
    at.code.hidden = !open;
    at.open.setAttribute("aria-expanded", String(open));
    if (open) at.field.focus();
    else fill(at.answer, "");
  }

  function dress(element, button) {
    element.view = button;
    element.hidden = !button;
    if (!button) return;
    fill(element, button.label);
    element.type = button.main ? "submit" : "button";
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

    // The style sheet fades the words in once when this changes. The first drawing is not a change.
    if (at.face.dataset.kind && at.face.dataset.kind !== view.kind) at.face.dataset.turn = at.face.dataset.turn === "a" ? "b" : "a";
    Object.assign(at.face.dataset, { kind: view.kind, icon: view.icon });
    at.face.lang = view.lang;
    at.face.dir = view.dir;

    for (const slot of ["sentence", "detail", "place", "here", "failed", "more", "last"]) fill(at[slot], view[slot]);
    dress(at.primary, view.primary);
    dress(at.secondary, view.secondary);
    at.actions.hidden = !view.primary && !view.secondary;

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
    dress(at.leftButton, view.left);

    at.open.hidden = !view.code;
    if (view.code) {
      fill(at.open, view.code.open);
      fill(at.label, view.code.label);
      fill(at.submit, view.code.submit);
    } else if (!at.code.hidden) {
      typing(at, false);
    }
    return at;
  }

  root.FaceRender = { render, typing };
})(globalThis);
