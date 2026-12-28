// How the server's page scripts find an element, see whether it is on show, and name it so that the next call finds the same
// one. The form tools share them: what one of them names, the others and safari_fill have to find.
//
// They run in the page, as one line, so they have no comment that ends with its line.
/* global window, document -- the page's own. */

/** The document, then its web components and frames, each a place to search in. With `from`, that element and those in it. */
export function placesIn(from = document) {
  const shadowOf = window.__mcpGetShadowRoot || ((el) => el.shadowRoot);
  const places = [];
  const enter = (place) => {
    places.push(place);
    for (const el of [place, ...place.querySelectorAll("*")]) {
      let part = shadowOf(el);
      if (!part && /^I?FRAME$/.test(el.tagName)) { try { part = el.contentDocument; } catch { part = null; } }
      if (part) enter(part);
    }
  };
  enter(from);
  return places;
}

/**
 * Every element that a selector means: in the document or, when it has none, in the web components and frames of the page.
 * With `from`, in that element only. Whoever asks often passes the `places` along.
 */
export function everyMatch(selector, from = document, places = null) {
  const found = Array.from(from.querySelectorAll(selector));
  return found.length ? found : (places || placesIn(from)).flatMap((place) => Array.from(place.querySelectorAll(selector)));
}

/** The element around this one, out of a web component too. */
export function outOf(el) {
  return el.parentElement || el.getRootNode().host || null;
}

/** What a stylesheet makes of an element, asked where the element is: a frame has a window of its own. */
export function styleOf(el) {
  return (el.ownerDocument.defaultView || window).getComputedStyle(el);
}

/** Whether a person who scrolls to it sees it. */
export function isShown(el) {
  for (let at = el; at; at = outOf(at)) if (styleOf(at).display === "none") return false;
  return styleOf(el).visibility !== "hidden";
}

/**
 * The one that is meant when a selector has several. A page often keeps a second copy, for a phone, that nobody sees, and a
 * hidden field in front of a check box, so that "off" is sent as well: those are not it.
 */
export function bestOf(all) {
  return all.find(isShown) || all.find((el) => el.type !== "hidden") || all[0] || null;
}

/** The one element that a selector means. */
export function oneMatch(selector) {
  return bestOf(everyMatch(selector));
}

/** The form that sends an element, also from inside a web component: its fields are sent by the form around it. */
export function formOf(el) {
  for (let at = el; at; at = outOf(at)) {
    if (at.tagName === "FORM") return at;
    if (at.form && at.form.tagName === "FORM") return at.form;
  }
  return null;
}

/** Whether it is a button that sends a form. */
export function isSubmit(el) {
  return /^(BUTTON|INPUT)$/.test(el.tagName) ? /^(submit|image)$/.test(el.type) : el.getAttribute("type") === "submit";
}

/** The words of a button. */
export function buttonWords(el) {
  return String(el.ariaLabel || (el.tagName === "INPUT" ? el.value || el.alt : el.textContent) || el.title || "").replace(/\s+/g, " ").trim().slice(0, 50);
}

/**
 * A selector that leads to this element and to no other, or null: two web components of one kind hold the same markup, and
 * no selector reaches into one of them alone. An attribute is quoted, which takes any text: "#:r1:" is no selector. It
 * never quotes what a field holds or where a link goes, since either may be a secret.
 */
export function selectorOf(el, places = el.getRootNode() === document ? null : placesIn()) {
  const quoted = (value) => `"${value.replace(/["\\]/g, "\\$&").replace(/\n/g, "\\a ")}"`;
  const only = (selector) => { const all = everyMatch(selector, document, places); return all.length === 1 && all[0] === el; };
  const plain = (id) => /^[A-Za-z_][\w-]*$/.test(id || "");
  /* Asked as attributes: in a form with a field called "id", form.id is that field. */
  const by = (name) => { const value = el.getAttribute(name); return value ? `[${name}=${quoted(value)}]` : ""; };
  const tag = /^[a-z][\w-]*$/.test(el.localName) ? el.localName : "*";
  /* With its tag as well: a web component often has the name of the field inside it. */
  const names = [
    plain(el.getAttribute("id")) && `#${el.getAttribute("id")}`, by("name"), by("name") && tag + by("name"),
    /^(radio|checkbox|submit|button)$/i.test(el.getAttribute("type")) && by("name") && by("value") && tag + by("name") + by("value"),
    by("id"), ...["id", "data-testid", "aria-label", "placeholder", "title"].map((name) => by(name) && tag + by(name)),
    el.getAttribute("type") && tag + by("type"),
  ].filter((name) => name && name.length < 200);
  for (const name of names) if (only(name)) return name;
  /* The same name in two forms: the form tells them apart. Then the way down from the nearest element that has a name. */
  const steps = [];
  for (let at = el; at; at = at.parentElement) {
    const id = at.getAttribute("id");
    if (at !== el && plain(id)) {
      for (const way of [...names.map((name) => `#${id} ${name}`), `#${id} > ${steps.join(" > ")}`]) if (only(way)) return way;
    }
    /* Not its children: a form with a field called "children" answers with that field. */
    const kin = Array.from(at.parentNode ? at.parentNode.childNodes : []).filter((other) => other.localName === at.localName);
    const kind = /^[a-z][\w-]*$/.test(at.localName) ? at.localName : "*";
    steps.unshift(kin.length > 1 && kind !== "*" ? `${kind}:nth-of-type(${kin.indexOf(at) + 1})` : kind);
    if (only(steps.join(" > "))) return steps.join(" > ");
  }
  return null;
}

/** Functions as the text of a page script, each under its own name. */
export const forPage = (...parts) => `${parts.join("\n").replace(/\n\s+/g, "\n")}\n`;

export const PAGE_FIND_JS = forPage(placesIn, everyMatch, outOf, styleOf, isShown, bestOf, oneMatch, formOf, isSubmit, buttonWords, selectorOf);
