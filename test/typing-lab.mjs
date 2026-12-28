/**
 * What jsdom lacks of a page that is typed into, done as WebKit does it on a Mac. For the pages of hand-lab.mjs, not a
 * test file itself. All of it was measured in the real engine, in a tab that stands behind another one:
 *
 * execCommand puts a text where the caret is, tells the page of it (beforeinput, input) and keeps to maxlength. Where the
 * spelling is checked, macOS makes curly quotes and long dashes out of it. focus() marks the whole text of a field that
 * nobody has been in yet, and puts the caret before the text of a textarea and of an editor.
 *
 * `anotherSite`: the page stands in a frame of another site. There Safari gives no script the focus, whatever it asks, and
 * execCommand still writes into the editor in which a script has marked a place.
 */
export function likeAMac(view, { anotherSite = false } = {}) {
  const { document, HTMLElement, HTMLInputElement, HTMLTextAreaElement, InputEvent, Selection } = view;
  const carets = new WeakMap(); // of the fields that do not tell theirs: email, number
  const places = new WeakMap(); // of the editors in a shadow root, where getSelection() sees nothing
  const shadowOf = (el) => view.__mcpGetShadowRoot?.(el) || view.top.__mcpGetShadowRoot?.(el) || el.shadowRoot;
  const isField = (el) => (el instanceof HTMLInputElement && /^(?:text|search|url|tel|password|email|number)$/.test(el.type)) || el instanceof HTMLTextAreaElement;
  const held = () => {
    let it = document.activeElement;
    for (let within; (within = shadowOf(it)?.activeElement);) it = within;
    return it;
  };
  const isChecked = (el) => {
    for (let at = el; at; at = at.parentElement || at.getRootNode().host) {
      const said = at.getAttribute("spellcheck");
      if (said !== null) return said !== "false";
    }
    return true;
  };
  const curly = (text) => text.replace(/"/g, "\u201d").replace(/--/g, "\u2014");
  const caretOf = (el) => (el.selectionStart === null ? carets.get(el) : [el.selectionStart, el.selectionEnd]) || [0, 0];
  const setCaret = (el, from, to = from) => (el.selectionStart === null ? carets.set(el, [from, to]) : el.setSelectionRange(from, to));

  const rangeIn = (el) => {
    const selection = view.getSelection();
    if (el.getRootNode() === document) return selection.rangeCount && el.contains(selection.focusNode) ? selection.getRangeAt(0) : null;
    if (!places.has(el)) places.set(el, document.createRange()), places.get(el).setStart(el, 0);
    return places.get(el);
  };

  Object.defineProperty(HTMLElement.prototype, "isContentEditable", {
    configurable: true, get() { return !!this.closest('[contenteditable]:not([contenteditable="false"])'); },
  });
  const focus = HTMLElement.prototype.focus;
  HTMLElement.prototype.focus = function (how) {
    if (anotherSite || (held() === this && this !== document.body)) return; // activeElement is the body as well when nothing has the focus
    const { focusNode, focusOffset } = view.getSelection();
    focus.call(this, how); // jsdom puts the caret at the start each time
    if (held() !== this) return;
    if (isField(this)) {
      if (!caretOf(this)[1]) setCaret(this, 0, this.localName === "textarea" ? 0 : this.value.length);
    } else if (this.isContentEditable && this.contains(focusNode)) view.getSelection().setPosition(focusNode, focusOffset);
  };
  Selection.prototype.modify = function (alter, direction, unit) {
    const el = held(), back = /^(?:left|backward)$/.test(direction);
    if (!isField(el)) {
      if (!rangeIn(el)) return;
      rangeIn(el).selectNodeContents(el);
      return rangeIn(el).collapse(back);
    }
    const [from, to] = caretOf(el), one = from !== to && alter === "move" ? 0 : back ? -1 : 1;
    const next = unit !== "character" ? (back ? 0 : el.value.length) : Math.min(el.value.length, Math.max(0, (back ? from : to) + one));
    if (alter === "move") setCaret(el, next); else setCaret(el, Math.min(next, from), Math.max(next, to));
  };

  /** Every command that the page was given, and what macOS made of it. */
  view.commands = [];
  document.execCommand = (command, _ui, words) => {
    const marked = anotherSite && view.getSelection().focusNode;
    const el = (marked && (marked.nodeType === 1 ? marked : marked.parentElement).closest("[contenteditable]")) || held();
    view.commands.push([command, words]);
    const range = el.isContentEditable ? rangeIn(el) : null;
    if (!(isField(el) && !el.readOnly && !el.matches(":disabled")) && !range) return false;
    const inputType = { insertText: "insertText", delete: "deleteContentBackward", forwardDelete: "deleteContentForward", insertParagraph: "insertParagraph" }[command];
    const about = { bubbles: true, composed: true, inputType, data: command === "insertText" ? words : null };
    if (!el.dispatchEvent(new InputEvent("beforeinput", { ...about, cancelable: true }))) return true;
    if (range) {
      range.deleteContents();
      if (words) range.insertNode(document.createTextNode(words));
      range.collapse(false);
      if (isChecked(range.startContainer.nodeType === 1 ? range.startContainer : range.startContainer.parentElement)) {
        for (const node of range.startContainer.childNodes) if (node.nodeType === 3) node.data = curly(node.data);
      }
    } else {
      let [from, to] = caretOf(el);
      if (from === to && command === "delete") from = Math.max(0, from - 1);
      if (from === to && command === "forwardDelete") to++;
      const room = el.maxLength >= 0 ? Math.max(0, el.maxLength - (el.value.length - (to - from))) : Infinity;
      const more = command === "insertText" ? words.slice(0, room) : command === "insertParagraph" ? "\n" : "";
      if (from === to && !more) return false;
      const next = el.value.slice(0, from) + more + el.value.slice(to);
      Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), "value").set.call(el, isChecked(el) ? curly(next) : next);
      setCaret(el, from + more.length);
    }
    el.dispatchEvent(new InputEvent("input", about));
    return true;
  };
}
