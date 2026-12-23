// Which button sends the fields that safari_fill_and_submit has filled, when the call does not name one.
//
// Only a button that surely sends them is pressed. A wrong one may log out, delete or pay, and the person bears that; a
// question costs one more call. So in doubt nothing is pressed, and the reply names what it could have been.
//
// The field that was filled last is asked, as a press of Enter in it asks: its form's submit button, or the form itself
// where it has one text field and no button. That is not enough where one form is wrapped around the whole page, as
// ASP.NET does it, with the search of its header first: a button in one box with other fields belongs to those, and one
// above the fields is the page's. Fields that no form holds are sent by the nearest button below them that says so, by its
// type or by its words (button-words.js).
//
// It runs in the page, as one line, so it has no comment that ends with its line. page-find.js and button-words.js go with it.
/* global Node -- the page's own. */
import { buttonWords, everyMatch, forPage, formOf, isShown, isSubmit, oneMatch, outOf, selectorOf, styleOf } from "./page-find.js";
import { PAGE_WORDS_JS, buttonMeans } from "./button-words.js";

/**
 * Presses the button that sends the fields of `selectors`, or the one that is `named`. The answer has `clicked`, what was
 * pressed, with `held` when the browser holds the form back; or `no`, why nothing was, with `off` when the button is disabled.
 */
export function submitFields(selectors, named) {
  const told = (el) => `${el.tagName} "${buttonWords(el)}"`;
  const no = (why) => JSON.stringify({ no: why });
  const isOff = (el) => el.matches(":disabled") || el.disabled === true || el.getAttribute("aria-disabled") === "true";
  const list = (group) => group.slice(0, 6).map((el) => {
    const more = [selectorOf(el), isOff(el) && "disabled"].filter(Boolean).join(", ");
    return told(el) + (more && ` (${more})`);
  }).join(", ") + (group.length > 6 ? ` and ${group.length - 6} more` : "");
  /* Why none of these buttons was pressed. When all are disabled, that is why. */
  const none = (why, group) => (group.every(isOff)
    ? JSON.stringify({ no: `${group.map(told).join(" and ")} ${group.length > 1 ? "are" : "is"} disabled`, off: true }) : no(`${why}: ${list(group)}`));
  /* A component around a button, such as <p-button>, is not what the page listens to: a click on it does not get to the
     button inside. */
  const inside = (el) => (/^(BUTTON|INPUT|A)$/.test(el.tagName) ? [] :
    everyMatch('button,input[type="submit"],input[type="image"],input[type="button"]', el).filter(isShown));
  const press = (given, form) => {
    const parts = given ? inside(given) : [];
    const el = parts.length === 1 ? parts[0] : given;
    const name = el && told(buttonWords(el) ? el : given);
    if (el && (isOff(el) || isOff(given))) return JSON.stringify({ no: `${name} is disabled`, off: true, turned: Boolean(el.disabled && window.__mcpOff && !window.__mcpOff.has(el)) });
    const clicked = el ? name : "no button: the form has none, so it was submitted as Enter would";
    /* The browser holds a form back while a field of it is not valid, and says so only to the eye. */
    let field = null;
    let went = false;
    const heard = (event) => { if (event.type === "submit") went = true; else field = field || event.target; };
    const root = form && form.getRootNode();
    for (const type of root ? ["invalid", "submit"] : []) root.addEventListener(type, heard, true);
    if (el) el.click(); else form.requestSubmit();
    for (const type of root ? ["invalid", "submit"] : []) root.removeEventListener(type, heard, true);
    return JSON.stringify({ clicked, ...(field && !went ? { held: `${field.name || field.id || field.type} (${field.validationMessage})` } : {}) });
  };

  const types = /^(text|search|tel|url|email|password|number|date|month|week|time|datetime-local)$/;
  const typed = (el) => el.tagName === "TEXTAREA" || el.isContentEditable || (el.tagName === "INPUT" && types.test(el.type));
  if (named) {
    let el;
    let group;
    try { group = everyMatch(named).filter(isShown); } catch { return no(`the submitSelector ${named} is no CSS selector`); }
    if (group.length > 1) {
      const field = selectors.map(oneMatch).filter(Boolean).pop();
      const mine = field ? group.filter((one) => formOf(one) && formOf(one) === formOf(field)) : [];
      if (mine.length !== 1) return no(`the submitSelector ${named} fits more than one: ${list(mine.length ? mine : group)}`);
      group = mine;
    }
    el = group[0] || oneMatch(named);
    if (!el) return no(`nothing on the page matches the submitSelector ${named}`);
    if (typed(el)) return no(`the submitSelector ${named} is a field and no button`);
    const parts = inside(el);
    if (parts.length > 1) return none(`the submitSelector ${named} is no button but a ${el.tagName} with more than one in it`, parts);
    /* A click on a form itself sends nothing. */
    if (el.tagName === "FORM" && !parts.length) return press(null, el);
    return press(el, isSubmit(parts[0] || el) ? formOf(el) : null);
  }
  const fields = selectors.map(oneMatch).filter(Boolean);
  const last = fields[fields.length - 1];
  if (!last) return no(selectors.length ? "the filled fields are in a frame of another site, or gone from the page" : "no field was given");

  /* The words that stand on it. A picture is none, drawn or as a letter of an icon font, nor is what only a screen reader
     gets. Of the fonts only the first counts: "Segoe UI Symbol" stands at the end of many lists. */
  const written = (node) => {
    if (node.nodeType === 3) return node.nodeValue;
    if (node.nodeType !== 1 || node.localName === "svg") return "";
    const { display, width, fontFamily } = styleOf(node);
    return display === "none" || width === "1px" || /icon|symbol/i.test(fontFamily.split(",")[0]) ? "" : Array.from(node.childNodes, written).join("");
  };
  const meant = new Map();
  const means = (el) => {
    if (!meant.has(el)) {
      const text = el.tagName === "INPUT" ? el.value : written(el);
      const all = (/\p{L}/u.test(text) ? [text] : [buttonWords(el), el.textContent]).map(buttonMeans);
      meant.set(el, ["leaves", "opens", "sends", "agrees"].find((one) => all.includes(one)) || "");
    }
    return meant.get(el);
  };
  const sends = (el) => means(el) === "sends";
  /* A button in a wrapper that calls itself one is one button. */
  const inmost = (group) => group.filter((el) => !group.some((other) => other !== el && el.contains(other)));
  /* The box around a node. The root of a web component is one too: a field and its button may stand in it side by side. */
  const up = (node) => { const box = node.parentNode || node.host; return box && box.nodeType !== Node.DOCUMENT_NODE ? box : null; };
  /* Every box with a filled field in it. */
  const around = new Set();
  for (const field of fields) for (let at = field; at; at = up(at)) around.add(at);
  /* The search box of the header, the newsletter in the footer, another row of a table: such a button is in one box with a
     field that was not filled, and with none that was. */
  const others = new Map();
  const foreign = (button) => {
    for (let box = up(button); box && !around.has(box); box = up(box)) {
      if (!others.has(box)) others.set(box, Array.from(box.querySelectorAll("input,textarea,[contenteditable]")).some((el) => typed(el) && isShown(el)));
      if (others.get(box)) return true;
    }
    return false;
  };
  /* Whether it stands below the last field, seen from outside the web components that hold only one of the two. */
  const below = (el) => {
    const hosts = (node) => { const way = []; for (let at = node; at; at = at.getRootNode().host) way.unshift(at); return way; };
    const [mine, its] = [hosts(last), hosts(el)];
    let i = 0;
    while (i + 1 < mine.length && i + 1 < its.length && mine[i] === its[i]) i++;
    return Boolean(mine[i].compareDocumentPosition(its[i]) & Node.DOCUMENT_POSITION_FOLLOWING);
  };

  const form = formOf(last);
  const sent = fields.filter((field) => formOf(field) === form);
  const rest = selectors.filter((selector) => { const field = oneMatch(selector); return field && formOf(field) !== form && !(form && !formOf(field)); });
  if (rest.length) return no(`the fields stand in more than one form, and a button sends only its own: ${rest.join(", ")} ${rest.length > 1 ? "are" : "is"} not in the form of the last one`);
  const holds = (box, node) => { while (node && node !== box) node = up(node); return Boolean(node); };
  /* The boxes around all of these fields, from the nearest one up to the form. Without a form a dialog ends them, also one
     that only its class calls so, and else a part of the page. */
  const boxes = [];
  for (let at = up(last); at; at = up(at)) if (boxes.length || sent.every((field) => holds(at, field))) boxes.push(at);
  const are = (selector) => boxes.map((box) => Boolean(box.matches && box.matches(selector)));
  const ends = form ? [boxes.indexOf(form)] : [
    are('dialog,[role="dialog"],[role="alertdialog"]').indexOf(true),
    are(["modal", "dialog", "popup", "drawer"].map((name) => `[class*="${name}" i]:not(body,html)`).join()).lastIndexOf(true),
    are('main,section,article,aside,header,footer,nav,[role="main"],[role="region"],[role="group"]').indexOf(true),
  ];
  const end = ends.find((at) => at >= 0);
  if (end !== undefined) boxes.length = end + 1;
  /* A button beside only one of the fields may do something with that one: "Apply" beside a coupon. */
  const forAll = (el) => {
    let box = el;
    while (box && !around.has(box)) box = up(box);
    return !box || sent.every((field) => holds(box, field));
  };

  /* What could send the fields: every button on show but those that open, switch, clear or leave something. */
  const pools = new Map();
  const could = (box) => {
    const root = box.getRootNode();
    if (!pools.has(root)) {
      pools.set(root, inmost(Array.from(root.querySelectorAll("*")).filter((el) =>
        (el.tagName === "BUTTON" || isSubmit(el) || (el.tagName === "INPUT" && el.type === "button") || el.getAttribute("role") === "button" ||
          /-(button|btn)$/.test(el.localName) || (el.tagName === "A" && /^javascript:/i.test(el.getAttribute("href")))) &&
        !el.matches('[type="reset"],[aria-expanded],[aria-haspopup],[aria-pressed],[aria-checked],[aria-selected]') &&
        formOf(el) === form && !/^(leaves|opens)$/.test(means(el)) && isShown(el))));
    }
    return pools.get(root).filter((el) => box.contains(el));
  };
  const nearest = (where) => {
    let met = [];
    for (const box of boxes) {
      const near = could(box);
      if (!met.length || (!met.some(below) && near.some(below))) met = near;
      const named = near.filter((el) => /^(submit|image)$/.test(el.getAttribute("type")) && !foreign(el));
      /* A box with the page's menu or its main part in it is the page. There "Send" may open a letter to the site, and "OK"
         is the answer to its cookies. */
      const page = Boolean(box.querySelector('main,nav,[role="main"],[role="navigation"]'));
      const agrees = (el) => means(el) === "agrees" && !page && box.tagName !== "BODY";
      const sure = (named.length === 1 ? named : near.filter((el) => !foreign(el) && (sends(el) || agrees(el)))).filter(below);
      if (sure.length === 1 && (!page || near.length === 1)) return press(sure[0], form);
      if (sure.length > 1) return none(`${where}, and more than one button near them could send them`, sure);
    }
    if (!met.length) {
      const out = inmost(Array.from((boxes[boxes.length - 1] || document).querySelectorAll('button,[role="button"],input[type="button"]'))).filter((el) => isShown(el) && formOf(el) === form && below(el));
      return no(`${where}, and no button near them looks like the one that sends them${out.length ? `. There ${out.length > 1 ? "are" : "is"} only ${list(out)}` : ""}`);
    }
    if (met.some(below)) return none(`${where}, and it is not certain that a button near them sends them`, met);
    return no(`${where}, and the only button${met.length > 1 ? "s near them stand" : " near them stands"} above them: ${list(met)}`);
  };

  if (!form) return nearest("the fields are in no form");

  /* ASP.NET says itself which button Enter presses in a part of the page. */
  for (let at = last; at; at = outOf(at)) {
    const id = /FireDefaultButton\(event, ?['"]([^'"]+)/.exec(at.getAttribute("onkeypress") || "");
    const button = id && at.ownerDocument.getElementById(id[1]);
    if (button) return press(button, form);
  }
  const all = inmost(Array.from(form.getRootNode().querySelectorAll('button,input,[type="submit"]')).filter((el) => isSubmit(el) && formOf(el) === form));
  const own = all.filter(isShown);
  const wide = Boolean(form.querySelector('main,nav,header,footer,[role="main"],[role="navigation"],[role="banner"],[name="__VIEWSTATE"],[name="__EVENTTARGET"],[name="javax.faces.ViewState"],[name="jakarta.faces.ViewState"]'));
  /* Enter presses a hidden one as well. One in a box that is hidden waits for a later step, or for an answer: there what
     stands on the page is asked. */
  if (all.length && !own.length && !wide) {
    if (means(all[0]) !== "leaves" && (styleOf(all[0]).display === "none" || !could(form).length)) return press(all[0], form);
    return could(form).length ? nearest("nobody sees the form's submit button now") : no(`the form has no other submit button than ${list(all)}, which nobody sees now`);
  }
  const stay = own.filter((el) => means(el) !== "leaves" && (own.length === 1 || means(el) !== "opens"));
  if (own.length && !stay.length && could(form).length) return nearest(`the form has no other submit button than ${list(own)}`);
  if (own.length && !stay.length) return no(`the form has no other button to send it than ${list(own)}`);
  if (own.length === 1 && !wide && (sends(own[0]) || !foreign(own[0]) || !could(form).some((el) => el !== own[0] && below(el)))) return press(own[0], form);
  const free = stay.filter((el) => !foreign(el) && (!wide || below(el) || sends(el)));
  const pool = free.some(below) ? free.filter(below) : free;
  if (pool.length === 1 && (!wide || sends(pool[0]))) return press(pool[0], form);
  if (pool.length === 1) return no(`one form is around the whole page, and it is not certain that its button there sends the fields: ${list(pool)}`);
  if (pool.length) {
    const near = boxes.map((box) => pool.filter((el) => holds(box, el))).find((group) => group.length) || pool;
    const sure = near.filter((el) => sends(el) && forAll(el));
    /* The first one is what Enter presses. */
    const lone = near.length === 1 && near[0];
    const others2 = pool.filter((el) => sends(el) && el !== lone);
    if (lone && sends(lone)) return press(lone, form);
    if (lone && others2.length === 1) return press(others2[0], form);
    if (lone) return none("the form has more than one button that sends it", pool);
    if (!lone && (sure[0] === near[0] || sure.length === 1)) return press(sure[0], form);
    return none("the form has more than one button that sends it", near);
  }
  if (all.length) return nearest("no submit button of the form stands with the fields");
  /* Enter sends a form without a button only from its one text field. */
  const texts = Array.from(form.elements).filter((el) => el.tagName === "INPUT" && types.test(el.type));
  if (texts.length === 1 && texts[0] === last) {
    const rest = could(form);
    return rest.length ? no(`the form has no submit button, and Enter would send it as well as ${list(rest)}`) : press(null, form);
  }
  return could(form).length ? nearest("the form has no submit button") : no("the form has no submit button");
}

export const PAGE_SUBMIT_JS = `${PAGE_WORDS_JS}${forPage(`var __mcpSubmitFields=${submitFields};`)}`;
